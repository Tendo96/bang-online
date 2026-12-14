'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Game } = require('../server/game');
const { createDeck } = require('../server/gameLogic');
function setup() {
    const g = new Game(['a','b','c','d'].map(id => ({ id, name: id })));
    g.pending = null;
    g.phase = 'play';
    for (const p of g.players) { p.hand = []; p.char = 'WILLY'; }
    return g;
}
test('only final views reveal scores, including actual healing and valid plays', () => {
    const g = setup(), p = g.cur;
    const target = g.players.find(x => x !== p);
    const card = createDeck().find(c => c.key === 'SALOON');
    p.hand.push(card);
    p.hp--; target.hp--;
    assert.equal(g.viewFor(p.id).results, null);
    assert.equal(g.play(p.id, 'missing').ok, false);
    assert.equal(g.play(p.id, card.id).ok, true);
    assert.deepEqual(g.stats.get(p.id), { cards: 1, healing: 2, damage: 0 });
    g.damage(target, 1, p);
    g.winner = 'Маршал и Конвойные';
    const result = g.viewFor(target.id).results.find(row => row.id === p.id);
    assert.equal(result.score, 7);
    assert.equal(result.best, true);
    assert.equal(g.viewFor(target.id).players.every(x => x.role), true);
});
test('ties credit both winners, never a higher-scoring opponent', () => {
    const g = setup();
    g.winner = 'Головорезы';
    g.stats.get(g.cur.id).cards = 50;
    assert.equal(g.results().filter(r => r.best && r.won).length, 2);
    assert.equal(g.results().find(r => r.id === g.cur.id).best, false);
});
test('defensive cards count only when accepted', () => {
    const g = setup(), p = g.cur;
    const target = g.players.find(x => x !== p);
    const card = createDeck().find(c => c.key === 'MISSED');
    target.hand = [card];
    g.pending = { type: 'bang', cur: target.id, from: p.id, needs: 2 };
    assert.equal(g.respond(target.id, 'missing').ok, false);
    assert.equal(g.respond(target.id, card.id).ok, true);
    assert.equal(g.stats.get(target.id).cards, 1);
});

test('the static reference matches the current cards and characters', () => {
    const guide = require('../public/guide.json');
    const { cardTypes } = require('../server/gameLogic');
    assert.deepEqual(guide.cards, Object.entries(cardTypes).map(([key, card]) => ({ key, name: card.name })));
    assert.deepEqual(guide.characters, require('../server/characters').CHARACTERS);
});
