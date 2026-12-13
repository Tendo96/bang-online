'use strict';
const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const { Game } = require('./game');
const { autoStep } = require('./autopilot');

const { playBot } = require('./bot');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const MIN_PLAYERS = 4;
const MAX_PLAYERS = 7;
const BOT_ACTION_DELAY = 2000;
const OFFLINE_ACTION_DELAY = 15000;
const TTL = 10 * 60 * 1000;     // сколько хранить отключившегося игрока и пустую комнату
const ROOM_CODE_COUNT = 10000;

const sessions = new Map();     // токен браузера -> сессия игрока
const byPid = new Map();        // публичный id игрока -> сессия
const rooms = new Map();        // код -> комната {code, members, game, timer, idleSince}

app.use(express.static(path.join(__dirname, '../public')));

// ---------- рассылка ----------
const online = pid => { const s = byPid.get(pid); return !!(s && s.connected); };
const emitTo = (pid, ev, data) => { const s = byPid.get(pid); if (s && s.sid) io.to(s.sid).emit(ev, data); };
const hostOf = r => (r.members.find(m => online(m.id)) || r.members[0] || {}).id;

function roomInfo(r) {
    return {
        code: r.code, host: hostOf(r), inGame: !!r.game, gameId: r.game?.id ?? null, min: MIN_PLAYERS, max: MAX_PLAYERS,
        members: r.members.map(m => ({ id: m.id, name: m.name, bot: !!m.bot, online: !!m.bot || online(m.id) }))
    };
}
function sendState(r, pid) {
    const autopilot = r.actionDeadline != null && !r.members.some(m => m.id === r.waitingFor && m.bot)
        ? { playerId: r.waitingFor, remainingMs: Math.max(0, r.actionDeadline - Date.now()) }
        : null;
    emitTo(pid, 'state', { ...r.game.viewFor(pid), paused: !!r.paused, autopilot });
}

function sendTo(r, pid) {
    emitTo(pid, 'room', roomInfo(r));
    if (r.game && r.game.byId(pid)) sendState(r, pid);
}
const sendRoom = r => r.members.forEach(m => sendTo(r, m.id));
function sendStates(r) {
    const flights = r.game.cardFlights.splice(0);
    const effects = r.game.cardEffects.splice(0);
    for (const player of r.game.players) {
        if (flights.length) emitTo(player.id, 'cardFlights', flights);
        if (effects.length) emitTo(player.id, 'cardEffects', effects);
        sendState(r, player.id);
    }
}

function removeMember(r, pid) {
    r.members = r.members.filter(m => m.id !== pid);
    const s = byPid.get(pid); if (s) s.room = null;
    if (!r.members.some(m => !m.bot)) { clearTimeout(r.timer); rooms.delete(r.code); } else sendRoom(r);
}

// ---------- автопилот за отключившегося игрока ----------
function schedule(r) {
    const g = r.game;
    const actor = g && !g.winner ? (g.pending?.cur ?? g.cur.id) : null;
    const waitingFor = actor && !online(actor) ? actor : null;
    if (r.waitingFor !== waitingFor) {
        clearTimeout(r.timer);
        r.timer = null;
        r.waitingFor = waitingFor;
        r.actionDeadline = null;
        r.actionRemaining = null;
    }
    if (!waitingFor) return;
    if (r.paused) {
        if (r.timer) {
            r.actionRemaining = Math.max(0, r.actionDeadline - Date.now());
            clearTimeout(r.timer);
            r.timer = null;
            r.actionDeadline = null;
        }
        return;
    }
    if (r.timer) return;
    const isBot = r.members.some(m => m.id === waitingFor && m.bot);
    const delay = r.actionRemaining ?? (isBot ? BOT_ACTION_DELAY : OFFLINE_ACTION_DELAY);
    r.actionRemaining = null;
    r.actionDeadline = Date.now() + delay;
    const timer = setTimeout(() => {
        if (r.timer !== timer) return;
        r.timer = null;
        r.actionDeadline = null;
        if (r.game !== g || r.paused || g.winner || online(waitingFor)) return;
        try { if (isBot) playBot(g, waitingFor); else autoStep(g); } catch (e) { console.error(e); }
        schedule(r);
        sendStates(r);
    }, delay);
    r.timer = timer;
}

// ---------- соединения ----------
io.on('connection', socket => {
    const token = socket.handshake.auth && socket.handshake.auth.token;
    if (typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token)) return socket.disconnect(true);

    const me = () => {
        const session = sessions.get(token);
        return session?.sid === socket.id && session.connected ? session : null;
    };
    const err = m => socket.emit('errorMsg', m);

    const s0 = sessions.get(token);
    if (s0) {
        s0.sid = socket.id; s0.connected = true;
        socket.emit('session', { pid: s0.pid, name: s0.name });
        const r = rooms.get(s0.room);
        if (r) { schedule(r); sendRoom(r); } else s0.room = null;
    } else socket.emit('noSession');

    socket.on('setName', name => {
        name = String(name || '').trim().slice(0, 16);
        if (!name) return err('Введите имя');
        let s = me();
        if (!s && sessions.has(token)) return;
        if (!s) {
            s = { token, pid: crypto.randomBytes(6).toString('hex'), name, sid: socket.id, connected: true, room: null, lastSeen: Date.now() };
            sessions.set(token, s); byPid.set(s.pid, s);
        } else if (!s.room) s.name = name;
        socket.emit('session', { pid: s.pid, name: s.name });
    });

    socket.on('createRoom', () => {
        const s = me(); if (!s || s.room) return;
        if (rooms.size >= ROOM_CODE_COUNT) return err('Все коды комнат заняты. Попробуйте позже');
        let code;
        do { code = String(crypto.randomInt(ROOM_CODE_COUNT)).padStart(4, '0'); } while (rooms.has(code));
        const r = { code, members: [{ id: s.pid, name: s.name }], game: null, timer: null, idleSince: null };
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
            r.members.push({ id: 'bot-' + crypto.randomUUID(), name: 'Бот ' + (bots.length + 1), bot: true });
            sendRoom(r);
        } else if (delta === -1 && bots.length) removeMember(r, bots[bots.length - 1].id);
    });

    socket.on('leaveRoom', () => {
        const s = me(), r = s && rooms.get(s.room);
        if (!r || (r.game && !r.game.winner)) return;
        removeMember(r, s.pid);
        socket.emit('left');
    });

    socket.on('requestStartGame', () => {
        const s = me(), r = s && rooms.get(s.room);
        if (!r || r.game || hostOf(r) !== s.pid) return;
        const list = r.members.filter(m => m.bot || online(m.id));
        if (list.length < MIN_PLAYERS) return err(`Для начала партии нужно минимум ${MIN_PLAYERS} участника, включая ботов`);
        r.members.filter(m => !m.bot && !online(m.id)).forEach(m => { const x = byPid.get(m.id); if (x) x.room = null; });
        r.members = list;
        r.game = new Game(list);
        r.game.id = crypto.randomUUID();
        schedule(r); sendRoom(r);
    });

    function finishGame(r) {
        r.game = null;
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
        schedule(r);
        sendStates(r);
    });

    socket.on('backToLobby', () => {
        const s = me(), r = s && rooms.get(s.room);
        if (!r || !r.game || !r.game.winner) return;
        finishGame(r);
    });

    // Игровые действия
    const act = fn => data => {
        const s = me(), r = s && rooms.get(s.room);
        if (!r || !r.game) return;
        if (r.paused) return err('Партия на паузе');
        let res;
        try {
            res = fn(r.game, s.pid, data && typeof data === 'object' ? data : {});
            if (res && !res.ok) err(res.err);
        } catch (e) { console.error(e); err('Ошибка сервера'); }
        schedule(r); sendStates(r);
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
        if (r) { schedule(r); sendRoom(r); }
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
            clearTimeout(r.timer);
            r.members.forEach(m => { const s = byPid.get(m.id); if (s) s.room = null; });
            rooms.delete(r.code);
        }
    });
    sessions.forEach((s, t) => {
        if (!s.connected && !s.room && now - s.lastSeen > TTL) { sessions.delete(t); byPid.delete(s.pid); }
    });
}, 60000).unref();

const PORT = process.env.PORT || 8080;
server.listen(PORT, () => console.log(`Сервер запущен на http://localhost:${PORT}`));
