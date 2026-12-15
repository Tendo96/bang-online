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
        if (key === 'PRISON') game.recentTargets.push({from: 'deputy', to: bot.id});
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
        game.attacksOnMarshal.set('other', {direct: 1, mass: 0});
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

test('renegade holds a shot while the last outlaw pressures a healthy Marshal, then intervenes', () => {
    for (const hp of [4, 2]) {
        const { game, turn } = setup();
        game.byId('weak').alive = game.byId('deputy').alive = false;
        game.byId('marshal').hp = hp;
        turn('attacker', 'BANG');
        game.cur.char = 'BART';
        const bot = game.cur;
        assert(playBot(game, bot.id).ok);
        if (hp === 4) {
            assert.equal(bot.hand.length, 1);
            assert.notEqual(game.cur, bot);
        } else {
            assert.equal(game.pending.cur, 'other');
        }
    }
});

test('renegade targets a repeat attacker when two players attack a healthy Marshal', () => {
    const { game, turn } = setup();
    game.attacksOnMarshal.set('weak', {direct:1, mass:0});
    game.byId('weak').hp = 4;
    game.attacksOnMarshal.set('other', {direct:4, mass:0});
    game.recentTargets.push({from:'deputy',to:'weak'});
    turn('attacker', 'DUEL');
    assert(playBot(game, 'attacker').ok);
    assert.equal(game.pending.cur, 'other');
});

test('renegade saves mass attacks for the final pair instead of discarding them', () => {
    const { game, turn } = setup();
    turn('attacker', 'GATLING', 'DYNAMITE');
    game.phase = 'discard';
    game.cur.hp = 1;
    game.cur.char = 'BART';
    const bot = game.cur;
    assert(playBot(game, bot.id).ok);
    assert.equal(bot.hand[0].key, 'GATLING');
});

test('renegade weighs public team strength even with the same two attackers', () => {
    for (const armed of [false, true]) {
        const { game, turn } = setup();
        for (const id of ['weak', 'other']) {
            game.attacksOnMarshal.set(id, { direct: 1, mass: 0 });
            if (armed) game.byId(id).table = [card('BARREL'), card('MUSTANG')];
            game.byId(id).hp = 1;
        }
        game.recentTargets.push({ from: 'deputy', to: 'weak' });
        turn('attacker', 'DUEL');
        assert(playBot(game, 'attacker').ok);
        assert.equal(game.pending.cur, armed ? 'weak' : 'deputy');
    }
});

test('renegade only strips Marshal gear in a safe three-player endgame', () => {
    for (const hp of [2, 4]) {
        const { game, turn } = setup();
        game.byId('weak').alive = game.byId('deputy').alive = false;
        game.byId('other').hp = 2;
        const marshal = game.byId('marshal');
        marshal.hp = hp;
        marshal.table = [card('BARREL')];
        turn('attacker', 'PANIC');
        const bot = game.cur;
        assert(playBot(game, bot.id).ok);
        assert.equal(marshal.table.length, hp === 4 ? 0 : 1);
        assert.equal(bot.hand[0].key, hp === 4 ? 'BARREL' : 'PANIC');
    }
});

test('renegade continues a recent conflict rather than starting an equivalent one', () => {
    const { game, turn } = setup();
    game.byId('weak').hp = 4;
    game.recentTargets.push({ from: 'attacker', to: 'other' });
    turn('attacker', 'PRISON');
    assert(playBot(game, 'attacker').ok);
    assert.equal(game.byId('other').table[0].key, 'PRISON');
});

test('renegade attacks remaining deputies after all outlaws have fallen', () => {
    const game = new Game(Array.from({length: 7}, (_, i) => ({id: String(i), name: String(i)})));
    game.players.forEach((p, i) => Object.assign(p, {
        role: ['Отступник', 'Конвойный', 'Конвойный', 'Маршал', 'Головорез', 'Головорез', 'Головорез'][i],
        alive: i < 4, hp: i < 4 ? 4 : 0, hand: [], table: [], char: 'BART'
    }));
    game.turn = 0;
    game.phase = 'play';
    game.pending = null;
    game.cur.hand = [card('BANG')];
    assert(playBot(game, '0').ok);
    assert.equal(game.pending.cur, '1');
});

test('renegade keeps equipment that works with the character ability', () => {
    for (const hero of ['LUCKY', 'PAUL']) {
        const { game, turn } = setup();
        turn('attacker', 'BARREL', 'MUSTANG');
        const bot = game.cur;
        bot.char = hero;
        bot.hp = 1;
        game.phase = 'discard';
        assert(playBot(game, bot.id).ok);
        assert.equal(bot.hand[0].key, hero === 'LUCKY' ? 'BARREL' : 'MUSTANG');
    }
});

test('outlaws avoid blindly jailing unknown players, then follow a likely ally against a common target', () => {
    for (const reverse of [false, true]) {
        const { game, turn } = setup();
        const weak = game.byId('weak'), deputy = game.byId('deputy');
        if (reverse) [weak.role, deputy.role] = [deputy.role, weak.role];
        weak.hand = [card(reverse ? 'MISSED' : 'BANG')];
        turn('other', 'PRISON');
        assert(playBot(game, 'other').ok);
        assert.equal(game.byId('other').hand.length, 1);
        game.attacksOnMarshal.set('weak', {direct: 1, mass: 0});
        game.recentTargets.push({from: 'weak', to: 'attacker'});
        turn('other', 'PRISON');
        assert(playBot(game, 'other').ok);
        assert.equal(game.byId('attacker').table[0].key, 'PRISON');
    }
});

test('outlaws free an apparent ally without marking the rescue as an attack', () => {
    for (const key of ['PANIC', 'CAT_BALOU']) {
        const { game, turn } = setup();
        const ally = game.byId('attacker');
        ally.table = [card('BARREL'), card('PRISON')];
        game.recentTargets.push({from: ally.id, to: 'marshal'});
        turn('other', key);
        assert(playBot(game, 'other').ok);
        assert.deepEqual(ally.table.map(c => c.key), ['BARREL']);
        assert.equal(game.recentTargets.length, 1);
    }
});

test('outlaws remove distance protection before the Marshal weapon or hand', () => {
    const { game, turn } = setup();
    const m = game.byId('marshal');
    m.hand = [card('BANG')];
    m.table = [card('SCHOFIELD'), card('BARREL'), card('MUSTANG')];
    turn('other', 'CAT_BALOU');
    assert(playBot(game, 'other').ok);
    assert.deepEqual(m.table.map(c => c.key), ['SCHOFIELD', 'BARREL']);
});

test('outlaws avoid mass damage to a wounded ally but mass attacks alone do not establish trust', () => {
    for (const direct of [0, 1]) {
        const { game, turn } = setup();
        game.attacksOnMarshal.set('weak', {direct, mass: 2});
        turn('other', 'GATLING');
        assert(playBot(game, 'other').ok);
        assert.equal(game.byId('other').hand.length, direct);
    }
});

test('outlaws stop assuming allies remain after the last teammate is revealed', () => {
    const { game, turn } = setup();
    game.byId('weak').alive = false;
    game.attacksOnMarshal.set('attacker', {direct: 2, mass: 0});
    game.byId('attacker').hp = 1;
    turn('other', 'PRISON');
    assert(playBot(game, 'other').ok);
    assert.equal(game.byId('attacker').table[0].key, 'PRISON');
});

test('Marshal remembers who opposed a now revealed outlaw and avoids that defender', () => {
    const { game, turn } = setup();
    game.byId('other').alive = false;
    game.byId('deputy').hp = 1;
    game.recentTargets.push({from: 'deputy', to: 'other'});
    turn('marshal', 'DUEL');
    assert(playBot(game, 'marshal').ok);
    assert.equal(game.pending.cur, 'weak');
});

test('Marshal and deputy follow each other against a common threat despite a weaker alternative', () => {
    for (const [bot, partner] of [['marshal', 'deputy'], ['deputy', 'marshal']]) {
        const { game, turn } = setup();
        for (const id of ['weak', 'other']) game.attacksOnMarshal.set(id, {direct: 1, mass: 0});
        game.recentTargets.push({from: partner, to: 'other'});
        turn(bot, 'DUEL');
        assert(playBot(game, bot).ok);
        assert.equal(game.pending.cur, 'other');
    }
});

test('deputy prioritizes gear that puts the Marshal within enemy reach', () => {
    for (const key of ['SCHOFIELD', 'SCOPE']) {
        const { game, turn } = setup();
        for (const id of ['weak', 'attacker']) game.attacksOnMarshal.set(id, {direct: 1, mass: 0});
        game.byId('weak').hand = [card('BANG')];
        game.byId('attacker').table = [card('MUSTANG'), card(key)];
        turn('deputy', 'CAT_BALOU');
        assert(playBot(game, 'deputy').ok);
        assert.deepEqual(game.byId('attacker').table.map(c => c.key), ['MUSTANG']);
        assert.equal(game.byId('weak').hand.length, 1);
    }
});

test('a former defender who turns on the Marshal loses trust, even after healing him', () => {
    const { game, turn } = setup();
    game.byId('other').alive = false;
    game.recentTargets.push({from: 'attacker', to: 'other'}, {from: 'attacker', to: 'marshal'});
    game.marshalHealers.add('attacker');
    game.recentTargets.push({from: 'weak', to: 'marshal'});
    game.byId('weak').hp = 4;
    turn('marshal', 'DUEL');
    assert(playBot(game, 'marshal').ok);
    assert.equal(game.pending.cur, 'attacker');
});

test('Marshal holds an attack without evidence against healthy unidentified players', () => {
    const { game, turn } = setup();
    game.byId('weak').hp = 4;
    turn('marshal', 'BANG');
    const bot = game.cur;
    assert(playBot(game, bot.id).ok);
    assert.equal(bot.hand.length, 1);
    assert.notEqual(game.cur, bot);
});

test('Thomas only takes cover from discard when vulnerable and not already protected', () => {
    for (const [hp, held, expected] of [[4, false, false], [2, true, false], [2, false, true]]) {
        const { game, turn } = setup();
        turn('other', ...(held ? ['MISSED'] : []));
        const bot = game.cur;
        Object.assign(bot, { char: 'PEDRO', hp });
        game.deck = [card('BANG'), card('BEER')];
        game.discard = [card('MISSED')];
        game.drawForTurn(bot);
        assert(playBot(game, bot.id).ok);
        assert.equal(game.discard.length === 0, expected);
    }
});

test('Paul removes a scope before another item to preserve extra distance', () => {
    const { game, turn } = setup();
    turn('other', 'CAT_BALOU');
    game.cur.char = 'PAUL';
    const marshal = game.byId('marshal');
    marshal.table = [card('BARREL'), card('SCOPE')];
    assert(playBot(game, game.cur.id).ok);
    assert.deepEqual(marshal.table.map(c => c.key), ['BARREL']);
});

test('Gringo risks a hit only with health, recovery and enough cards to steal', () => {
    for (const [hp, heal, size, risk] of [[3,true,2,true], [2,true,2,false], [3,false,2,false], [3,true,0,false]]) {
        const { game, turn } = setup();
        turn('marshal', 'BANG', ...['SCOPE', 'BARREL'].slice(0, size));
        const bot = game.byId('other');
        Object.assign(bot, { char: 'GRINGO', hp, maxHp: 3, hand: [card('MISSED'), ...(heal ? [card('BEER')] : [])] });
        assert(game.play('marshal', 'BANG', bot.id).ok);
        assert(playBot(game, bot.id).ok);
        assert.equal(bot.hp, hp - Number(risk));
        assert.equal(game.byId('marshal').hand.length, size - Number(risk));
    }
});

test('Suzy plays her shot before the last duel and draws a fresh card', () => {
    const { game, turn } = setup();
    turn('other', 'DUEL', 'BANG');
    const bot = game.cur;
    bot.char = 'SUZY';
    game.deck = [card('SCOPE')];
    assert(playBot(game, bot.id).ok);
    assert.equal(game.pending.type, 'bang');
    assert(game.respond('marshal', null).ok);
    assert(playBot(game, bot.id).ok);
    assert.equal(game.pending.type, 'duel');
    assert.equal(bot.hand[0].key, 'SCOPE');
});

test('Doc spends a used-up shot and a duplicate instead of cover', () => {
    const { game, turn } = setup();
    turn('other', 'MISSED', 'BANG', 'SCOPE');
    const bot = game.cur;
    bot.hp = 2;
    bot.table = [card('SCOPE')];
    game.bangUsed = true;
    assert(playBot(game, bot.id).ok);
    assert.equal(bot.hp, 3);
    assert.deepEqual(bot.hand.map(c => c.key), ['MISSED']);
});

test('Kit keeps a shot and the scope that makes the Marshal reachable', () => {
    const { game, turn } = setup();
    turn('other');
    game.cur.char = 'KIT';
    game.byId('marshal').table = [card('MUSTANG')];
    game.deck = [card('MISSED'), card('BANG'), card('SCOPE')];
    game.drawForTurn(game.cur);
    assert(playBot(game, game.cur.id).ok);
    assert.equal(game.deck.at(-1).key, 'MISSED');
});

test('Lucky steals a barrel before a weapon and equips it', () => {
    const { game, turn } = setup();
    turn('deputy', 'PANIC');
    const bot = game.cur;
    bot.char = 'LUCKY';
    game.byId('weak').table = [card('SCHOFIELD'), card('BARREL')];
    game.attacksOnMarshal.set('weak', {direct:1, mass:0});
    assert(playBot(game, bot.id).ok);
    assert.equal(bot.hand[0].key, 'BARREL');
    assert(playBot(game, bot.id).ok);
    assert.equal(bot.table[0].key, 'BARREL');
});
