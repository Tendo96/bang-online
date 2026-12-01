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
