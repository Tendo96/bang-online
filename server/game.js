'use strict';
const { rolesPool, cardTypes, createDeck, shuffle, isExplosion } = require('./gameLogic');
const { CHARACTERS, CHAR } = require('./characters');

const ok = { ok: true };
const fail = err => ({ ok: false, err });
const TURN_LOG_PREFIX = '— Ход игрока ';
const isTurnHeading = line => line.startsWith(TURN_LOG_PREFIX) && line.endsWith(' —');
const playedAs = (card, key) => card.key === key
    ? `«${card.name}»`
    : `«${card.name}» как «${cardTypes[key].name}»`;

class Game {
    constructor(list) {
        this.deck = createDeck();
        this.discard = [];
        this.logLines = [];
        this.lastAttack = null;
        this.cardFlights = [];
        this.cardEffects = [];
        this.attacksOnMarshal = new Map();
        this.marshalHealers = new Set();
        this.recentTargets = []; // Только публичные цели, без содержимого рук.
        this.pending = null;   // ожидание ответа: bang | gatling | indians | duel | store
        this.phase = 'play';   // play | discard | over
        this.winner = null;
        this.bangUsed = false;

        const roles = shuffle([...rolesPool[list.length]]);
        const chars = shuffle([...CHARACTERS]);
        this.players = list.map((p, i) => {
            const maxHp = chars[i].hp + (roles[i] === 'Маршал' ? 1 : 0);
            return { id: p.id, name: p.name, role: roles[i], char: chars[i].key, hp: maxHp, maxHp, hand: [], table: [], alive: true };
        });
        this.stats = new Map(list.map(p => [p.id, { damage: 0, healing: 0, cards: 0 }]));
        this.players.forEach(p => p.hand.push(...this.draw(p.hp)));
        this.turn = this.players.findIndex(p => p.role === 'Маршал');
        this.startTurn();
        this.cardFlights.length = 0;
    }

    // ---------- вспомогательные ----------
    get cur() { return this.players[this.turn]; }
    byId(id) { return this.players.find(p => p.id === id); }
    alive() { return this.players.filter(p => p.alive); }
    say(t) {
        this.logLines.push(t);
        if (this.logLines.length > 40) {
            const keepHeading = isTurnHeading(this.logLines[0]) && !isTurnHeading(this.logLines[1]);
            this.logLines.splice(keepHeading ? 1 : 0, 1);
        }
    }

    recordAttack(attack, playerId, kind, from = attack?.from) {
        if (!attack) return;
        attack.outcomes.push({ playerId, kind, from });
        this.lastAttack = attack;
    }
    has(p, key) { return p.table.some(c => c.key === key); }
    drop(c) { this.discard.push(c); }

    discardGear(player, card) {
        this.drop(card);
        this.cardFlights.push({ from: player.id, zone: 'discard', card, equipment: true });
    }

    drawToHand(player, count) {
        const cards = this.draw(count, player.id);
        player.hand.push(...cards);
        return cards;
    }

    draw(n, recipient) {
        const out = [];
        while (n-- > 0) {
            if (!this.deck.length && this.discard.length) {
                this.cardFlights.push({ from: 'discard', zone: 'shuffle' });
                this.deck = shuffle(this.discard);
                this.discard = [];
            }
            if (!this.deck.length) break;
            out.push(this.deck.pop());
            if (recipient) this.cardFlights.push({ from: 'deck', to: recipient, zone: 'hand' });
        }
        return out;
    }

    checkCard(player, kind, isGood, resolve) {
        const cards = this.draw(player.char === 'LUCKY' ? 2 : 1);
        if (cards.length < 2) {
            this.discard.push(...cards);
            resolve(cards[0] || { rank: '?', suit: '' });
            return;
        }

        const [first, second] = cards;
        this.say(`${player.name} вскрывает две карты: ${first.rank}${first.suit} и ${second.rank}${second.suit}`);
        this.pending = { type: 'check', kind, cur: player.id, cards, previous: this.pending, isGood, resolve };
    }

    chooseCheck(pid, cardId) {
        const check = this.pending;
        if (check?.type !== 'check' || check.cur !== pid) return fail('Сейчас не нужно выбирать карту проверки');
        const selected = check.cards.find(card => card.id === cardId);
        if (!selected) return fail('Выберите одну из двух вскрытых карт');

        this.pending = check.previous;
        this.discard.push(...check.cards.filter(card => card !== selected), selected);
        this.say(`${this.byId(pid).name} выбирает ${selected.rank}${selected.suit}`);
        check.resolve(selected);
        if (!this.winner) this.suzy();
        return ok;
    }

    autoCheck() {
        const check = this.pending;
        const selected = check.cards.find(check.isGood) || check.cards[0];
        return this.chooseCheck(check.cur, selected.id);
    }

    others(p) {
        const n = this.players.length, i = this.players.indexOf(p), out = [];
        for (let k = 1; k < n; k++) { const q = this.players[(i + k) % n]; if (q.alive) out.push(q); }
        return out;
    }
    nextAlive(p) { return this.others(p)[0] || p; }

    range(p) { const w = p.table.find(c => c.action === 'weapon'); return w ? w.range : 1; }

    dist(a, b) {
        const al = this.alive(), i = al.indexOf(a), j = al.indexOf(b);
        const d = Math.abs(i - j);
        let r = Math.min(d, al.length - d);
        if (this.has(b, 'MUSTANG')) r++;
        if (b.char === 'PAUL') r++;
        if (this.has(a, 'SCOPE')) r--;
        if (a.char === 'ROSE') r--;
        return Math.max(1, r);
    }

    tryBarrel(target, need, resolve) {
        let tries = Number(this.has(target, 'BARREL')) + Number(target.char === 'JOURDONNAIS');
        let hits = 0;
        const nextCheck = () => {
            if (tries === 0 || hits >= need) return resolve(hits);
            tries--;
            this.checkCard(target, 'barrel', card => card.suit === '♥', card => {
                const hit = card.suit === '♥';
                this.say(`${target.name} проверяет бочку: ${card.rank}${card.suit} — ${hit ? 'выстрел мимо!' : 'не повезло'}`);
                if (hit) hits++;
                nextCheck();
            });
        };
        nextCheck();
    }

    // Элла Пустая Ладонь берёт карту, как только рука опустела
    suzy() {
        this.alive().forEach(p => {
            if (p.char === 'SUZY' && !p.hand.length) {
                this.drawToHand(p, 1);
                this.say(`${p.name} берёт карту — рука опустела`);
            }
        });
    }

    // ---------- ход ----------
    startTurn() {
        const p = this.cur;
        this.bangUsed = false;
        this.phase = 'play';
        this.say(`${TURN_LOG_PREFIX}${p.name} —`);

        const charge = p.table.find(card => card.key === 'DYNAMITE');
        if (!charge) return this.checkPrison(p);

        this.checkCard(p, 'dynamite', card => !isExplosion(card), card => {
            p.table.splice(p.table.indexOf(charge), 1);
            this.say(`${p.name} проверяет пороховой заряд: ${card.rank}${card.suit}`);
            if (isExplosion(card)) {
                this.discardGear(p, charge);
                this.say('💥 Пороховой заряд взорвался! −3 ❤️');
                this.damage(p, 3, null);
                if (this.winner) return;
                if (!p.alive) return this.nextTurn();
            } else {
                const next = this.nextAlive(p);
                next.table.push(charge);
                this.cardFlights.push({ from: p.id, to: next.id, card: charge, zone: 'table' });
                this.say('Пороховой заряд переходит к следующему игроку');
            }
            this.checkPrison(p);
        });
    }

    checkPrison(p) {
        const prison = p.table.find(card => card.key === 'PRISON');
        if (!prison) return this.drawForTurn(p);

        this.checkCard(p, 'prison', card => card.suit === '♥', card => {
            p.table.splice(p.table.indexOf(prison), 1);
            this.discardGear(p, prison);
            if (card.suit === '♥') {
                this.say(`${p.name} выходит из тюрьмы (${card.rank}${card.suit})`);
                this.drawForTurn(p);
            } else {
                this.say(`${p.name} остаётся в тюрьме (${card.rank}${card.suit}) и пропускает ход`);
                this.nextTurn();
            }
        });
    }

    drawForTurn(p) {
        if (p.char === 'KIT') {
            const three = this.draw(3);
            if (three.length === 3) { this.pending = { type: 'draw', kind: 'KIT', from: p.id, cur: p.id, cards: three }; return; }
            p.hand.push(...three);
            return;
        }
        if ((p.char === 'PEDRO' && this.discard.length) || (p.char === 'JESSE' && this.others(p).some(o => o.hand.length))) {
            this.pending = { type: 'draw', kind: p.char, from: p.id, cur: p.id };
            return;
        }
        const cards = this.drawToHand(p, 2);
        if (p.char === 'BLACKJACK' && cards[1]) {
            this.say(`${p.name} показывает вторую карту: ${cards[1].rank}${cards[1].suit}`);
            if (cards[1].suit === '♥' || cards[1].suit === '♦') this.drawToHand(p, 1);
        }
    }

    nextTurn() {
        if (this.winner) return;
        this.turn = this.players.indexOf(this.nextAlive(this.cur));
        this.startTurn();
    }

    afterResolve() {
        if (this.winner) return;
        if (!this.cur.alive) this.nextTurn();
    }

    // ---------- урон и смерть ----------
    damage(p, n, src) {
        const before = p.hp;
        p.hp -= n;
        // Если спастись нельзя, вся рука остаётся для обычного разбора выбытия.
        if (p.hp <= 0 && this.alive().length > 2) {
            const needed = 1 - p.hp;
            const ale = p.hand.filter(c => c.key === 'BEER').slice(0, needed);
            if (ale.length === needed) {
                for (const card of ale) {
                    p.hand.splice(p.hand.indexOf(card), 1);
                    this.drop(card);
                }
                p.hp += needed;
                this.stats.get(p.id).cards += needed;
                this.stats.get(p.id).healing += needed;
                this.say(`${p.name} использует карту «Кружка эля»${needed > 1 ? ' ×' + needed : ''} и остаётся в игре`);
            }
        }
        if (p.hp <= 0) this.kill(p, src);
        else {
            if (p.char === 'BART') {
                this.drawToHand(p, n);
                this.say(`${p.name} берёт ${n} карт за полученный урон`);
            }
            if (p.char === 'GRINGO' && src && src !== p) {
                for (let i = 0; i < n && src.hand.length; i++) {
                    this.cardFlights.push({ from: src.id, to: p.id, zone: 'hand' });
                    p.hand.push(src.hand.splice(Math.floor(Math.random() * src.hand.length), 1)[0]);
                    this.say(`${p.name} забирает карту у ${src.name}`);
                }
            }
        }
        const lost = before - p.hp;
        if (src && src !== p) this.stats.get(src.id).damage += lost;
        if (lost > 0) this.cardEffects.push({ playerId: p.id, kind: 'damage', amount: lost, explosion: !src && n === 3 });
        this.suzy();
    }

    kill(p, src) {
        p.alive = false;
        p.hp = 0;
        this.say(`💀 ${p.name} выбывает. Роль: ${p.role}`);
        const sam = this.alive().find(x => x.char === 'SAM');
        if (sam) {
            for (const card of p.hand) this.cardFlights.push({ from: p.id, to: sam.id, zone: 'hand' });
            for (const card of p.table) this.cardFlights.push({ from: p.id, to: sam.id, zone: 'hand', card });
            sam.hand.push(...p.hand, ...p.table);
            this.say(`${sam.name} забирает все карты выбывшего`);
        } else {
            this.discard.push(...p.hand);
            for (const card of p.table) this.discardGear(p, card);
        }
        p.hand = []; p.table = [];
        if (src && src !== p && src.alive) {
            if (p.role === 'Головорез') {
                this.drawToHand(src, 3);
                this.say(`${src.name} берёт 3 карты за головореза`);
            } else if (p.role === 'Конвойный' && src.role === 'Маршал') {
                this.discard.push(...src.hand);
                for (const card of src.table) this.discardGear(src, card);
                src.hand = []; src.table = [];
                this.say('Маршал убил конвойного и сбрасывает все карты');
            }
        }
        this.checkWin();
    }

    checkWin() {
        const al = this.alive();
        const sheriff = this.players.find(p => p.role === 'Маршал');
        if (!sheriff.alive) this.winner = (al.length === 1 && al[0].role === 'Отступник') ? 'Отступник' : 'Головорезы';
        else if (!al.some(p => p.role === 'Головорез' || p.role === 'Отступник')) this.winner = 'Маршал и Конвойные';
        if (this.winner) {
            this.pending = null;
            this.phase = 'over';
            this.say(`🏆 Победа: ${this.winner}`);
        }
    }

    // ---------- розыгрыш карт ----------
    play(pid, cardId, targetId, pickId) {
        if (this.winner) return fail('Игра окончена');
        if (this.pending) return fail('Сначала нужно завершить текущее действие');
        const p = this.cur;
        if (p.id !== pid || this.phase !== 'play') return fail('Сейчас не ваш ход');
        const c = p.hand.find(x => x.id === cardId);
        if (!c) return fail('Нет такой карты');

        // Тэсс Перевёртыш играет «За укрытие» как «На мушке»
        const k = (c.key === 'MISSED' && p.char === 'CALAMITY') ? 'BANG' : c.key;
        const needTarget = k === 'BANG' ? 'range' : c.target;
        const t = targetId ? this.byId(targetId) : null;
        if (needTarget && (!t || !t.alive || t === p)) return fail('Выберите цель');
        const attackSummary = () => {
            this.lastAttack = null;
            return { name: cardTypes[k].name, from: pid, outcomes: [] };
        };
        const take = () => {
            this.stats.get(pid).cards++;
            p.hand.splice(p.hand.indexOf(c), 1);
            // Снятие тюрьмы помогает цели и не должно провоцировать ответную атаку.
            const freed = (k === 'PANIC' || k === 'CAT_BALOU') &&
                t.table.some(card => card.id === pickId && card.key === 'PRISON');
            if (needTarget && !freed) {
                this.recentTargets.push({ from: pid, to: t.id });
                if (this.recentTargets.length > 24) this.recentTargets.shift();
            }
            // Учитываем объявленную атаку до проверки защиты.
            const direct = (k === 'BANG' || k === 'DUEL') && t.role === 'Маршал';
            const mass = (k === 'INDIANS' || k === 'GATLING') && p.role !== 'Маршал';
            if (direct || mass) {
                const record = this.attacksOnMarshal.get(pid) || { direct: 0, mass: 0 };
                if (direct) record.direct++;
                else record.mass++;
                this.attacksOnMarshal.set(pid, record);
            }
            this.cardFlights.push({
                from: pid, to: needTarget ? t.id : null, card: c,
                zone: c.type === 'blue' ? 'table' : 'discard',
            });
        };

        switch (k) {
            case 'MISSED':
                return fail('«За укрытие» играется только в ответ на выстрел');

            case 'BANG': {
                if (this.bangUsed && !this.has(p, 'VOLCANIC') && p.char !== 'WILLY') return fail('Только одна карта «На мушке» за ход');
                if (this.dist(p, t) > this.range(p)) return fail('Цель вне дальности');
                take(); this.drop(c); this.bangUsed = true;
                this.say(`${p.name} играет ${playedAs(c, k)} против ${t.name}`);
                const need = p.char === 'SLAB' ? 2 : 1;
                const attack = attackSummary();
                this.tryBarrel(t, need, hits => {
                    const left = need - hits;
                    if (left > 0) this.pending = { type: 'bang', from: p.id, cur: t.id, needs: left, attack };
                    else {
                        this.cardEffects.push({ playerId: t.id, kind: 'cover' });
                        this.recordAttack(attack, t.id, 'cover');
                    }
                });
                break;
            }

            case 'BEER':
                if (this.alive().length <= 2) return fail('«Кружка эля» не действует, когда осталось двое');
                if (p.hp >= p.maxHp) return fail('Здоровье уже полное');
                take(); this.drop(c); p.hp++;
                this.stats.get(pid).healing++;
                this.say(`${p.name} играет «${c.name}» и восстанавливает здоровье 🍺`);
                break;

            case 'SALOON': {
                take(); this.drop(c);
                const marshal = this.alive().find(a => a.role === 'Маршал');
                if (marshal && marshal !== p && marshal.hp < marshal.maxHp) this.marshalHealers.add(pid);
                for (const a of this.alive()) {
                    if (a.hp >= a.maxHp) continue;
                    a.hp++;
                    this.stats.get(pid).healing++;
                }
                this.say(`${p.name} играет «${c.name}» — все лечатся`);
                break;
            }

            case 'STAGECOACH':
            case 'WELLS_FARGO': {
                const n = k === 'STAGECOACH' ? 2 : 3;
                take(); this.drop(c); this.drawToHand(p, n);
                this.say(`${p.name} играет «${c.name}» и берёт ${n} карты`);
                break;
            }

            case 'CAT_BALOU':
            case 'PANIC': {
                if (k === 'PANIC' && this.dist(p, t) > 1) return fail('«Ловкая рука» работает только на расстоянии 1');
                if (pickId === 'hand') { if (!t.hand.length) return fail('У цели нет карт в руке'); }
                else if (!t.table.some(x => x.id === pickId)) return fail('Выберите карту');
                take(); this.drop(c);
                const src = pickId === 'hand' ? t.hand : t.table;
                const idx = pickId === 'hand' ? Math.floor(Math.random() * src.length) : src.findIndex(x => x.id === pickId);
                const card = src.splice(idx, 1)[0];
                if (k === 'PANIC') {
                    p.hand.push(card);
                    this.cardFlights.push({ from: t.id, to: pid, card: pickId === 'hand' ? undefined : card, zone: 'hand' });
                    this.say(`${p.name} играет «${c.name}» и забирает карту у ${t.name}`);
                } else {
                    this.drop(card);
                    this.cardFlights.push({ from: t.id, card, zone: 'discard' });
                    this.say(`${p.name} играет «${c.name}», ${t.name} сбрасывает «${card.name}»`);
                }
                break;
            }

            case 'DUEL':
                take(); this.drop(c);
                this.say(`${p.name} играет «${c.name}» против ${t.name}`);
                this.pending = { type: 'duel', from: p.id, target: t.id, cur: t.id, attack: attackSummary() };
                break;

            case 'INDIANS':
            case 'GATLING':
                take(); this.drop(c);
                this.say(`${p.name} играет «${c.name}»`);
                this.pending = {
                    type: k === 'INDIANS' ? 'indians' : 'gatling', from: p.id, cur: null,
                    queue: this.others(p).map(x => x.id), attack: attackSummary()
                };
                this.nextInQueue();
                break;

            case 'GENERAL_STORE': {
                take(); this.drop(c);
                const order = [p, ...this.others(p)];
                this.pending = { type: 'store', from: p.id, cards: this.draw(order.length), queue: order.map(x => x.id), cur: p.id };
                this.say(`${p.name} играет «${c.name}» — все выбирают по карте`);
                break;
            }

            case 'PRISON':
                if (t.role === 'Маршал') return fail('Маршала нельзя посадить в тюрьму');
                if (this.has(t, 'PRISON')) return fail('Игрок уже в тюрьме');
                take(); t.table.push(c);
                this.say(`${p.name} играет «${c.name}» против ${t.name} 🔒`);
                break;

            default: // оружие, Мустанг, Прицел, Бочка, Динамит
                if (c.action === 'weapon') {
                    const old = p.table.find(x => x.action === 'weapon');
                    if (old) {
                        p.table.splice(p.table.indexOf(old), 1);
                        this.discardGear(p, old);
                        this.say(`${p.name} сбрасывает со стола «${old.name}»`);
                    }
                } else if (this.has(p, c.key)) return fail('Такая карта уже лежит перед вами');
                take(); p.table.push(c);
                this.say(`${p.name} выкладывает «${c.name}»`);
        }
        this.suzy();
        return ok;
    }

    // Следующая цель для «Шквал огня» / «Индейцы»
    nextInQueue() {
        const pd = this.pending;
        if (this.winner || !pd) return;
        while (pd.queue.length) {
            const t = this.byId(pd.queue.shift());
            if (!t.alive) continue;
            pd.cur = t.id;
            if (pd.type === 'gatling') {
                this.cardFlights.push({ zone: 'focus', to: t.id });
                this.tryBarrel(t, 1, hits => {
                    if (!hits) return;
                    this.cardEffects.push({ playerId: t.id, kind: 'cover' });
                    this.recordAttack(pd.attack, t.id, 'cover');
                    this.nextInQueue();
                });
            }
            return;
        }
        this.pending = null;
        this.afterResolve();
    }

    // Ответ на выстрел / индейцев / дуэль: карта или отказ (cardId = null)
    respond(pid, cardId) {
        const pd = this.pending;
        if (!pd || pd.type === 'store' || pd.type === 'draw' || pd.type === 'check' || pd.cur !== pid) return fail('Сейчас от вас не требуется ответ');
        const p = this.byId(pid);
        const need = (pd.type === 'bang' || pd.type === 'gatling') ? 'MISSED' : 'BANG';
        const allowed = p.char === 'CALAMITY' ? ['MISSED', 'BANG'] : [need];

        if (cardId) {
            const c = p.hand.find(x => x.id === cardId);
            if (!c || !allowed.includes(c.key)) return fail('Эта карта не подходит');
            p.hand.splice(p.hand.indexOf(c), 1);
            this.drop(c);
            this.stats.get(pid).cards++;
            const opponent = pd.from === pid ? pd.target : pd.from;
            this.cardFlights.push({ from: pid, to: opponent, card: c, zone: 'discard' });
            this.say(`${p.name} отвечает картой ${playedAs(c, need)}`);
            if (pd.type === 'duel') pd.cur = pd.cur === pd.from ? pd.target : pd.from;
            else if (pd.type === 'bang') {
                pd.needs = (pd.needs || 1) - 1;
                if (pd.needs <= 0) {
                    this.pending = null;
                    this.cardEffects.push({ playerId: pid, kind: 'cover' });
                    this.recordAttack(pd.attack, pid, 'cover');
                }
            } else {
                if (pd.type === 'gatling') this.cardEffects.push({ playerId: pid, kind: 'cover' });
                this.recordAttack(pd.attack, pid, 'cover');
                this.nextInQueue();
            }
            this.suzy();
            return ok;
        }

        const src = pd.type === 'duel' ? this.byId(pd.cur === pd.from ? pd.target : pd.from) : this.byId(pd.from);
        this.say(`${p.name} получает урон −1 ❤️`);
        const before = p.hp;
        this.damage(p, 1, src);
        this.recordAttack(pd.attack, pid, !p.alive ? 'eliminated' : p.hp < before ? 'damage' : 'saved', src?.id);
        if (pd.type === 'gatling' || pd.type === 'indians') this.nextInQueue();
        else { this.pending = null; this.afterResolve(); }
        return ok;
    }

    pickStore(pid, cardId) {
        const pd = this.pending;
        if (!pd || pd.type !== 'store' || pd.cur !== pid) return fail('Сейчас не ваш выбор');
        const i = pd.cards.findIndex(c => c.id === cardId);
        if (i < 0) return fail('Нет такой карты');
        const p = this.byId(pid);
        const card = pd.cards.splice(i, 1)[0];
        p.hand.push(card);
        this.cardFlights.push({ from: 'store', to: pid, card, zone: 'hand' });
        this.say(`${p.name} берёт с ярмарки «${card.name}»`);
        pd.queue.shift();
        if (!pd.queue.length || !pd.cards.length) { this.discard.push(...pd.cards); this.pending = null; }
        else pd.cur = pd.queue[0];
        return ok;
    }

    // Выбор способа добора в начале хода: Айра Счётчик, Томас Старьёвщик, Нелл Щипок
    drawChoice(pid, d = {}) {
        const pd = this.pending;
        if (!pd || pd.type !== 'draw' || pd.cur !== pid) return fail('Сейчас не нужно выбирать добор');
        const p = this.byId(pid);
        if (pd.kind === 'KIT') {
            const i = pd.cards.findIndex(c => c.id === d.cardId);
            if (i < 0) return fail('Выберите карту, которую вернёте в колоду');
            this.deck.push(pd.cards.splice(i, 1)[0]);
            p.hand.push(...pd.cards);
            this.say(`${p.name} берёт 2 карты, третью возвращает на верх колоды`);
        } else if (pd.kind === 'PEDRO' && d.mode === 'discard' && this.discard.length) {
            const top = this.discard.pop();
            p.hand.push(top);
            this.cardFlights.push({ from: 'discard', to: pid, card: top, zone: 'hand' });
            this.drawToHand(p, 1);
            this.say(`${p.name} берёт из сброса «${top.name}»`);
        } else if (pd.kind === 'JESSE' && d.targetId) {
            const t = this.byId(d.targetId);
            if (!t || !t.alive || t === p || !t.hand.length) return fail('У этого игрока нельзя взять карту');
            p.hand.push(t.hand.splice(Math.floor(Math.random() * t.hand.length), 1)[0]);
            this.cardFlights.push({ from: t.id, to: pid, zone: 'hand' });
            this.drawToHand(p, 1);
            this.say(`${p.name} берёт карту из руки ${t.name}`);
        } else this.drawToHand(p, 2);
        this.pending = null;
        this.suzy();
        return ok;
    }

    // Док Шов: две карты на сброс — одна жизнь
    ability(pid, ids) {
        const p = this.byId(pid), pd = this.pending;
        if (this.winner) return fail('Игра окончена');
        if (!p || !p.alive || p.char !== 'SID') return fail('У вашего персонажа нет такой способности');
        const myTurn = this.cur === p && this.phase === 'play' && !pd;
        const responding = pd && pd.cur === pid && pd.type !== 'store' && pd.type !== 'draw' && pd.type !== 'check';
        if (!myTurn && !responding) return fail('Сейчас нельзя использовать способность');
        if (p.hp >= p.maxHp) return fail('Здоровье уже полное');
        const uniq = [...new Set(Array.isArray(ids) ? ids : [])];
        if (uniq.length !== 2) return fail('Выберите две карты');
        const cards = uniq.map(id => p.hand.find(c => c.id === id));
        if (cards.some(c => !c)) return fail('Нет такой карты');
        for (const card of cards) {
            p.hand.splice(p.hand.indexOf(card), 1);
            this.drop(card);
            this.cardFlights.push({ from: pid, card, zone: 'discard' });
        }
        p.hp++;
        this.stats.get(pid).healing++;
        this.say(`${p.name} сбрасывает 2 карты и лечится ❤️`);
        this.suzy();
        return ok;
    }

    endTurn(pid) {
        if (this.winner) return fail('Игра окончена');
        const p = this.cur;
        if (this.pending || p.id !== pid || this.phase !== 'play') return fail('Сейчас нельзя завершить ход');
        if (p.hand.length > p.hp) { this.phase = 'discard'; return ok; }
        this.nextTurn();
        return ok;
    }

    discardCard(pid, cardId) {
        const p = this.cur;
        if (p.id !== pid || this.phase !== 'discard') return fail('Сейчас не нужно сбрасывать карты');
        const i = p.hand.findIndex(c => c.id === cardId);
        if (i < 0) return fail('Нет такой карты');
        const [card] = p.hand.splice(i, 1);
        this.drop(card);
        this.say(`${p.name} сбрасывает «${card.name}» в конце хода`);
        this.cardFlights.push({ from: pid, card, zone: 'discard' });
        this.suzy();
        if (p.hand.length <= p.hp) this.nextTurn();
        return ok;
    }

    // ---------- что видит конкретный игрок ----------
    results() {
        if (!this.winner) return null;
        const roles = { 'Головорезы': ['Головорез'], 'Отступник': ['Отступник'], 'Маршал и Конвойные': ['Маршал', 'Конвойный'] };
        const rows = this.players.map(p => {
            const stats = this.stats.get(p.id);
            return { id: p.id, ...stats, won: roles[this.winner].includes(p.role),
                score: 2 * (stats.damage + stats.healing) + stats.cards };
        });
        const best = Math.max(...rows.filter(r => r.won).map(r => r.score));
        return rows.map(r => ({ ...r, best: r.won && r.score === best }));
    }

    viewFor(pid) {
        const me = this.byId(pid);
        const pd = this.pending;
        const top = this.discard.at(-1);
        const need = !pd || pd.type === 'store' || pd.type === 'draw' || pd.type === 'check' ? null : (pd.type === 'bang' || pd.type === 'gatling') ? 'MISSED' : 'BANG';

        // Тэсс Перевёртыш: клиент видит «На мушке» и «За укрытие» так, как их сейчас можно сыграть
        let hand = me.hand;
        if (me.char === 'CALAMITY') {
            hand = hand.map(c => {
                if (c.key !== 'MISSED' && c.key !== 'BANG') return c;
                if (pd && pd.cur === pid && need) return { ...c, printedKey: c.key, key: need };
                if (!pd && c.key === 'MISSED') return { ...c, printedKey: c.key, key: 'BANG', target: 'range' };
                return c;
            });
        }

        return {
            me: { id: me.id, hand },
            players: this.players.map(p => ({
                id: p.id, name: p.name, hp: p.hp, maxHp: p.maxHp, alive: p.alive,
                char: { key: p.char, name: CHAR[p.char].name, desc: CHAR[p.char].desc },
                handCount: p.hand.length, table: p.table,
                // Роли скрыты, кроме маршала, своей, мёртвых и конца игры
                role: (p.role === 'Маршал' || p.id === pid || !p.alive || this.winner) ? p.role : null,
                dist: (me.alive && p.alive && p !== me) ? this.dist(me, p) : null
            })),
            range: this.range(me),
            turn: this.cur.id,
            phase: this.phase,
            bangUsed: this.bangUsed,
            deckCount: this.deck.length,
            discardTop: top ? { key: top.key, icon: top.icon, name: top.name, rank: top.rank, suit: top.suit, type: top.type } : null,
            winner: this.winner, results: this.results(),
            log: this.logLines,
            lastAttack: this.lastAttack,
            pending: pd && {
                type: pd.type, kind: pd.kind || null, from: pd.from, cur: pd.cur, target: pd.target || null, need, needs: pd.needs || 1,
                cards: (pd.type === 'store' || (['draw', 'check'].includes(pd.type) && pd.cur === pid)) ? pd.cards : undefined
            }
        };
    }
}

module.exports = { Game };
