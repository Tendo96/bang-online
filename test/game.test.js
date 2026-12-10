'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Game } = require('../server/game');

function createGame() {
    return new Game([
        { id: 'p1', name: 'Player 1' },
        { id: 'p2', name: 'Player 2' },
    ]);
}

test('Suzy draws after discarding her last card', () => {
    const game = createGame();
    const player = game.cur;
    const last = { id: 'last' };
    const replacement = { id: 'replacement' };
    player.char = 'SUZY';
    player.hp = 1;
    player.hand = [last];
    game.nextAlive(player).char = 'BART';
    game.pending = null;
    game.phase = 'discard';
    game.deck = [{ id: 'next-turn-1' }, { id: 'next-turn-2' }, replacement];
    game.discard = [];

    assert.equal(game.discardCard(player.id, last.id).ok, true);
    assert.deepEqual(player.hand, [replacement]);
    assert.deepEqual(game.discard, [last]);
    assert.notEqual(game.cur, player);
});

test('Lucky only reveals one card when the discard pile is empty', () => {
    const game = createGame();
    const last = { id: 'last', rank: '5', suit: '♠' };
    game.deck = [last];
    game.discard = [];
    game.logLines = [];

    const revealed = game.flip({ name: 'Lucky', char: 'LUCKY' }, () => false);

    assert.equal(revealed, last);
    assert.deepEqual(game.discard, [last]);
    assert.deepEqual(game.logLines, []);
});

test('Lucky can reveal a second card from the reshuffled discard pile', () => {
    const game = createGame();
    const first = { id: 'first', rank: '5', suit: '♠' };
    const second = { id: 'second', rank: '7', suit: '♥' };
    game.deck = [first];
    game.discard = [second];

    const revealed = game.flip({ name: 'Lucky', char: 'LUCKY' }, card => card.suit === '♥');

    assert.equal(revealed, second);
    assert.deepEqual(game.discard, [first, second]);
});

test('every playable card emits a public flight without exposing drawn faces', () => {
    const { cardTypes } = require('../server/gameLogic');
    for (const [key, type] of Object.entries(cardTypes)) {
        const game = new Game(['a', 'b', 'c', 'd'].map(id => ({ id, name: id })));
        const actor = game.cur;
        const target = game.nextAlive(actor);
        game.players.forEach(p => { p.char = 'SID'; });
        game.pending = null;
        actor.hp--;
        const card = { ...type, key, id: 'moving-card' };
        actor.hand = [card];
        if (key === 'MISSED') game.pending = { type: 'bang', from: target.id, cur: actor.id, needs: 1 };

        const result = key === 'MISSED'
            ? game.respond(actor.id, card.id)
            : game.play(actor.id, card.id, type.target ? target.id : undefined, 'hand');

        assert.equal(result.ok, true, key);
        const [flight, ...effects] = game.cardFlights;
        assert.equal(flight.card.id, card.id, key);
        assert.equal(flight.zone, type.type === 'blue' ? 'table' : 'discard', key);
        if (type.target || key === 'MISSED') assert.equal(flight.to, target.id, key);
        for (const effect of effects.filter(effect => effect.from === 'deck' || key === 'PANIC')) {
            assert.equal(effect.card, undefined, key);
        }
    }
});
