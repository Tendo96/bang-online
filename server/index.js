'use strict';
const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const { Game } = require('./game');
const { summarizeRound } = require('./roleStats');
const { autoStep } = require('./autopilot');

const { playBot } = require('./bot');

const { open } = require('./profiles');
let profiles;
let stopping = false;
const { authRoutes, sessionToken, sameSite } = require('./auth');
const app = express();
if (process.env.RENDER) app.set('trust proxy', 1);
const server = http.createServer(app);
const io = new Server(server);

const MIN_PLAYERS = 4;
const MAX_PLAYERS = 7;
const gameMotion = require('../public/motion');
function botDelay(r) {
    const speed = Math.max(0, ...r.members.filter(m => !m.bot && online(m.id))
        .map(m => byPid.get(m.id)?.motionScale ?? 1));
    const flights = r.revision === 0
        ? gameMotion.deal(r.game.players.map(p => ({ id: p.id, handCount: p.hand.length })))
        : r.game.cardFlights;
    return gameMotion.botDelay(flights, r.game.cardEffects, speed);
}
const OFFLINE_ACTION_DELAY = 15000;
const IDLE_ACTION_DELAY = 60000;
const TTL = 10 * 60 * 1000;     // сколько хранить отключившегося игрока и пустую комнату
const ROOM_CODE_COUNT = 10000;

const sessions = new Map();     // токен браузера -> сессия игрока
const byPid = new Map();        // публичный id игрока -> сессия
const rooms = new Map();        // код -> комната с участниками, партией и таймером решения

authRoutes(app, () => profiles, id => {
    const s = sessions.get('profile-' + id);
    if (!s?.connected) return;
    const socket = io.sockets.sockets.get(s.sid);
    socket?.emit('sessionReplaced', true);
    socket?.disconnect(true);
});

app.use(express.static(path.join(__dirname, '../public')));

// ---------- рассылка ----------
const online = pid => { const s = byPid.get(pid); return !!(s && s.connected); };
const emitTo = (pid, ev, data) => { const s = byPid.get(pid); if (s && s.sid) io.to(s.sid).emit(ev, data); };
const hostOf = r => r.members.find(m => !m.bot && online(m.id))?.id;
const sessionInfo = s => ({ pid: s.pid, name: s.name, room: s.room, profile: s.profile?.data });
function nextBotName(r) {
    let n = 1;
    while (r.members.some(m => m.name === 'Бот ' + n)) n++;
    return 'Бот ' + n;
}

function roomInfo(r) {
    return {
        code: r.code, host: hostOf(r), inGame: !!r.game, gameId: r.game?.id ?? null, min: MIN_PLAYERS, max: MAX_PLAYERS,
        idleTimer: r.idleTimer, listed: !!r.listed,
        members: r.members.map(m => ({ id: m.id, name: m.name, bot: !!m.bot, online: !!m.bot || online(m.id) }))
    };
}
function sendState(r, pid) {
    const clock = r.clock;
    const autopilot = clock?.deadline != null && clock.mode !== 'bot'
        ? { playerId: clock.actor, mode: clock.mode, remainingMs: Math.max(0, clock.deadline - Date.now()) }
        : null;
    emitTo(pid, 'state', { ...r.game.viewFor(pid), gameId: r.game.id, revision: r.revision,
        paused: !!r.paused, autopilot,
        rematch: r.game.winner ? { votes: [...r.votes], total: r.members.filter(m => !m.bot).length,
            available: r.members.length >= MIN_PLAYERS && r.members.every(m => m.bot || online(m.id)) } : null, idle: r.idlePlayers.has(pid) && !r.game.winner });
}

function sendTo(r, pid) {
    emitTo(pid, 'room', roomInfo(r));
    if (r.game && r.game.byId(pid)) sendState(r, pid);
}
const sendRoom = r => r.members.forEach(m => { if (!m.bot && online(m.id)) sendTo(r, m.id); });
const saves = new Set();
async function saveGame(round, results) {
    const gameId = round.game_id;
    for (let attempt = 0; ; attempt++) {
        try {
            await profiles.saveRound(round);
            await profiles.recordGame(gameId, results);
            break;
        } catch (error) {
            if (attempt === 2) {
                console.error('Ошибка записи итогов партии', gameId, error.code);
                for (const r of results) emitTo(r.id, 'errorMsg', 'Не удалось сохранить результат в профиле');
                return;
            }
            await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
        }
    }
    await Promise.all(results.map(async r => {
        try {
            const updated = await profiles.lookup(r.profileId);
            const session = sessions.get('profile-' + r.profileId);
            if (!session || !updated) return;
            const prev = session.profile.data;
            if (updated.data.wins + updated.data.losses < prev.wins + prev.losses) return;
            session.profile = updated;
            emitTo(session.pid, 'profile', updated.data);
        } catch (error) {
            console.error('Не удалось обновить статистику после записи', error.code);
        }
    }));
}

function sendStates(r) {
    if (r.game.winner && !r.recorded) {
        r.recorded = true;
        const results = [];
        const rows = r.game.results();
        for (const row of rows) {
            const profile = byPid.get(row.id)?.profile;
            if (!profile) continue;
            const player = r.game.byId(row.id);
            results.push({ ...row, profileId: profile.id, role: player.role, character: player.char });
        }
        if (profiles) {
            const pending = saveGame(summarizeRound(r.game, rows, r.roundMode), results);
            saves.add(pending);
            pending.finally(() => saves.delete(pending));
        }
    }
    const flights = r.game.cardFlights.splice(0);
    const effects = r.game.cardEffects.splice(0);
    for (const player of r.members) {
        if (player.bot || !online(player.id)) continue;
        if (flights.length) emitTo(player.id, 'cardFlights', flights);
        if (effects.length) emitTo(player.id, 'cardEffects', effects);
        sendState(r, player.id);
    }
}

function removeMember(r, pid) {
    r.votes.delete(pid);
    r.members = r.members.filter(m => m.id !== pid);
    const s = byPid.get(pid); if (s) s.room = null;
    if (!r.members.some(m => !m.bot)) { clearTimeout(r.clock?.timer); rooms.delete(r.code); } else sendRoom(r);
}

// Один таймер на решение. Новая рассылка или ошибочная команда срок не продлевают.
function schedule(r, newAction = false) {
    if (stopping) return;
    const g = r.game;
    const actor = g && !g.winner ? (g.pending?.cur ?? g.cur.id) : null;
    const member = r.members.find(m => m.id === actor);
    const mode = !member ? null : member.bot ? 'bot' : !online(actor) ? 'offline'
        : r.idlePlayers.has(actor) ? 'auto' : r.idleTimer ? 'idle' : null;
    if (newAction || !mode || r.clock?.actor !== actor || r.clock.mode !== mode) {
        clearTimeout(r.clock?.timer);
        const remaining = !mode ? 0 : mode === 'idle' ? IDLE_ACTION_DELAY : mode === 'offline' ? OFFLINE_ACTION_DELAY : botDelay(r);
        r.clock = mode ? { actor, mode, remaining } : null;
    }
    const clock = r.clock;
    if (!clock) return;
    if (r.paused) {
        if (clock.timer) {
            clock.remaining = Math.max(0, clock.deadline - Date.now());
            clearTimeout(clock.timer);
            clock.timer = null;
            clock.deadline = null;
        }
        return;
    }
    if (clock.timer) return;
    clock.deadline = Date.now() + clock.remaining;
    const timer = setTimeout(() => {
        if (r.clock !== clock || clock.timer !== timer || r.game !== g || r.paused || g.winner) return;
        if (mode === 'idle') {
            r.idlePlayers.add(actor);
            g.say(`${member.name} не отвечает. Включён автопилот`);
        }
        if (mode !== 'bot' && r.roundMode === 'humans') r.roundMode = 'assisted';
        try { if (mode === 'bot') playBot(g, actor); else autoStep(g); } catch (e) { console.error(e); }
        r.revision++;
        schedule(r, true);
        sendStates(r);
    }, clock.remaining);
    clock.timer = timer;
}

// ---------- соединения ----------
// Resolve the key before accepting events. A database outage must not invalidate a key.
io.use(async (socket, next) => {
    const key = socket.handshake.auth?.key;
    const headers = socket.handshake.headers;
    if (!sameSite(headers)) return next(new Error('ORIGIN'));
    const token = sessionToken(headers);
    if (key || token) {
        try {
            socket.data.profile = await profiles.auth.resolve(token);
            if (!socket.data.profile && key) socket.data.profile = await profiles.login(key);
        }
        catch (error) {
            console.error('Ошибка входа в профиль', error.code);
            return next(new Error('PROFILE_UNAVAILABLE'));
        }
    }
    next();
});

io.on('connection', socket => {
    const auth = socket.handshake.auth || {};
    const profile = socket.data?.profile;
    if (auth.key && !profile) socket.emit('profileError');
    const token = profile ? 'profile-' + profile.id : auth.token;
    if (!profile && (typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token))) return socket.disconnect(true);

    const me = () => {
        const session = sessions.get(token);
        return session?.sid === socket.id && session.connected ? session : null;
    };
    const err = m => socket.emit('errorMsg', m);

    if (profile && !sessions.has(token)) {
        const s = { token, profile, pid: crypto.randomBytes(6).toString('hex'), name: profile.data.name,
            connected: false, room: null, lastSeen: Date.now() };
        sessions.set(token, s);
        byPid.set(s.pid, s);
    }
    const s0 = sessions.get(token);
    if (s0) {
        if (profile && profile.data.wins + profile.data.losses >= s0.profile.data.wins + s0.profile.data.losses) {
            s0.profile = profile;
        }
        if (s0.connected) emitTo(s0.pid, 'sessionReplaced', true);
        s0.sid = socket.id; s0.connected = true;
        const r = rooms.get(s0.room);
        if (!r) s0.room = null;
        socket.emit('session', sessionInfo(s0));
        if (r) {
            r.idleSince = null;
            r.idlePlayers.delete(s0.pid);
            schedule(r);
            sendRoom(r);
        }
    } else socket.emit('noSession');

    socket.on('motionSpeed', key => {
        const session = me();
        if (session && gameMotion.speeds.has(key)) session.motionScale = gameMotion.speeds.get(key);
    });

    socket.on('setName', name => {
        name = String(name || '').trim().slice(0, 16);
        if (!name) return err('Введите имя');
        let s = me();
        if (!s && sessions.has(token)) return;
        if (!s) {
            s = { token, pid: crypto.randomBytes(6).toString('hex'), name, sid: socket.id, connected: true, room: null, lastSeen: Date.now() };
            sessions.set(token, s); byPid.set(s.pid, s);
        } else if (!s.room && !s.profile) s.name = name;
        socket.emit('session', sessionInfo(s));
    });

    socket.on('roleStats', async () => {
        const s = me();
        if (!s || s.loadingStats) return;
        s.loadingStats = true;
        try {
            await flush();
            const rows = await profiles.roleTotals();
            if (me() === s) socket.emit('roleStats', rows);
        } catch { socket.emit('roleStats', null); }
        finally { s.loadingStats = false; }
    });

    socket.on('profileHistory', async () => {
        const s = me();
        if (!s?.profile || s.loadingHistory) return;
        s.loadingHistory = true;
        try {
            const history = await profiles.recent(s.profile.id);
            if (me() === s) socket.emit('profileHistory', history);
        } catch {
            socket.emit('profileHistory', null);
        } finally { s.loadingHistory = false; }
    });
    socket.on('listRooms', () => {
        if (!me() || me().room) return;
        socket.emit('rooms', [...rooms.values()].filter(r => r.listed && !r.game && hostOf(r) && r.members.length < MAX_PLAYERS)
            .map(r => ({ code: r.code, name: byPid.get(hostOf(r)).name, count: r.members.length, max: MAX_PLAYERS })));
    });
    socket.on('listRoom', listed => {
        const s = me(), r = s && rooms.get(s.room);
        if (!r || r.game || hostOf(r) !== s.pid || typeof listed !== 'boolean') return;
        r.listed = listed;
        sendRoom(r);
    });
    socket.on('phrase', data => {
        const s = me(), r = s && rooms.get(s.room);
        if (!r?.game || r.game.id !== data?.gameId || r.game.winner || !r.game.byId(s.pid)?.alive ||
            !Number.isInteger(data.index) || data.index < 0 || data.index >= 6 || Date.now() < (s.nextPhrase || 0)) return;
        s.nextPhrase = Date.now() + 4000;
        for (const m of r.members) if (!m.bot) emitTo(m.id, 'phrase', { id: s.pid, index: data.index });
    });

    socket.on('createRoom', () => {
        const s = me(); if (!s || s.room) return;
        if (rooms.size >= ROOM_CODE_COUNT) return err('Все коды комнат заняты. Попробуйте позже');
        let code;
        do { code = String(crypto.randomInt(ROOM_CODE_COUNT)).padStart(4, '0'); } while (rooms.has(code));
        const r = { code, members: [{ id: s.pid, name: s.name }], game: null, clock: null, idleSince: null,
            idleTimer: true, idlePlayers: new Set(), votes: new Set() };
        rooms.set(code, r); s.room = code;
        sendRoom(r);
    });

    socket.on('joinRoom', code => {
        const s = me(); if (!s || s.room) return;
        if (typeof code !== 'string' || !/^\d{4}$/.test(code.trim())) return err('Введите четыре цифры кода комнаты');
        const r = rooms.get(code.trim());
        if (!r) return err('Комната не найдена');
        if (r.game) return err('В этой комнате уже идёт партия');
        if (r.members.length >= MAX_PLAYERS) return err('В комнате нет мест');
        r.members.push({ id: s.pid, name: s.name }); s.room = r.code;
        sendRoom(r);
    });

    socket.on('changeBots', delta => {
        const s = me(), r = s && rooms.get(s.room);
        if (!r || r.game || hostOf(r) !== s.pid) return;
        const bots = r.members.filter(m => m.bot);
        if (delta === 1 && r.members.length < MAX_PLAYERS) {
            r.members.push({ id: 'bot-' + crypto.randomUUID(), name: nextBotName(r), bot: true });
            sendRoom(r);
        } else if (delta === -1 && bots.length) removeMember(r, bots[bots.length - 1].id);
    });

    socket.on('setIdleTimer', enabled => {
        const s = me(), r = s && rooms.get(s.room);
        if (!r || r.game || hostOf(r) !== s.pid || typeof enabled !== 'boolean') return;
        r.idleTimer = enabled;
        sendRoom(r);
    });

    socket.on('leaveRoom', () => {
        const s = me(), r = s && rooms.get(s.room);
        if (!r || r.game) return;
        removeMember(r, s.pid);
        socket.emit('left');
    });

    socket.on('leaveGame', gameId => {
        const s = me(), r = s && rooms.get(s.room);
        if (!r?.game || r.game.id !== gameId) return;
        const seat = r.members.find(m => m.id === s.pid);
        const player = r.game.byId(s.pid);
        if (!seat || seat.bot || !player) return;
        r.idlePlayers.delete(s.pid);
        if (r.game.winner || !r.members.some(m => m !== seat && !m.bot)) {
            removeMember(r, s.pid);
        } else {
            // Идентификатор места остаётся у бота, включая очередь ответов и проверки.
            // Для следующих комнат браузер получает новый идентификатор игрока.
            byPid.delete(s.pid);
            s.pid = crypto.randomBytes(6).toString('hex');
            byPid.set(s.pid, s);
            s.room = null;
            seat.bot = true;
            seat.substitute = true;
            if (player.alive && r.roundMode === 'humans') r.roundMode = 'assisted';
            seat.name = nextBotName(r);
            if (player.alive) {
                r.game.say(`${player.name} вышел из партии. Место занимает ${seat.name}`);
                player.name = seat.name;
            } else {
                r.game.say(`${player.name} покидает стол после выбытия`);
            }
            schedule(r);
            sendRoom(r);
        }
        socket.emit('session', sessionInfo(s));
        socket.emit('left');
    });

    socket.on('resumeControl', gameId => {
        const s = me(), r = s && rooms.get(s.room);
        if (!r?.game || r.game.id !== gameId || r.game.winner || !r.idlePlayers.delete(s.pid)) return;
        schedule(r);
        sendStates(r);
    });

    socket.on('requestStartGame', () => {
        const s = me(), r = s && rooms.get(s.room);
        if (!r || r.game || hostOf(r) !== s.pid) return;
        const list = r.members.filter(m => m.bot || online(m.id));
        if (list.length < MIN_PLAYERS) return err(`Для начала партии нужно минимум ${MIN_PLAYERS} участника, включая ботов`);
        r.members.filter(m => !m.bot && !online(m.id)).forEach(m => { const x = byPid.get(m.id); if (x) x.room = null; });
        r.members = list;
        startRound(r);
    });

    function startRound(r) {
        r.votes.clear();
        r.recorded = false;
        r.idlePlayers.clear();
        r.paused = false;
        r.roundMode = r.members.some(m => m.bot) ? 'bots' : 'humans';
        r.game = new Game(r.members);
        r.game.id = crypto.randomUUID();
        r.revision = 0;
        schedule(r, true); sendRoom(r);
    }

    socket.on('rematch', gameId => {
        const s = me(), r = s && rooms.get(s.room);
        if (!r?.game?.winner || r.game.id !== gameId || r.members.length < MIN_PLAYERS) return;
        if (r.votes.has(s.pid)) r.votes.delete(s.pid);
        else r.votes.add(s.pid);
        if (r.members.every(m => m.bot || (online(m.id) && r.votes.has(m.id)))) startRound(r);
        else sendStates(r);
    });

    function finishGame(r) {
        r.game = null;
        r.members = r.members.filter(m => !m.substitute);
        r.idlePlayers.clear();
        r.paused = false;
        schedule(r);
        sendRoom(r);
    }

    socket.on('finishGame', gameId => {
        const s = me(), r = s && rooms.get(s.room);
        if (!r?.game || r.game.winner || r.game.id !== gameId || hostOf(r) !== s.pid) return;
        finishGame(r);
    });

    socket.on('setGamePaused', data => {
        const s = me(), r = s && rooms.get(s.room);
        if (!r?.game || r.game.winner || r.game.id !== data?.gameId || hostOf(r) !== s.pid ||
            typeof data.paused !== 'boolean' || !!r.paused === data.paused) return;
        r.paused = data.paused;
        r.revision++;
        schedule(r);
        sendStates(r);
    });

    socket.on('backToLobby', gameId => {
        const s = me(), r = s && rooms.get(s.room);
        if (!r?.game?.winner || r.game.id !== gameId) return;
        finishGame(r);
    });

    // Игровые действия
    const act = fn => data => {
        const s = me(), r = s && rooms.get(s.room);
        if (!r || !r.game) return;
        if (r.paused) return err('Партия на паузе');
        if (data?.gameId !== r.game.id || data.revision !== r.revision) {
            sendTo(r, s.pid);
            return err('Ситуация за столом изменилась. Проверьте ход');
        }
        let res;
        try {
            res = fn(r.game, s.pid, data);
            if (!res.ok) {
                sendState(r, s.pid);
                return err(res.err);
            }
        } catch (e) { console.error(e); return err('Ошибка сервера'); }
        r.idlePlayers.delete(s.pid);
        r.revision++;
        schedule(r, true); sendStates(r);
    };
    socket.on('playCard',    act((g, id, d) => g.play(id, d.cardId, d.targetId, d.pick)));
    socket.on('respond',     act((g, id, d) => g.respond(id, d.cardId || null)));
    socket.on('pickStore',   act((g, id, d) => g.pickStore(id, d.cardId)));
    socket.on('endTurn',     act((g, id) => g.endTurn(id)));
    socket.on('discardCard', act((g, id, d) => g.discardCard(id, d.cardId)));
    socket.on('chooseCheck', act((g, id, d) => g.chooseCheck(id, d.cardId)));
    socket.on('drawChoice',  act((g, id, d) => g.drawChoice(id, d)));
    socket.on('ability',     act((g, id, d) => g.ability(id, d.ids)));

    socket.on('disconnect', () => {
        const s = me();
        if (!s) return;
        s.connected = false; s.lastSeen = Date.now();
        const r = rooms.get(s.room);
        if (r) { r.votes.delete(s.pid); schedule(r); sendRoom(r); }
    });
});

// Уборка: пустые комнаты и давно ушедшие игроки
setInterval(() => {
    const now = Date.now();
    rooms.forEach(r => {
        if (!r.game) r.members
            .filter(m => { const s = byPid.get(m.id); return !m.bot && (!s || (!s.connected && now - s.lastSeen > TTL)); })
            .forEach(m => removeMember(r, m.id));
        if (!rooms.has(r.code)) return;
        if (r.members.some(m => online(m.id))) r.idleSince = null;
        else if (!r.idleSince) r.idleSince = now;
        else if (now - r.idleSince > TTL) {
            clearTimeout(r.clock?.timer);
            r.members.forEach(m => { const s = byPid.get(m.id); if (s) s.room = null; });
            rooms.delete(r.code);
        }
    });
    sessions.forEach((s, t) => {
        if (!s.connected && !s.room && now - s.lastSeen > TTL) { sessions.delete(t); byPid.delete(s.pid); }
    });
}, 60000).unref();

async function start(options) {
    profiles = await open(options);
    if (process.env.RENDER && profiles.dialect === 'SQLite')
        console.warn('DATABASE_URL не задан. Для сохранения профилей между развёртываниями подключите PostgreSQL.');
    console.log('Хранилище профилей', profiles.dialect, 'перенесено из JSON', profiles.imported);
    const port = process.env.PORT || 8080;
    server.listen(port, () => console.log('Сервер запущен на порту', port));
    return profiles;
}

const flush = () => Promise.all([...saves]);
if (require.main === module) {
    start().catch(error => {
        console.error('Не удалось открыть базу профилей. Проверьте подключение и файлы профилей.', error.code);
        process.exitCode = 1;
    });
    process.once('SIGTERM', async () => {
        stopping = true;
        for (const room of rooms.values()) clearTimeout(room.clock?.timer);
        io.close();
        await flush();
        await profiles?.close();
    });
}
module.exports = { start, flush };
