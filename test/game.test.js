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

    let revealed;
    game.checkCard({ name: 'Lucky', char: 'LUCKY' }, 'barrel', () => false, card => { revealed = card; });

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

    const player = game.cur;
    game.pending = null;
    player.char = 'LUCKY';
    let revealed;
    game.checkCard(player, 'barrel', card => card.suit === '♥', card => { revealed = card; });
    assert.equal(revealed, undefined);
    assert.deepEqual(game.pending.cards, [first, second]);
    assert.equal(game.chooseCheck(game.nextAlive(player).id, second.id).ok, false);
    assert.equal(game.chooseCheck(player.id, 'unknown').ok, false);
    assert.equal(game.chooseCheck(player.id, second.id).ok, true);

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

test('prison does not reuse itself as a check card, including a second Lucky draw', () => {
    for (const [character, deck] of [['SID', []], ['LUCKY', [{ id: 'check', suit: '♦', rank: '8' }]]]) {
        const game = createGame();
        const prisoner = game.nextAlive(game.cur);
        game.turn = game.players.indexOf(prisoner);
        game.pending = null;
        prisoner.char = character;
        prisoner.table = [{ id: 'jail', key: 'PRISON', suit: '♥', rank: '7' }];
        game.deck = deck;
        game.discard = [];
        game.startTurn();

        assert.notEqual(game.cur, prisoner);
        assert(game.logLines.some(line => line.includes('пропускает ход')));
    }
});

test('powder charge is resolved before prison', () => {
    const game = createGame();
    const prisoner = game.nextAlive(game.cur);
    game.turn = game.players.indexOf(prisoner);
    game.pending = null;
    prisoner.char = 'SID';
    prisoner.hp = 4;
    prisoner.table = [{ id: 'jail', key: 'PRISON' }, { id: 'powder', key: 'DYNAMITE' }];
    game.deck = [{ id: 'jail-check', suit: '♥', rank: 'Q' }, { id: 'powder-check', suit: '♠', rank: '5' }];
    game.discard = [];
    game.logLines = [];
    game.startTurn();

    assert.equal(game.cur, prisoner);
    assert.equal(prisoner.hp, 1);
    assert(game.logLines.findIndex(line => line.includes('взорвался')) < game.logLines.findIndex(line => line.includes('выходит из тюрьмы')));
    assert(game.cardEffects.some(effect => effect.kind === 'damage' && effect.amount === 3));
});

test('Lucky can choose the unsuccessful barrel card and the shot still needs a response', () => {
    const game = createGame();
    const shooter = game.cur;
    const target = game.nextAlive(shooter);
    game.pending = null;
    shooter.char = 'SID';
    target.char = 'LUCKY';
    shooter.hand = [{ id: 'shot', key: 'BANG', type: 'brown', target: 'range' }];
    target.table = [{ key: 'BARREL' }];
    game.deck = [{ id: 'good', suit: '♥', rank: 'A' }, { id: 'bad', suit: '♣', rank: '3' }];
    game.discard = [];

    assert.equal(game.play(shooter.id, 'shot', target.id).ok, true);
    assert.equal(game.pending.type, 'check');
    assert.equal(game.viewFor(shooter.id).pending.cards, undefined);
    assert.equal(game.viewFor(target.id).pending.cards.length, 2);
    assert.equal(game.respond(target.id, null).ok, false);
    assert.equal(game.chooseCheck(target.id, 'bad').ok, true);
    assert.equal(game.pending.type, 'bang');
    assert.equal(game.pending.cur, target.id);
});

test('Lucky chooses separately for powder charge and prison', () => {
    const game = createGame();
    const lucky = game.nextAlive(game.cur);
    game.turn = game.players.indexOf(lucky);
    lucky.char = 'LUCKY';
    lucky.table = [{ id: 'prison', key: 'PRISON' }, { id: 'charge', key: 'DYNAMITE' }];
    game.deck = [
        { id: 'out', suit: '♥', rank: 'K' },
        { id: 'stay', suit: '♣', rank: 'K' },
        { id: 'safe', suit: '♦', rank: '4' },
        { id: 'boom', suit: '♠', rank: '3' }
    ];
    game.discard = [];
    game.pending = null;
    const hp = lucky.hp;
    game.startTurn();

    assert.equal(game.pending.kind, 'dynamite');
    assert.equal(game.autoCheck().ok, true);
    assert.equal(lucky.hp, hp);
    assert.equal(game.pending.kind, 'prison');
    assert.equal(game.chooseCheck(lucky.id, 'stay').ok, true);
    assert.notEqual(game.cur, lucky);
});

test('Gatling resumes at the next player after Lucky chooses a successful barrel card', () => {
    const game = new Game(['a', 'b', 'c', 'd'].map(id => ({ id, name: id })));
    const shooter = game.cur;
    const [lucky, next] = game.others(shooter);
    game.players.forEach(p => { p.char = 'SID'; });
    lucky.char = 'LUCKY';
    lucky.table = [{ key: 'BARREL' }];
    shooter.hand = [{ id: 'gatling', key:'GATLING', type:'brown' }];
    game.pending = null;
    game.deck = [{ id: 'miss', suit: '♥', rank: '3' }, { id: 'hit', suit: '♠', rank: '7' }];
    game.discard = [];

    assert.equal(game.play(shooter.id, 'gatling').ok, true);
    assert.equal(game.pending.cur, lucky.id);
    assert.equal(game.chooseCheck(lucky.id, 'miss').ok, true);
    assert.equal(game.pending.type, 'gatling');
    assert.equal(game.pending.cur, next.id);
    assert.deepEqual(game.viewFor(shooter.id).lastAttack.outcomes, [
        { playerId: lucky.id, kind: 'cover', from: shooter.id }
    ]);
    assert.equal(game.respond(next.id, null).ok, true);
    assert.equal(game.pending.cur, game.others(shooter).at(-1).id);
    assert.equal(game.respond(game.pending.cur, null).ok, true);
    assert.deepEqual(game.viewFor(shooter.id).lastAttack.outcomes.map(outcome => outcome.kind),
        ['cover', 'damage', 'damage']);
});

test('the last shot result survives a turn change', () => {
    const game = createGame();
    const shooter = game.cur;
    const target = game.nextAlive(shooter);
    game.players.forEach(p => { p.char = 'SID'; p.table = []; p.hand = []; });
    game.pending = null;
    shooter.hand = [{ id: 'shot', key: 'BANG', target: 'range', name: 'На мушке' }];
    target.hand = [{ id: 'cover', key: 'MISSED', name: 'За укрытие' }];
    assert.equal(game.play(shooter.id, 'shot', target.id).ok, true);
    assert.equal(game.lastAttack, null);
    assert.equal(game.respond(target.id, 'cover').ok, true);
    const result = {
        name: 'На мушке', from: shooter.id,
        outcomes: [{ playerId: target.id, kind: 'cover', from: shooter.id }]
    };
    assert.deepEqual(game.viewFor(target.id).lastAttack, result);
    assert.equal(game.endTurn(shooter.id).ok, true);
    assert.deepEqual(game.viewFor(shooter.id).lastAttack, result);
});

test('recent log events retain the header of their oldest remaining turn', () => {
    const game = createGame();
    const oldest = game.logLines[0];
    for (let i = 0; i < 45; i++) game.say(`Event ${i}`);
    assert.equal(game.logLines.length, 40);
    assert.equal(game.logLines[0], oldest);
    assert.equal(game.logLines[1], 'Event 6');
    const newTurn = '— Ход игрока Next —';
    game.say(newTurn);
    for (let i = 0; i < 39; i++) game.say(`New event ${i}`);
    assert.equal(game.logLines[0], newTurn);
    assert.equal(game.logLines.at(-1), 'New event 38');
});
