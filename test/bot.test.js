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

test('every type of card has a situation where the bot actually uses it', () => {
    for (const key of Object.keys(cardTypes)) {
        const { game, turn } = setup();
        turn('other', key);
        const bot = game.cur;
        const marshal = game.byId('marshal');
        if (key === 'BEER' || key === 'SALOON') bot.hp = 2;
        if (key === 'PANIC' || key === 'CAT_BALOU') marshal.hand = [card('BANG')];
        if (key === 'MISSED') game.pending = {type:'bang', from:marshal.id, cur:bot.id, needs:1};
        assert(playBot(game, bot.id).ok, key);
        assert(game.cardFlights.some(f => f.from === bot.id && f.card?.key === key), key);
    }
});

test('the store pick is based on usefulness, and Kit returns the least useful card', () => {
    const { game, turn } = setup();
    turn('marshal', 'GENERAL_STORE');
    game.deck = ['BANG', 'PANIC', 'MISSED', 'WELLS_FARGO', 'BARREL'].map(card);
    game.cur.table = [card('BARREL')];
    assert(playBot(game, 'marshal').ok);
    assert.equal(game.pending.cards[0].key, 'BARREL');
    assert(playBot(game, 'marshal').ok);
    assert.equal(game.cur.hand[0].key, 'WELLS_FARGO');

    turn('deputy');
    game.cur.char = 'KIT';
    game.cur.table = [card('BARREL')];
    game.deck = ['MISSED', 'BARREL', 'STAGECOACH'].map(card);
    game.drawForTurn(game.cur);
    assert(playBot(game, 'deputy').ok);
    assert.equal(game.deck.at(-1).key, 'BARREL');
    assert.deepEqual(game.cur.hand.map(c => c.key), ['STAGECOACH','MISSED']);
});

test('Thomas chooses the discard for a draw card but skips a duplicate', () => {
    for (const key of ['STAGECOACH', 'BARREL']) {
        const { game, turn } = setup();
        turn('marshal');
        game.cur.char = 'PEDRO';
        game.cur.table = [card('BARREL')];
        game.deck = [card('BEER'), card('DUEL')];
        game.discard = [card(key)];
        game.drawForTurn(game.cur);
        assert(playBot(game, 'marshal').ok);
        assert.equal(game.cur.hand[0].key, key === 'STAGECOACH' ? key : 'DUEL');
        assert.equal(game.cur.hand.length, 2);
    }
});

test('Nell as a deputy takes from an attacker or draws normally, never from the Marshal', () => {
    for (const canSteal of [true, false]) {
        const { game, turn } = setup();
        turn('deputy');
        game.cur.char = 'JESSE';
        game.byId('marshal').hand = [card('BEER')];
        if (canSteal) {
            game.attacksOnMarshal.set('attacker', { direct:1, mass:0 });
            game.byId('attacker').hand = [card('SCOPE')];
            game.byId('weak').hand = [card('BANG')];
        }
        game.deck = [card('DUEL'), card('MISSED')];
        game.drawForTurn(game.cur);
        assert(playBot(game, 'deputy').ok);
        assert.equal(game.cur.hand[0].key, canSteal ? 'SCOPE' : 'MISSED');
        assert.equal(game.byId('marshal').hand.length, 1);
    }
});

test('Doc converts two low-value cards into health, including during a lethal response', () => {
    for (const threatened of [false, true]) {
        const { game, turn } = setup();
        turn('weak', 'DYNAMITE', 'SCOPE', 'CAT_BALOU');
        const doc = game.cur;
        doc.table = [card('SCOPE')];
        if (threatened) {
            game.turn = 0;
            game.pending = {type:'bang', cur:doc.id, from:'marshal', needs:1};
        }
        assert(playBot(game, doc.id).ok);
        assert.equal(doc.hp, 2);
        assert.deepEqual(doc.hand.map(c => c.key), ['CAT_BALOU']);
        if (threatened) {
            assert(playBot(game, doc.id).ok);
            assert.equal(doc.hp, 1);
            assert.equal(game.pending, null);
        }
    }
});

test('a deputy avoids harmful mass actions, theft and loss of the Marshal in a duel', () => {
    const { game, turn } = setup();
    const marshal = game.byId('marshal');
    marshal.hp = 1;
    marshal.hand = [card('MISSED')];
    turn('deputy', 'GATLING', 'INDIANS', 'DYNAMITE', 'CAT_BALOU');
    const deputy = game.cur;
    assert(playBot(game, deputy.id).ok);
    assert.notEqual(game.cur, deputy);
    assert.equal(deputy.hand.length, 4);
    turn('marshal', 'DUEL');
    deputy.hand = [card('BANG')];
    assert(game.play('marshal', 'DUEL', 'deputy').ok);
    assert(playBot(game, 'deputy').ok);
    assert.equal(game.pending, null);
    assert.equal(marshal.hp, 1);
    assert.equal(deputy.hp, 3);
});

test('outlaws prioritize the Marshal and spare a probable ally even when the Marshal is far away', () => {
    const { game, turn } = setup();
    turn('weak', 'BANG');
    assert(game.play('weak', 'BANG', 'marshal').ok);
    assert(game.respond('marshal', null).ok);
    turn('other', 'DUEL');
    assert(playBot(game, 'other').ok);
    assert.equal(game.pending.cur, 'marshal');
    assert(game.respond('marshal', null).ok);
    game.byId('marshal').table = [card('MUSTANG')];
    game.byId('other').role = 'Конвойный';
    game.byId('deputy').role = 'Головорез';
    turn('deputy', 'BANG');
    assert(playBot(game, 'deputy').ok);
    assert.equal(game.pending.cur, 'attacker');
});

test('a renegade protects a weak Marshal, targets a strong side and turns on the Marshal in the final pair', () => {
    const { game, turn } = setup();
    const marshal = game.byId('marshal');
    game.attacksOnMarshal.set('weak', {direct:1, mass:0});
    game.recentTargets.push({from:'deputy',to:'weak'});
    for (const [hp, expected] of [[4, 'deputy'], [1, 'weak']]) {
        marshal.hp = hp;
        turn('attacker', 'DUEL');
        assert(playBot(game, 'attacker').ok);
        assert.equal(game.pending.cur, expected);
    }
    turn('attacker', 'SALOON');
    assert(playBot(game, 'attacker').ok);
    assert.equal(marshal.hp, 2);
    for (const id of ['weak', 'other', 'deputy']) game.byId(id).alive = false;
    turn('attacker', 'BANG');
    assert(playBot(game, 'attacker').ok);
    assert.equal(game.pending.cur, 'marshal');
});

test('the decision is unchanged when hidden roles and hidden hand faces are swapped', () => {
    function decide(reverse) {
        const { game, turn } = setup();
        const deputy = game.byId('deputy'), other = game.byId('other');
        if (reverse) [deputy.role, other.role] = [other.role, deputy.role];
        deputy.hand = [card(reverse ? 'BANG' : 'BEER')];
        other.hand = [card(reverse ? 'BEER' : 'BANG')];
        game.byId('weak').hp = 4;
        turn('marshal', 'DUEL', 'CAT_BALOU');
        assert(playBot(game, 'marshal').ok);
        return [game.cardFlights[0].card.key, game.cardFlights[0].to];
    }
    assert.deepEqual(decide(true), decide(false));
});

test('a bot does not remove an arrest from an opponent or place a second one there', () => {
    const { game, turn } = setup();
    game.byId('weak').table = [card('PRISON')];
    turn('marshal', 'CAT_BALOU', 'PRISON');
    assert(playBot(game, 'marshal').ok);
    assert.equal(game.cardFlights[0].card.key, 'PRISON');
    assert.notEqual(game.cardFlights[0].to, 'weak');
});

test('a renegade avoids weakening the Marshal while there are other players', () => {
    const { game, turn } = setup();
    const marshal = game.byId('marshal');
    marshal.table = [card('SCHOFIELD')];
    turn('attacker', 'CAT_BALOU', 'GATLING', 'DYNAMITE');
    game.cur.char = 'LUCKY';
    const renegade = game.cur;
    assert(playBot(game, renegade.id).ok);
    assert.notEqual(game.cur, renegade);
    assert.equal(renegade.hand.length, 3);
    assert.equal(marshal.table.length, 1);
});

test('a wounded bot avoids a duel against a large hand without a response', () => {
    const { game, turn } = setup();
    turn('weak', 'DUEL');
    const bot = game.cur;
    bot.char = 'BART';
    for (const opponent of game.others(bot)) opponent.hand = [card('BEER'), card('BANG')];
    assert(playBot(game, bot.id).ok);
    assert.notEqual(game.cur, bot);
    assert.equal(bot.hand.length, 1);
});

test('Flynn and Tess use their extra attacks, while a regular character respects the turn limit', () => {
    for (const [character, key, used, attacks] of [
        ['WILLY', 'BANG', true, true], ['CALAMITY', 'MISSED', false, true], ['PAUL', 'BANG', true, false],
    ]) {
        const { game, turn } = setup();
        turn('marshal', key);
        game.cur.char = character;
        game.bangUsed = used;
        assert(playBot(game, 'marshal').ok);
        assert.equal(game.pending?.type === 'bang', attacks);
    }
});

test('Otis uses his choice to avoid an explosion', () => {
    const { game, turn } = setup();
    turn('marshal');
    const bot = game.cur;
    bot.char = 'LUCKY';
    bot.table = [card('DYNAMITE')];
    game.deck.push({ id:'safe', suit:'♦', rank:'3' }, { id:'bad', suit:'♠', rank:'3' });
    game.startTurn();
    assert.equal(game.pending.type, 'check');
    assert(playBot(game, bot.id).ok);
    assert.equal(bot.hp, 4);
    assert.equal(game.discard.at(-1).id, 'safe');
    assert.equal(game.nextAlive(bot).table[0].key, 'DYNAMITE');
});

test('bots complete seeded games at every table size without trying illegal plays', t => {
    let seed;
    t.mock.method(Math, 'random', () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
    });
    const played = new Set();
    const characters = new Set();
    for (const count of [4, 5, 6, 7]) {
        for (let run = 0; run < 12; run++) {
            seed = count * 100000 + run + 83;
            const game = new Game(Array.from({ length:count }, (_, i) => ({id:String(i), name:'Bot '+i})));
            for (const method of ['play', 'respond']) {
                const original = game[method].bind(game);
                game[method] = (id, cardId, ...args) => {
                    const used = game.byId(id).hand.find(c => c.id === cardId);
                    const result = original(id, cardId, ...args);
                    assert(result.ok, result.err);
                    if (used) played.add(used.key);
                    return result;
                };
            }
            for (let step = 0; step < 2500 && !game.winner; step++) {
                const id = game.pending?.cur ?? game.cur.id;
                characters.add(game.byId(id).char);
                const result = playBot(game, id);
                assert(result.ok, result.err);
                game.cardFlights.length = game.cardEffects.length = 0;
            }
            assert(game.winner, `Unfinished game: ${count} seats, run ${run}`);
        }
    }
    assert.equal(characters.size, 16);
    assert.deepEqual(played, new Set(Object.keys(cardTypes)));
});
