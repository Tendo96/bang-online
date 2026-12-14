'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Game } = require('../server/game');
const { cardTypes } = require('../server/gameLogic');
const { autoStep } = require('../server/autopilot');
const { playBot } = require('../server/bot');

const card = (key, id = key) => ({ ...cardTypes[key], key, id });

function setup(count = 4) {
    const game = new Game(['A', 'B', 'C', 'D'].slice(0, count).map(id => ({ id, name: id })));
    game.pending = null;
    game.players.forEach(p => { p.char = 'SID'; p.table = []; p.hand = []; });
    const actor = game.cur;
    const target = game.nextAlive(actor);
    game.logLines = [];
    return { game, actor, target };
}

test('a fatal explosion leaves insufficient ale for the heir and never announces a rescue', () => {
    const { game, actor, target } = setup();
    target.char = 'SAM';
    const ale = card('BEER');
    actor.hp = 1;
    actor.hand = [ale];
    actor.table = [card('DYNAMITE')];
    game.deck.push({ rank: '3', suit: '♠' });
    game.startTurn();
    assert.equal(actor.alive, false);
    assert.equal(game.winner, 'Головорезы');
    assert.deepEqual(target.hand, [ale]);
    assert(!game.discard.includes(ale));
    assert(!game.logLines.some(line => line.includes('остаётся в игре')));
});

test('a rescue spends only enough ale to survive and logs the outcome once', () => {
    const { game, actor } = setup();
    actor.hp = 2;
    const spare = card('BEER', 'third');
    actor.hand = [card('BEER', 'first'), card('BEER', 'second'), spare];
    game.damage(actor, 3, null);
    assert.equal(actor.hp, 1);
    assert(actor.alive);
    assert.deepEqual(actor.hand, [spare]);
    assert.deepEqual(game.discard.map(c => c.id), ['first', 'second']);
    assert.equal(game.logLines.filter(line => line.includes('остаётся в игре')).length, 1);
});

test('ale cannot save a player in the final pair', () => {
    const { game, actor } = setup(2);
    actor.hp = 1;
    actor.hand = [card('BEER')];
    game.damage(actor, 1, null);
    assert.equal(actor.alive, false);
});

test('one ale saves a player from a lethal shot and the attack result reflects it', () => {
    const { game, actor, target } = setup();
    actor.hand = [card('BANG')];
    target.hp = 1;
    target.hand = [card('BEER')];
    assert(game.play(actor.id, 'BANG', target.id).ok);
    assert(game.respond(target.id, null).ok);
    assert.equal(target.hp, 1);
    assert.equal(target.hand.length, 0);
    assert.equal(game.lastAttack.outcomes[0].kind, 'saved');
    assert.equal(game.cardEffects.length, 0);
});

test('autopilot covers a shot, then accepts damage when out of cover', () => {
    const { game, actor, target } = setup();
    const hp = target.hp;
    actor.char = 'WILLY';
    actor.hand = [card('BANG'), card('BANG', 'again')];
    target.hand = [card('MISSED')];
    assert(game.play(actor.id, 'BANG', target.id).ok);
    assert(autoStep(game).ok);
    assert.equal(target.hp, hp);
    assert.equal(target.hand.length, 0);
    assert(game.play(actor.id, 'again', target.id).ok);
    assert(autoStep(game).ok);
    assert.equal(target.hp, hp - 1);
});

test('Tess logs the printed and effective names on attack and defense', () => {
    const { game, actor, target } = setup();
    actor.char = 'CALAMITY';
    actor.hand = [card('MISSED'), card('BANG')];
    const attack = game.viewFor(actor.id).me.hand[0];
    assert.equal(attack.printedKey, 'MISSED');
    assert.equal(attack.key, 'BANG');
    assert(game.play(actor.id, attack.id, target.id).ok);
    assert.match(game.logLines.at(-1), /«За укрытие» как «На мушке»/);
    assert.equal(game.discard.at(-1).key, 'MISSED');
    assert(game.respond(target.id, null).ok);
    assert(game.endTurn(actor.id).ok);
    target.hand = [card('BANG', 'return')];
    assert(game.play(target.id, 'return', actor.id).ok);
    assert.equal(game.lastAttack, null);
    assert(game.respond(actor.id, 'BANG').ok);
    assert.match(game.logLines.at(-1), /«На мушке» как «За укрытие»/);
    assert.equal(game.lastAttack.outcomes[0].kind, 'cover');
    assert.equal(game.discard.at(-1).key, 'BANG');
});

test('replacement and mandatory discard are logged in the acting turn', () => {
    const { game, actor } = setup();
    actor.hp = 1;
    actor.table = [card('SCHOFIELD')];
    actor.hand = [card('WINCHESTER'), card('PANIC'), card('BEER')];
    assert(game.play(actor.id, 'WINCHESTER').ok);
    assert(game.endTurn(actor.id).ok);
    assert(game.discardCard(actor.id, 'PANIC').ok);
    assert.match(game.logLines[0], /Верный друг/);
    assert.match(game.logLines[1], /Горизонт/);
    assert.match(game.logLines[2], /сбрасывает «Ловкая рука»/);
    assert.match(game.logLines[3], /Ход игрока/);
    assert(!game.logLines.join(' ').includes('Кружка эля'));
});

for (const [label, act] of [['offline', autoStep], ['bot', playBot]]) {
    test(label + ' uses a sufficient defense, including a converted card', () => {
        const { game, actor, target } = setup();
        actor.hand = [card('BANG')];
        target.char = 'CALAMITY';
        target.hand = [card('BANG', 'cover')];
        assert(game.play(actor.id, 'BANG', target.id).ok);
        assert(act(game, target.id).ok);
        assert.equal(game.lastAttack.outcomes[0].kind, 'cover');
        assert.equal(target.hand.length, 0);
    });

    test(label + ' saves the only cover when two are required', () => {
        const { game, actor, target } = setup();
        actor.char = 'SLAB';
        actor.hand = [card('BANG')];
        target.hand = [card('MISSED')];
        assert(game.play(actor.id, 'BANG', target.id).ok);
        assert(act(game, target.id).ok);
        assert.equal(game.pending, null);
        assert.equal(target.hand.length, 1);
        assert.equal(game.lastAttack.outcomes[0].kind, 'damage');
    });

    test(label + ' can use the second cover drawn by Ella against a double shot', () => {
        const { game, actor, target } = setup();
        actor.char = 'SLAB';
        actor.hand = [card('BANG')];
        target.char = 'SUZY';
        target.hand = [card('MISSED')];
        game.deck = [card('PANIC'), card('MISSED', 'second')];
        assert(game.play(actor.id, 'BANG', target.id).ok);
        assert(act(game, target.id).ok);
        assert.equal(game.pending.needs, 1);
        assert.equal(target.hand[0].id, 'second');
        assert(act(game, target.id).ok);
        assert.equal(game.lastAttack.outcomes[0].kind, 'cover');
        assert.equal(target.hand[0].key, 'PANIC');
    });
}
