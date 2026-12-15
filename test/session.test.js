'use strict';
const assert = require('node:assert/strict');
const http = require('node:http');
const { test } = require('node:test');
const { Server } = require('socket.io');
const { Game } = require('../server/game');

function mockConnections(t) {
    let connect, authenticate;
    t.mock.method(Server.prototype, 'use', function (fn) { authenticate = fn; return this; });
    const sockets = new Map();
    const on = Server.prototype.on;
    t.mock.method(http.Server.prototype, 'listen', function () { return this; });
    t.mock.method(Server.prototype, 'on', function (event, handler) {
        if (event === 'connection') connect = handler;
        return on.call(this, event, handler);
    });
    t.mock.method(Server.prototype, 'to', id => sockets.get(id));

    delete require.cache[require.resolve('../server/index')];
    const app = require('../server/index');

    function open(id, token, key) {
        const handlers = new Map();
        const messages = new Map();
        const socket = {
            id, data: {},
            handshake: { auth: { token, key } },
            on: (event, handler) => handlers.set(event, handler),
            emit: (event, data) => messages.set(event, data),
            receive: (event, data) => handlers.get(event)(data),
            messages,
        };
        sockets.set(id, socket);
        if (key) return new Promise((resolve, reject) => authenticate(socket, error => {
            if (error) return reject(error);
            connect(socket);
            resolve(socket);
        }));
        connect(socket);
        return socket;
    }
    return Object.assign(open, app);
}

test('only the current socket can act for a session', t => {
    const open = mockConnections(t);
    const token = 'a'.repeat(32);
    const old = open('old', token);
    const other = open('other', 'b'.repeat(32));
    old.receive('setName', 'Host');
    other.receive('setName', 'Guest');
    const current = open('current', token);
    assert.equal(old.messages.get('sessionReplaced'), true);
    assert.deepEqual(current.messages.get('session'), old.messages.get('session'));

    old.receive('setName', 'Stale name');
    old.receive('createRoom');
    assert.equal(current.messages.has('room'), false);
    t.mock.method(require('node:crypto'), 'randomInt', () => 42);
    current.receive('createRoom');
    const room = current.messages.get('room');
    assert.equal(room.code, '0042');
    assert.equal(room.min, 4);
    assert.equal(room.members[0].name, 'Host');

    other.receive('joinRoom', '42');
    assert.equal(other.messages.has('room'), false);
    other.receive('joinRoom', room.code);
    assert.equal(other.messages.get('room').code, '0042');
    old.receive('disconnect');
    assert.equal(current.messages.get('room').members[0].online, true);
    current.receive('requestStartGame');
    assert.equal(current.messages.get('room').inGame, false);
    current.receive('changeBots', 1);
    current.receive('requestStartGame');
    assert.equal(current.messages.get('room').members.length, 3);
    assert.equal(current.messages.get('room').inGame, false);

    current.receive('changeBots', 1);
    old.receive('requestStartGame');
    assert.equal(current.messages.get('room').inGame, false);
    current.receive('requestStartGame');
    assert.equal(current.messages.get('room').inGame, true);

    const endTurn = t.mock.method(Game.prototype, 'endTurn', () => ({ ok: true }));
    const { gameId, revision } = current.messages.get('state');
    old.receive('endTurn', { gameId, revision });
    assert.equal(endTurn.mock.callCount(), 0);
    current.receive('endTurn', { gameId, revision });
    assert.equal(endTurn.mock.callCount(), 1);
    current.receive('endTurn', { gameId, revision });
    current.receive('endTurn', { gameId: 'old-game', revision: revision + 1 });
    assert.equal(endTurn.mock.callCount(), 1);

    other.receive('finishGame', gameId);
    old.receive('finishGame', gameId);
    assert.equal(current.messages.get('room').inGame, true);
    current.receive('finishGame', gameId);
    assert.deepEqual(other.messages.get('room'), current.messages.get('room'));
    assert.equal(other.messages.get('room').inGame, false);
    assert.equal(other.messages.get('room').code, room.code);
    assert.equal(other.messages.get('room').members.length, 4);
    current.receive('requestStartGame');
    current.receive('finishGame', gameId);
    assert.equal(current.messages.get('room').inGame, true);
    current.receive('finishGame', current.messages.get('room').gameId);
});

test('host pause blocks player, bot and offline autoplay actions until resumed', t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const open = mockConnections(t);
    const host = open('host', 'a'.repeat(32));
    const guest = open('guest', 'b'.repeat(32));
    const view = t.mock.method(Game.prototype, 'viewFor');
    const end = t.mock.method(Game.prototype, 'endTurn', () => ({ ok: true }));
    host.receive('setName', 'Host');
    guest.receive('setName', 'Guest');
    host.receive('createRoom');
    guest.receive('joinRoom', host.messages.get('room').code);
    host.receive('changeBots', 1);
    host.receive('changeBots', 1);
    host.receive('requestStartGame');
    const { gameId, members } = host.messages.get('room');
    const game = view.mock.calls.at(-1).this;
    const guestId = members[1].id;
    const botId = members.find(m => m.bot).id;
    const setPaused = (socket, paused, id = gameId) => socket.receive('setGamePaused', { gameId: id, paused });

    guest.receive('setGamePaused', { gameId, paused: true });
    setPaused(host, true, 'stale-game');
    assert.equal(host.messages.get('state').paused, false);

    game.turn = game.players.findIndex(p => p.id === botId);
    game.phase = 'play';
    game.pending = null;
    game.cur.hand = [];
    setPaused(host, true);
    assert.equal(guest.messages.get('state').paused, true);
    host.receive('endTurn');
    guest.receive('endTurn');
    t.mock.timers.tick(10000);
    assert.equal(end.mock.callCount(), 0);
    assert.equal(game.cur.id, botId);

    setPaused(host, false);
    t.mock.timers.tick(1999);
    assert.equal(end.mock.callCount(), 0);
    t.mock.timers.tick(1);
    assert.equal(end.mock.calls.at(-1).arguments[0], botId);

    game.turn = game.players.findIndex(p => p.id === guestId);
    guest.receive('disconnect');
    t.mock.timers.tick(5000);
    setPaused(host, true);
    assert.equal(host.messages.get('state').autopilot, null);
    t.mock.timers.tick(20000);
    assert.equal(end.mock.callCount(), 1);
    setPaused(host, false);
    assert.equal(host.messages.get('state').autopilot.remainingMs, 10000);
    t.mock.timers.tick(9999);
    assert.equal(end.mock.callCount(), 1);
    t.mock.timers.tick(1);
    assert.equal(end.mock.calls.at(-1).arguments[0], guestId);

    setPaused(host, true);
    host.receive('finishGame', gameId);
    host.receive('changeBots', 1);
    host.receive('requestStartGame');
    assert.notEqual(host.messages.get('room').gameId, gameId);
    assert.equal(host.messages.get('room').inGame, true);
    assert.equal(host.messages.get('state').paused, false);
});

function table(t, { timer = true, people = 4 } = {}) {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const open = mockConnections(t);
    const view = t.mock.method(Game.prototype, 'viewFor');
    const seats = Array.from({length: people}, (_, i) => {
        const client = open('seat' + i, String(i).repeat(32));
        client.receive('setName', 'Player ' + i);
        return client;
    });
    const [host, guest] = seats;
    host.receive('createRoom');
    const code = host.messages.get('room').code;
    for (const seat of seats.slice(1)) seat.receive('joinRoom', code);
    for (let i = people; i < 4; i++) host.receive('changeBots', 1);
    host.receive('setIdleTimer', timer);
    guest?.receive('setIdleTimer', !timer);
    assert.equal(host.messages.get('room').idleTimer, timer);
    host.receive('requestStartGame');
    const game = view.mock.calls.at(-1).this;
    const gameId = game.id;
    const current = seats.find(c => c.messages.get('session').pid === game.cur.id);
    return { open, seats, current, host, guest, game, gameId, code };
}

test('idle clock freezes on pause, ignores invalid actions and allows reclaiming control', t => {
    const { current, host, game, gameId } = table(t);
    const actor = game.cur;
    game.pending = null;
    actor.hand = [];
    t.mock.timers.tick(45000);
    current.receive('playCard', {gameId, revision: 0, cardId: 'missing'});
    host.receive('setGamePaused', {gameId, paused: true});
    t.mock.timers.tick(90000);
    assert.equal(game.cur, actor);
    host.receive('setGamePaused', {gameId, paused: false});
    assert.equal(current.messages.get('state').autopilot.remainingMs, 15000);
    t.mock.timers.tick(14999);
    assert.equal(game.cur, actor);
    t.mock.timers.tick(1);
    assert.notEqual(game.cur, actor);
    assert.equal(current.messages.get('state').idle, true);
    current.receive('resumeControl', gameId);
    assert.equal(current.messages.get('state').idle, false);
    assert.equal(current.messages.get('state').autopilot.mode, 'idle');
});

test('successful action renews the deadline even when the actor stays the same', t => {
    const { current, game, gameId } = table(t);
    game.pending = null;
    game.cur.char = 'SID';
    game.cur.hand = [{id:'draw', key:'STAGECOACH', name:'Рейс'}];
    t.mock.timers.tick(58000);
    current.receive('playCard', {gameId, revision:0, cardId:'draw'});
    assert.equal(current.messages.get('state').revision, 1);
    assert.equal(current.messages.get('state').autopilot.remainingMs, 60000);
    t.mock.timers.tick(4000);
    assert.equal(current.messages.get('state').idle, false);
});

test('no idle clock when disabled, direct reconnect restores the seat and cancels offline autoplay', t => {
    const { current, game, gameId, open, seats } = table(t, {timer: false});
    const actor = game.cur;
    const index = seats.indexOf(current);
    const before = current.messages.get('state');
    assert.equal(before.autopilot, null);
    t.mock.timers.tick(120000);
    current.receive('disconnect');
    t.mock.timers.tick(14999);
    const restored = open('back', String(index).repeat(32));
    const state = restored.messages.get('state');
    assert.equal(state.gameId, gameId);
    assert.equal(state.autopilot, null);
    assert.deepEqual(state.me, before.me);
    t.mock.timers.tick(120000);
    assert.equal(game.cur, actor);
    assert.equal(state.revision, 0);
});

test('missing a rematch while disconnected returns a session with no room', t => {
    const { open, host, guest, gameId } = table(t);
    guest.receive('disconnect');
    host.receive('finishGame', gameId);
    host.receive('changeBots', 1);
    host.receive('requestStartGame');
    const returning = open('back', '1'.repeat(32));
    assert.equal(returning.messages.get('session').room, null);
    assert(!returning.messages.has('room'));
    assert(!returning.messages.has('state'));
    returning.receive('createRoom');
    assert.equal(returning.messages.get('room').members.length, 1);
});

test('departing host leaves a bot in the same paused response with no access from the new session', t => {
    const { host, guest, game, gameId, open } = table(t);
    const [actor, attacker] = game.players;
    actor.char = 'SID';
    actor.hand = [{id:'cover',key:'MISSED',name:'За укрытие'}];
    actor.table = [{id:'gear',key:'MUSTANG'}];
    const {id, hp, role, hand, table:gear} = actor;
    game.turn = 1;
    game.pending = {type:'bang', from:attacker.id, cur:id, needs:1};
    host.receive('setGamePaused', {gameId, paused:true});
    host.receive('leaveGame', 'other');
    assert.equal(guest.messages.get('room').host, id);
    host.receive('leaveGame', gameId);
    const room = guest.messages.get('room');
    assert.equal(room.host, attacker.id);
    assert.equal(room.members[0].bot, true);
    assert.equal(room.members[0].id, id);
    assert.equal(game.byId(id), actor);
    assert.equal(actor.hp, hp);
    assert.equal(actor.role, role);
    assert.equal(actor.hand, hand);
    assert.equal(actor.table, gear);
    assert.equal(host.messages.get('session').room, null);
    assert.notEqual(host.messages.get('session').pid, id);
    const returning = open('back', '0'.repeat(32));
    returning.receive('createRoom');
    t.mock.timers.tick(90000);
    assert.equal(game.pending.cur, id);
    guest.receive('setGamePaused', {gameId, paused:false});
    t.mock.timers.tick(2000);
    assert.equal(game.pending, null);
    assert.equal(actor.hp, hp);
    assert.equal(actor.hand.length, 0);
    assert(!returning.messages.has('state'));
    assert(!returning.messages.has('cardFlights'));
    guest.receive('finishGame', gameId);
    assert.equal(guest.messages.get('room').members.length, 3);
    assert.equal(guest.messages.get('room').members.some(m => m.id === id), false);
});

test('the last human leaving closes the room and cancels its bot timer', t => {
    const { host, open, gameId, code, game } = table(t, {people:1});
    const before = JSON.stringify(game.logLines);
    host.receive('leaveGame', gameId);
    const guest = open('extra', 'e'.repeat(32));
    guest.receive('setName', 'Extra');
    guest.receive('joinRoom', code);
    assert.equal(guest.messages.get('errorMsg'), 'Комната не найдена');
    t.mock.timers.tick(90000);
    assert.equal(JSON.stringify(game.logLines), before);
});

test('the idle timer follows the responder, and the next defense can be reclaimed', t => {
    const { game, gameId, current, seats } = table(t);
    game.pending = null;
    const actor = game.cur;
    const target = game.nextAlive(actor);
    const defender = seats.find(c => c.messages.get('session').pid === target.id);
    actor.char = 'SLAB';
    target.char = 'SID';
    actor.hand = [{id:'shot', key:'BANG', name:'На мушке', target:'range'}];
    target.hand = ['a','b'].map(id => ({id, key:'MISSED', name:'За укрытие'}));
    current.receive('playCard', {gameId, revision:0, cardId:'shot', targetId:target.id});
    assert.equal(current.messages.get('state').autopilot.playerId, target.id);
    t.mock.timers.tick(60000);
    assert.equal(game.pending.needs, 1);
    assert.equal(defender.messages.get('state').autopilot.mode, 'auto');
    assert.equal(defender.messages.get('state').idle, true);
    assert.equal(current.messages.get('state').idle, false);
    defender.receive('resumeControl', gameId);
    t.mock.timers.tick(2500);
    assert.equal(target.hand.length, 1);
    defender.receive('respond', {gameId, revision:2, cardId:'b'});
    assert.equal(game.pending, null);
    assert.equal(game.lastAttack.outcomes[0].kind, 'cover');
});

test('a player who has been eliminated can leave without changing the order of living players', t => {
    const { game, gameId, guest, host } = table(t);
    const p = game.players[1];
    p.alive = false;
    p.hp = 0;
    const ids = game.alive().map(player => player.id);
    guest.receive('leaveGame', gameId);
    assert.equal(guest.messages.get('session').room, null);
    assert.deepEqual(game.alive().map(player => player.id), ids);
    assert.equal(host.messages.get('state').players[1].alive, false);
    assert.equal(host.messages.get('state').players[1].role, p.role);
    assert.equal(host.messages.get('state').players[1].name, 'Player 1');
});

test('open tables require host opt-in and disappear at capacity', t => {
    const open = mockConnections(t);
    const host = open('h', '1'.repeat(32)), guest = open('g', '2'.repeat(32));
    host.receive('setName', 'Host');
    guest.receive('setName', 'Visitor');
    host.receive('createRoom');
    const list = () => { guest.receive('listRooms'); return guest.messages.get('rooms'); };
    assert.deepEqual(list(), []);
    host.receive('listRoom', true);
    assert.equal(list()[0].name, 'Host');
    host.receive('listRoom', false);
    assert.deepEqual(list(), []);
    host.receive('listRoom', true);
    for (let i = 0; i < 6; i++) host.receive('changeBots', 1);
    assert.deepEqual(list(), []);
});

test('rematch needs all humans, accepts a withdrawn vote and resets results', t => {
    const { host, guest, game, gameId } = table(t, { people: 2 });
    host.receive('rematch', gameId);
    assert.equal(host.messages.get('state').rematch, null);
    game.winner = 'Маршал и Конвойные';
    host.receive('rematch', gameId);
    assert.equal(guest.messages.get('state').rematch.votes.length, 1);
    host.receive('rematch', gameId);
    assert.equal(guest.messages.get('state').rematch.votes.length, 0);
    guest.receive('rematch', gameId);
    host.receive('rematch', gameId);
    const next = guest.messages.get('state');
    assert.notEqual(next.gameId, gameId);
    assert.equal(next.results, null);
    assert.deepEqual(next.players.map(p => p.id), game.players.map(p => p.id));
});

test('table phrases are fixed, rate-limited and do not alter the turn', t => {
    const { host, guest, gameId } = table(t);
    host.receive('phrase', { gameId, index: 6 });
    assert.equal(guest.messages.has('phrase'), false);
    host.receive('phrase', { gameId, index: 0 });
    host.receive('phrase', { gameId, index: 1 });
    assert.equal(guest.messages.get('phrase').index, 0);
    assert.equal(guest.messages.get('state').revision, 0);
});

test('profile key restores the same player and records a result once across rematch votes', async t => {
    const fs = require('node:fs');
    const dir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'kartech-test-'));
    const open = mockConnections(t);
    const db = await open.start({ url: null, directory: dir });
    t.after(() => {
        db.close();
        for (const file of fs.readdirSync(dir)) fs.unlinkSync(require('node:path').join(dir, file));
        fs.rmdirSync(dir);
    });
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const view = t.mock.method(Game.prototype, 'viewFor');
    const key = await db.create('Ace');
    assert.match(key, /^[a-f0-9]{64}$/);
    const user = await open('b', 'b'.repeat(32), key);
    const other = open('c', 'c'.repeat(32));
    other.receive('setName', 'Guest');
    user.receive('createRoom');
    other.receive('joinRoom', user.messages.get('room').code);
    user.receive('changeBots', 1);
    user.receive('changeBots', 1);
    user.receive('requestStartGame');
    const g = view.mock.calls.at(-1).this;
    // Сохраняем состав ролей, даже когда Маршал случайно попал на первое место.
    const outlaw = g.players.find(p => p.role === 'Головорез');
    [g.players[0].role, outlaw.role] = [outlaw.role, g.players[0].role];
    g.winner = 'Головорезы';
    user.receive('rematch', g.id);
    user.receive('rematch', g.id);
    await open.flush();
    const saved = await db.login(key);
    await user.receive('profileHistory');
    const history = user.messages.get('profileHistory');
    assert.equal(history.length, 1);
    assert.equal(history[0].won, 1);
    assert.equal(history[0].player_role, 'Головорез');
    assert.deepEqual(saved.data, { name: 'Ace', wins: 1, losses: 0 });
    assert.equal(await db.login('wrong'), null);
    const again = await open('d', 'd'.repeat(32), key);
    assert.equal(again.messages.get('session').pid, user.messages.get('session').pid);
    assert.equal(again.messages.get('session').profile.wins, 1);
});

test('guest-only games persist in the correct role category and aborts do not count', async t => {
    const {open,host,guest,game,gameId} = table(t);
    const fs = require('node:fs/promises');
    const directory = await fs.mkdtemp(require('node:path').join(require('node:os').tmpdir(), 'kartech-guest-'));
    const db = await open.start({url:null,directory});
    t.after(async () => { await db.close(); await fs.rm(directory, { recursive:true, force:true }); });
    game.winner = 'Головорезы';
    host.receive('rematch',gameId);
    host.receive('rematch',gameId);
    await guest.receive('roleStats');
    const expected = [{size:4,mode:'humans',games:1,wins:[0,null,1,0]}];
    assert.deepEqual(guest.messages.get('roleStats'),expected);
    host.receive('backToLobby',gameId);
    host.receive('requestStartGame');
    host.receive('finishGame',host.messages.get('state').gameId);
    await host.receive('roleStats');
    assert.deepEqual(host.messages.get('roleStats'),expected);
});
