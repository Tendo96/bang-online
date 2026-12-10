'use strict';
const assert = require('node:assert/strict');
const http = require('node:http');
const { test } = require('node:test');
const { Server } = require('socket.io');
const { Game } = require('../server/game');

test('only the current socket can act for a session', t => {
    let connect;
    const sockets = new Map();
    const on = Server.prototype.on;
    t.mock.method(http.Server.prototype, 'listen', function () { return this; });
    t.mock.method(Server.prototype, 'on', function (event, handler) {
        if (event === 'connection') connect = handler;
        return on.call(this, event, handler);
    });
    t.mock.method(Server.prototype, 'to', id => sockets.get(id));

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
