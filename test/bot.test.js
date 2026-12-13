'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Game } = require('../server/game');
const { cardTypes } = require('../server/gameLogic');
const { playBot } = require('../server/bot');

function card(key) {
    return { ...cardTypes[key], key, id: key };
}

function setup() {
    const roles = [
        ['marshal', 'Маршал'],
        ['weak', 'Головорез'],
        ['deputy', 'Конвойный'],
        ['attacker', 'Отступник'],
        ['other', 'Головорез'],
    ];
    const game = new Game(roles.map(([id]) => ({ id, name: id })));
    roles.forEach(([id, role], index) => {
        Object.assign(game.players[index], { role, char: 'SID', hp: 4, maxHp: 4, hand: [], table: [] });
    });
    game.byId('weak').hp = 1;

    function turn(id, ...cards) {
        game.turn = game.players.findIndex(player => player.id === id);
        game.phase = 'play';
        game.pending = null;
        game.bangUsed = false;
        game.cur.hand = cards.map(card);
    }
    return { game, turn };
}

test('deputy plays Saloon at 2 HP even when an opponent also heals', () => {
    const { game, turn } = setup();
    Object.assign(game.byId('marshal'), { hp: 2, maxHp: 5 });
    turn('deputy', 'BANG', 'SALOON');

    assert.equal(playBot(game, 'deputy').ok, true);
    assert.equal(game.byId('marshal').hp, 3);
    assert.equal(game.byId('weak').hp, 2);
    assert.deepEqual(game.byId('deputy').hand.map(c => c.key), ['BANG']);
});

test('deputy keeps Saloon when the Marshal is above 2 HP', () => {
    for (const hp of [3, 4]) {
        const { game, turn } = setup();
        Object.assign(game.byId('marshal'), { hp, maxHp: 5 });
        game.byId('deputy').hp = 1;
        turn('deputy', 'SALOON', 'MISSED');

        assert.equal(playBot(game, 'deputy').ok, true);
        assert.equal(game.phase, 'discard');
        assert.equal(playBot(game, 'deputy').ok, true);
        assert.equal(game.byId('marshal').hp, hp);
        assert.deepEqual(game.byId('deputy').hand.map(c => c.key), ['SALOON']);
    }
});

test('Marshal prioritizes a blocked shooter even if they later heal him', () => {
    const { game, turn } = setup();
    game.byId('marshal').hp = 3;
    turn('attacker', 'BANG', 'SALOON');
    game.cur.table = [card('SCHOFIELD')];
    game.byId('marshal').hand = [card('MISSED')];
    assert.equal(game.play('attacker', 'BANG', 'marshal').ok, true);
    assert.equal(game.respond('marshal', 'MISSED').ok, true);
    assert.equal(game.byId('marshal').hp, 3);
    assert.equal(game.play('attacker', 'SALOON').ok, true);

    turn('marshal', 'BANG', 'DUEL');
    assert.equal(playBot(game, 'marshal').ok, true);
    assert.equal(game.pending.type, 'duel');
    assert.equal(game.pending.cur, 'attacker');
});

test('Marshal prioritizes a duelist even after winning the duel unharmed', () => {
    const { game, turn } = setup();
    turn('other', 'DUEL');
    game.byId('marshal').hand = [card('BANG')];
    assert.equal(game.play('other', 'DUEL', 'marshal').ok, true);
    assert.equal(game.respond('marshal', 'BANG').ok, true);
    assert.equal(game.respond('other', null).ok, true);
    assert.equal(game.byId('marshal').hp, 4);

    turn('marshal', 'BANG');
    assert.equal(playBot(game, 'marshal').ok, true);
    assert.equal(game.pending.cur, 'other');
});

test('Saloon only breaks a target tie if it restored Marshal health', () => {
    for (const [hp, target] of [[3, 'deputy'], [4, 'weak']]) {
        const { game, turn } = setup();
        game.byId('marshal').hp = hp;
        game.byId('deputy').hp = 1;
        turn('weak', 'SALOON');
        assert.equal(game.play('weak', 'SALOON').ok, true);

        turn('marshal', 'DUEL');
        assert.equal(playBot(game, 'marshal').ok, true);
        assert.equal(game.pending.cur, target);
    }
});

test('deputy remembers a shot even when the Marshal blocks it', () => {
    const { game, turn } = setup();
    turn('attacker', 'BANG');
    game.cur.table = [card('SCHOFIELD')];
    game.byId('marshal').hand = [card('MISSED')];
    assert.equal(game.play('attacker', 'BANG', 'marshal').ok, true);
    assert.equal(game.respond('marshal', 'MISSED').ok, true);
    assert.equal(game.byId('marshal').hp, 4);

    turn('deputy', 'BANG');
    assert.equal(playBot(game, 'deputy').ok, true);
    assert.equal(game.pending.cur, 'attacker');
});

test('direct duel outranks a mass attack, even if a different card is needed', () => {
    const { game, turn } = setup();
    turn('weak', 'GATLING');
    assert.equal(game.play('weak', 'GATLING').ok, true);
    while (game.pending) assert.equal(game.respond(game.pending.cur, null).ok, true);

    turn('other', 'DUEL');
    game.byId('marshal').hand = [card('BANG')];
    assert.equal(game.play('other', 'DUEL', 'marshal').ok, true);
    assert.equal(game.respond('marshal', 'BANG').ok, true);
    assert.equal(game.respond('other', null).ok, true);

    turn('deputy', 'BANG', 'DUEL');
    assert.equal(playBot(game, 'deputy').ok, true);
    assert.equal(game.pending.type, 'duel');
    assert.equal(game.pending.cur, 'other');
});

test('a mass attack is still a signal when there is no direct attacker', () => {
    const { game, turn } = setup();
    turn('attacker', 'INDIANS');
    assert.equal(game.play('attacker', 'INDIANS').ok, true);
    game.byId('weak').hand = [card('BANG')];
    while (game.pending) {
        const { cur } = game.pending;
        assert.equal(game.respond(cur, cur === 'weak' ? 'BANG' : null).ok, true);
    }

    turn('deputy', 'BANG');
    assert.equal(playBot(game, 'deputy').ok, true);
    assert.equal(game.pending.cur, 'attacker');
});

test('deputy falls back to another target if the remembered attacker is out of range', () => {
    const { game, turn } = setup();
    turn('other', 'DUEL');
    assert.equal(game.play('other', 'DUEL', 'marshal').ok, true);
    assert.equal(game.respond('marshal', null).ok, true);

    turn('deputy', 'BANG');
    assert.equal(playBot(game, 'deputy').ok, true);
    assert.equal(game.pending.cur, 'weak');
});
