'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Game } = require('../server/game');
const { autoStep } = require('../server/autopilot');

for (const phase of ['play', 'discard', 'draw']) {
    test('autopilot finishes an offline turn from ' + phase, () => {
        const game = new Game([{id:'a', name:'A'}, {id:'b', name:'B'}]);
        const player = game.cur;
        player.char = 'PEDRO';
        player.hand.push(...game.draw(5));
        game.pending = phase === 'draw' ? {type:'draw', kind:'PEDRO', cur:player.id} : null;
        game.phase = phase === 'discard' ? 'discard' : 'play';

        autoStep(game);

        assert.equal(player.hand.length, player.hp);
        assert.notEqual(game.cur, player);
    });
}
