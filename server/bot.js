'use strict';
const { autoRespond } = require('./autopilot');
const { cardTypes, rolesPool } = require('./gameLogic');

const has = (player, key) => player.table.some(c => c.key === key);
const weapon = player => player.table.find(c => c.action === 'weapon');
const isShot = (self, c) => c.key === 'BANG' || (self.char.key === 'CALAMITY' && c.key === 'MISSED');

// Память складывается из открытых действий, включая атаки, от которых защитились.
// Бот не получает доступ к настоящим ролям живых соперников или их рукам.
function readTable(view, { attacksOnMarshal, marshalHealers, recentTargets }) {
    const { hand, id } = view.me;
    const self = view.players.find(p => p.id === id);
    const others = view.players.filter(p => p.alive && p.id !== id);
    const marshal = view.players.find(p => p.role === 'Маршал');
    const deputy = self.role === 'Конвойный';
    const outlaw = self.role === 'Головорез';
    const renegade = self.role === 'Отступник';
    const finalPair = others.length === 1;
    const law = deputy || self === marshal;
    const shots = hand.filter(c => isShot(self, c)).length;
    const unlimited = self.char.key === 'WILLY' || has(self, 'VOLCANIC');
    const attackers = others.filter(p => attacksOnMarshal.get(p.id)?.direct);
    const protectMarshal = renegade && !finalPair && (marshal.hp <= 2 || (marshal.hp === 3 && attackers.length >= 2));
    // Состав известен по числу мест. Учитываем свою роль и раскрытые роли выбывших.
    const teammate = outlaw ? 'Головорез' : 'Конвойный';
    const alliesPossible = rolesPool[view.players.length].filter(role => role === teammate).length >
        view.players.filter(p => p.role === teammate).length;

    const targets = [];
    for (const p of others) {
        if (p === marshal && !outlaw && !(renegade && finalPair)) continue;
        const { direct = 0, mass = 0 } = attacksOnMarshal.get(p.id) || {};
        const history = recentTargets.filter(action => action.from === p.id);
        const hostile = history.some(action => action.to === id);
        const hinderedMarshal = history.some(action => action.to === marshal.id);
        const defender = !direct && history.some(action => attacksOnMarshal.get(action.to)?.direct);
        const helped = marshalHealers.has(p.id);
        // Не трогаем вероятного союзника, пока он сам не пошёл против нас.
        if (outlaw && alliesPossible && direct && !hostile && p !== marshal) continue;

        let priority = (5 - p.hp) * 3 + (hostile ? 6 : 0);
        if (p === marshal) priority += 120;
        else if (law) {
            if (direct) priority += 65 + Math.min(direct, 5) * 5;
            else if (mass || hinderedMarshal) priority += 24;
            else if (alliesPossible && defender && !hostile) priority -= 24;
            if (helped) priority -= 1;
        } else if (outlaw) {
            if (defender) priority += 19;
            if (helped) priority += 3;
            if (alliesPossible && (mass || hinderedMarshal)) priority -= 10;
        } else if (protectMarshal) {
            if (direct) priority += 50;
            else if (mass || hinderedMarshal) priority += 20;
        } else {
            // Отступник при сильном Маршале ослабляет его вероятную поддержку.
            if (alliesPossible && defender) priority += 25;
            if (helped && !direct) priority += 7;
            priority += Math.min(p.handCount, 5) + p.table.length * 2;
        }
        if (self.char.key === 'SAM' && p.hp === 1) priority += 5;
        if (p.hp > 1 && (p.char.key === 'BART' || (p.char.key === 'GRINGO' && hand.length > 1))) priority -= 2;
        targets.push({ player: p, priority });
    }
    targets.sort((a, b) => b.priority - a.priority);
    return { self, hand, discard: view.discardTop, others, marshal, deputy, outlaw, renegade, finalPair, targets,
        protectMarshal, shots, unlimited, range: view.range, bangUsed: view.bangUsed };
}

function useSaloon(t) {
    const { self, marshal, others, deputy, outlaw, protectMarshal } = t;
    const critical = marshal.hp <= 2 && marshal.maxHp - marshal.hp > 1;
    if (deputy) return critical;
    if (protectMarshal && critical) return true;
    if (t.renegade && t.finalPair && marshal.hp < marshal.maxHp) return false;
    if (self.hp === self.maxHp || (outlaw && marshal.hp < marshal.maxHp)) return false;
    return self.hp <= 2 || !others.some(p => p.hp < p.maxHp);
}

function safeMassAttack(t) {
    if (t.deputy || (t.renegade && !t.finalPair)) return false;
    if (t.outlaw && t.marshal.hp === 1) return true;
    return !t.others.some(p => p.hp === 1 && !t.targets.some(x => x.player === p && x.priority >= 0));
}

function useCharge(t) {
    // У Отиса две карты на проверку. Остальным нужен запас здоровья на случай взрыва.
    if (t.deputy || (t.renegade && !t.finalPair)) return false;
    if (t.self.hp <= 3 && !(t.self.char.key === 'LUCKY' && t.self.hp >= 2)) return false;
    return t.finalPair || (safeMassAttack(t) && (t.outlaw || t.self.char.key === 'LUCKY'));
}

// Одинаковая оценка для ярмарки, способностей, лишних карт и лечения Дока.
function value(t, c) {
    const { self, finalPair, shots, unlimited, range } = t;
    const type = cardTypes[c.key];
    if (type?.action === 'weapon') {
        if (c.key === 'VOLCANIC' && !unlimited && shots >= 2) return 9;
        return type.range > range ? 6 + type.range / 2 : 1;
    }
    if (self.char.key === 'CALAMITY' && isShot(self, c)) return 9;
    switch (c.key) {
        case 'WELLS_FARGO': return 12;
        case 'STAGECOACH': return 11;
        case 'BEER': return finalPair ? 0 : self.hp < self.maxHp ? 10 : 6;
        case 'SALOON': return t.deputy ? 20 : useSaloon(t) ? 9 : 2;
        case 'MISSED': return self.hp <= 2 ? 9 : 7;
        case 'BANG': return unlimited || self.char.key === 'SLAB' ? 8 : 6;
        case 'BARREL': case 'MUSTANG': case 'SCOPE':
            return has(self, c.key) ? 0 : c.key === 'SCOPE' ? 6 : 8;
        case 'GATLING': case 'INDIANS': return safeMassAttack(t) ? 7 : 1;
        case 'DYNAMITE': return useCharge(t) ? 4 : 0;
        case 'PANIC': return t.targets.some(x => x.player.dist === 1) ? 8 : 3;
        case 'CAT_BALOU': return 7;
        case 'PRISON': return t.targets.some(x => x.player !== t.marshal && !has(x.player, 'PRISON')) ? 6 : 0;
        case 'DUEL': return shots ? 6 : 3;
        case 'GENERAL_STORE': return 5;
        default: return 0;
    }
}

function leastUseful(t, cards) {
    const seen = new Set();
    return cards.map(card => {
        let score = value(t, card);
        if (seen.has(card.key) && (card.type === 'blue' || (card.key === 'BANG' && !t.unlimited))) score -= 3;
        seen.add(card.key);
        return { card, score };
    }).sort((a, b) => a.score - b.score);
}

function drawChoice(t, pending) {
    if (pending.kind === 'KIT') return { cardId: leastUseful(t, pending.cards)[0].card.id };
    if (pending.kind === 'PEDRO' && t.discard && value(t, t.discard) >= 7) return { mode: 'discard' };
    if (pending.kind === 'JESSE') {
        const victim = t.targets.find(({player, priority}) => priority >= 0 && player.handCount &&
            !(player.char.key === 'SUZY' && player.handCount === 1));
        if (victim) return { targetId: victim.player.id };
    }
    return { mode: 'deck' };
}

function healingPair(t, pending) {
    const { self, hand } = t;
    if (self.char.key !== 'SID' || self.hp >= self.maxHp || hand.length < 2) return null;
    if (pending) {
        const defenses = hand.filter(c => c.key === pending.need);
        if (defenses.length >= pending.needs) return null;
        if (!t.finalPair && hand.some(c => c.key === 'BEER')) return null;
    }
    const available = hand.filter(c => !(t.deputy && c.key === 'SALOON'));
    if (available.length < 2) return null;
    const [first, second] = leastUseful(t, available);
    const urgent = self.hp === 1 || (self.hp === 2 && (pending || hand.length > self.hp));
    if (!urgent && (pending || second.score > 4)) return null;
    return [first.card.id, second.card.id];
}

// Отрицательные эффекты лучше оставить у соперника. Скрытая карта всегда случайна.
function pickFrom(p) {
    const useful = ['MUSTANG', 'BARREL', 'SCOPE'];
    const gear = weapon(p) || useful.map(key => p.table.find(c => c.key === key)).find(Boolean);
    return gear?.id ?? (p.handCount ? 'hand' : null);
}

// Сопоставляем доступные действия, ничего не разыгрывая до выбора.
// Лечение и добор обычно идут первыми. Для адресных карт важнее приоритет цели.
function choosePlay(t) {
    const { self, hand, deputy, marshal, shots, unlimited, targets, range, bangUsed } = t;
    let best = null;
    function offer(score, card, target, pick) {
        if (score > (best?.score ?? 0)) best = { score, card, target, pick };
    }
    const adjacent = targets.some(x => x.player.dist === 1 && x.priority >= 0);
    const burst = adjacent && (shots > 1 || (bangUsed && shots > 0)) && self.char.key !== 'WILLY';
    for (const card of hand) {
        if (card.action === 'weapon') {
            if (card.key === 'VOLCANIC' && burst && !unlimited) offer(195, card);
            else if (!(burst && has(self, 'VOLCANIC')) && card.range > range) offer(170 + card.range, card);
            else if (!weapon(self) && card.key === 'VOLCANIC' && !unlimited) offer(165, card);
            continue;
        }
        switch (card.key) {
            case 'SALOON':
                if (useSaloon(t)) offer(deputy || t.protectMarshal ? 240 : 188, card);
                break;
            case 'BEER':
                if (!t.finalPair && self.hp < self.maxHp) offer(220, card);
                break;
            case 'WELLS_FARGO': case 'STAGECOACH':
                offer(205, card);
                break;
            case 'MUSTANG': case 'SCOPE': case 'BARREL':
                if (!has(self, card.key)) offer(180, card);
                break;
            case 'GENERAL_STORE':
                offer(32, card);
                break;
            case 'DYNAMITE':
                if (useCharge(t) && !has(self, 'DYNAMITE')) offer(12, card);
                break;
            case 'INDIANS': case 'GATLING':
                if (safeMassAttack(t)) offer(t.outlaw && marshal.hp === 1 ? 145 : 39, card);
                break;
            case 'BANG': case 'DUEL': case 'PRISON': case 'PANIC': case 'CAT_BALOU':
                for (const { player: p, priority } of targets) {
                    if (priority < 0) continue;
                    if (card.key === 'BANG') {
                        if ((bangUsed && !unlimited) || p.dist > range) continue;
                        const cover = has(p, 'BARREL') || p.char.key === 'JOURDONNAIS';
                        const penalty = cover && self.char.key !== 'SLAB' ? 8 : 0;
                        offer(priority + 50 - penalty, card, p);
                    } else if (card.key === 'DUEL') {
                        // Не начинаем заведомо рискованную дуэль без карт для ответа.
                        if (shots === 0 && p.handCount > 0 && self.hp === 1) continue;
                        if (!t.finalPair && p.handCount > shots + 1 && (self.hp <= 2 || t.renegade)) continue;
                        offer(priority + (shots >= p.handCount ? 46 : 27), card, p);
                    } else if (card.key === 'PRISON') {
                        if (p !== marshal && !has(p, 'PRISON')) offer(priority + 33, card, p);
                    } else {
                        if (card.key === 'PANIC' && p.dist > 1) continue;
                        const pick = pickFrom(p);
                        if (!pick) continue;
                        const strip = pick !== 'hand' || p.handCount === 1;
                        offer(priority + (strip ? 58 : 40) + (card.key === 'PANIC' ? 3 : 0), card, p, pick);
                    }
                }
        }
    }
    return best;
}

function playBot(game, id) {
    const view = game.viewFor(id);
    const { pending } = view;
    if (pending?.type === 'check') return game.autoCheck();
    const t = readTable(view, game);
    if (pending?.type === 'store') {
        const best = pending.cards.reduce((a, b) => value(t, b) > value(t, a) ? b : a);
        return game.pickStore(id, best.id);
    }
    if (pending?.type === 'draw') return game.drawChoice(id, drawChoice(t, pending));
    if (view.phase === 'discard') return game.discardCard(id, leastUseful(t, t.hand)[0].card.id);
    if (pending) {
        const pair = healingPair(t, pending);
        if (pair) return game.ability(id, pair);
        // Не доводим дуэль со своим Маршалом до его гибели.
        if (pending.type === 'duel' && pending.from === t.marshal.id &&
            (t.deputy || (t.renegade && !t.finalPair && t.marshal.hp === 1)) &&
            (t.self.hp > 1 || t.marshal.hp === 1)) return game.respond(id, null);
        return autoRespond(game, view);
    }
    const action = choosePlay(t);
    if (!action || action.score < 180) {
        const pair = healingPair(t);
        if (pair) return game.ability(id, pair);
    }
    if (!action) return game.endTurn(id);
    return game.play(id, action.card.id, action.target?.id, action.pick);
}

module.exports = { playBot };
