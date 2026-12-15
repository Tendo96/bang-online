'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Game } = require('../server/game');
const motion = require('../public/motion');

const create = () => new Game(['a','b','c','d'].map(id => ({ id, name: id })));

test('opening deals face-down in rounds including extra draws', () => {
    const flights = motion.deal([{id:'A', handCount:3}, {id:'B', handCount:1}, {id:'C', handCount:2}]);
    assert.deepEqual(flights.map(f => f.to), ['A','B','C','A','C','A']);
    assert(flights.every(f => !f.card && f.opening));
});

test('reshuffle falls between hidden draws when only one card is left', () => {
    const g = create();
    g.deck = [{id:'first'}];
    g.discard = [{id:'second'}];
    g.drawToHand(g.cur, 2);
    assert.deepEqual(g.cardFlights.map(f => f.zone), ['hand','shuffle','hand']);
    assert(g.cardFlights.every(f => !f.card));
    const [first, shuffle, second] = motion.plan(g.cardFlights);
    assert(first.delay < shuffle.delay);
    assert(second.delay >= shuffle.delay + shuffle.duration);
});

test('automatic barrel defense still gets its own focus before the next player', () => {
    const g = create();
    g.players.forEach(p => { p.char = 'SID'; });
    const [first, second] = g.others(g.cur);
    first.table = [{ key: 'BARREL' }];
    g.cur.hand = [{id:'sweep',key:'GATLING',type:'brown'}];
    g.pending = null;
    g.deck = [{id:'lucky',suit:'♥',rank:'7'}];
    assert(g.play(g.cur.id,'sweep').ok);
    const focus = motion.plan(g.cardFlights).filter(f => f.zone === 'focus');
    assert.deepEqual(focus.map(f => f.to), [first.id,second.id]);
    assert(focus[1].delay > focus[0].delay);
});

test('bots wait for slow deal but keep minimum thinking time with motion off', () => {
    const flights = motion.deal(Array.from({length:7}, (_,i) => ({id:String(i),handCount:4})));
    const last = motion.plan(flights).at(-1);
    assert(motion.botDelay(flights, [], 1.5) > (last.delay + last.duration) * 1.5);
    assert.equal(motion.botDelay(flights, [], 0), 2000);
});

test('damage theft flight contains no card identity', () => {
    const g = create();
    const src = g.cur, thief = g.nextAlive(src);
    thief.char = 'GRINGO';
    src.char = 'SID';
    src.hand = [{id:'private'}];
    g.damage(thief, 1, src);
    assert.deepEqual(g.cardFlights, [{from:src.id, to:thief.id, zone:'hand'}]);
});

test('replacement sends the old equipment to discard before the new one lands', () => {
    const g = create();
    const p = g.cur;
    const old = { id: 'old', key: 'CARBINE', type: 'blue', action: 'weapon' };
    const next = { ...old, id: 'new', key: 'SCHOFIELD' };
    g.pending = null;
    p.char = 'SID';
    p.table = [old];
    p.hand = [next];
    assert(g.play(p.id, next.id).ok);
    assert.deepEqual(p.table, [next]);
    assert.equal(g.discard.at(-1), old);
    assert.deepEqual(g.cardFlights.map(f => [f.from, f.card.id, f.zone]),
        [[p.id, 'old', 'discard'], [p.id, 'new', 'table']]);
});

test('visible equipment flies from its owner on theft and forced discard', () => {
    for (const key of ['PANIC', 'CAT_BALOU']) {
        const g = create();
        const p = g.cur, target = g.nextAlive(p);
        g.players.forEach(player => { player.char = 'SID'; });
        g.pending = null;
        p.hand = [{id:'action', type:'brown', key, target:'any'}];
        const gear = {id:'gear', key:'BARREL', type:'blue'};
        target.table = [gear];
        assert(g.play(p.id, 'action', target.id, gear.id).ok);
        const flight = g.cardFlights.at(-1);
        assert.equal(flight.from, target.id);
        assert.equal(flight.card, gear);
        assert.equal(flight.zone, key === 'PANIC' ? 'hand' : 'discard');
        if (key === 'PANIC') assert.equal(flight.to, p.id);
        assert.equal(target.table.length, 0);
    }
});

test('elimination animates public equipment without showing the private hand', () => {
    const g = create();
    g.players.forEach(player => { player.char = 'SID'; });
    const target = g.nextAlive(g.cur);
    target.hand = [{ id: 'hidden' }];
    target.table = [{id:'gear', key:'SCOPE', type:'blue'}];
    g.kill(target, null);
    assert.deepEqual(g.cardFlights.map(f => [f.card.id, f.zone]), [['gear','discard']]);
    assert.deepEqual(g.discard.slice(-2).map(c => c.id), ['hidden','gear']);
});
