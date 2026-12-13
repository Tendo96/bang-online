'use strict';
const assert = require('node:assert/strict');
const http = require('node:http');
const { test } = require('node:test');
const { Server } = require('socket.io');
const { Game } = require('../server/game');

function mockConnections(t) {
    let connect;
    const sockets = new Map();
    const on = Server.prototype.on;
    t.mock.method(http.Server.prototype, 'listen', function () { return this; });
    t.mock.method(Server.prototype, 'on', function (event, handler) {
        if (event === 'connection') connect = handler;
        return on.call(this, event, handler);
    });
    t.mock.method(Server.prototype, 'to', id => sockets.get(id));

    delete require.cache[require.resolve('../server/index')];
    require('../server/index');

    function open(id, token) {
        const handlers = new Map();
        const messages = new Map();
        const socket = {
            id,
            handshake: { auth: { token } },
            on: (event, handler) => handlers.set(event, handler),
            emit: (event, data) => messages.set(event, data),
            receive: (event, data) => handlers.get(event)(data),
            messages,
        };
        sockets.set(id, socket);
        connect(socket);
        return socket;
    }
    return open;
}

test('only the current socket can act for a session', t => {
    const open = mockConnections(t);
    const token = 'a'.repeat(32);
    const old = open('old', token);
    const other = open('other', 'b'.repeat(32));
    old.receive('setName', 'Host');
    other.receive('setName', 'Guest');
    const current = open('current', token);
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
    old.receive('endTurn');
    assert.equal(endTurn.mock.callCount(), 0);
    current.receive('endTurn');
    assert.equal(endTurn.mock.callCount(), 1);

    const gameId = current.messages.get('room').gameId;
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
