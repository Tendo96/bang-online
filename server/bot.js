'use strict';
const { autoRespond } = require('./autopilot');
const { cardTypes, rolesPool } = require('./gameLogic');

const has = (player, key) => player.table.some(c => c.key === key);
const weapon = player => player.table.find(c => c.action === 'weapon');
const isShot = (self, c) => c.key === 'BANG' || (self.char.key === 'CALAMITY' && c.key === 'MISSED');

// Открытая оценка силы. Неизвестные роли распределяем по оставшимся местам.
function strength(p) {
    return p.hp * 3 + Math.min(p.handCount, 6) + (weapon(p) ? 2 : 0) +
        (has(p, 'BARREL') ? 3 : 0) + (has(p, 'MUSTANG') ? 2 : 0) + (has(p, 'SCOPE') ? 1 : 0);
}

function planRenegade(others, marshal, outlawsLeft, attacks, recent, id) {
    const rivals = others.filter(p => p !== marshal);
    const suspects = rivals.filter(p => attacks.get(p.id)?.direct);
    const known = Math.min(outlawsLeft, suspects.length);
    const unknown = (outlawsLeft - known) / Math.max(1, rivals.length - suspects.length);
    let law = strength(marshal), gang = 0;
    for (const p of rivals) {
        const chance = attacks.get(p.id)?.direct ? known / suspects.length : unknown;
        const power = strength(p);
        gang += chance * power;
        law += (1 - chance) * power;
    }
    const protect = outlawsLeft > 0 && (marshal.hp <= 2 ||
        (marshal.hp === 3 && suspects.length >= 2) ||
        (outlawsLeft >= 2 && suspects.length >= 2 && gang >= law * 0.5));
    // При прочих равных продолжаем старый конфликт вместо открытия второго.
    const rivalsById = new Set(rivals.map(p => p.id));
    const engaged = new Set();
    for (const {from, to} of recent.slice(-10)) {
        if (from === id && rivalsById.has(to)) engaged.add(to);
        if (to === id && rivalsById.has(from)) engaged.add(from);
    }
    // Перед финалом снимаем только полезное снаряжение. Не оставляем Маршала без защиты под огнём.
    const prepare = rivals.length === 1 && !has(marshal, 'DYNAMITE') &&
        outlawsLeft === 1 && marshal.hp >= 4 && rivals[0].hp <= 3;
    return { protect, engaged, prepare, lawAhead: law > gang };
}

// Только публичная история. Выстрел весит больше помехи, массовая атака сама по себе ничего не доказывает.
function planGang(others, marshal, self, slots, attacks, recent, healers) {
    const allies = [], focus = new Set();
    const candidates = [];
    for (const p of others) {
        if (p === marshal) continue;
        const { direct = 0, mass = 0 } = attacks.get(p.id) || {};
        const actions = recent.filter(a => a.from === p.id);
        const pressure = actions.filter(a => a.to === marshal.id).length;
        const hostile = actions.filter(a => a.to === self.id).length;
        const score = direct * 6 + pressure * 3 + Math.min(2, mass) - hostile * 2 - Number(healers.has(p.id));
        if (score >= 3) candidates.push({ p, score });
    }
    candidates.sort((a, b) => b.score - a.score);
    for (const { p } of candidates.slice(0, slots)) {
        allies.push(p);
        for (const action of recent.slice(-10)) {
            if (action.from === p.id) focus.add(action.to);
            if (action.to === p.id) focus.add(action.from);
        }
    }
    return { allies, focus, uncertain: allies.length < slots };
}

// Доверие зависит от открытых действий. Массовая атака и лечение сами по себе роль не раскрывают.
function planLaw(view, self, marshal, slots, attacks, recent, healers) {
    const alive = view.players.filter(p => p.alive);
    const candidates = alive.filter(p => p !== marshal && p !== self);
    const threats = new Set(view.players.filter(p => p.role === 'Головорез' || attacks.get(p.id)?.direct ||
        recent.some(a => a.from === p.id && a.to === marshal.id)).map(p => p.id));
    const trust = new Map(), suspect = new Set();
    // Снятие снаряжения Маршала после его защиты перевешивает прежнюю помощь.
    for (const p of candidates) {
        const actions = recent.filter(a => a.from === p.id);
        const betrayal = actions.findLastIndex(a => a.to === marshal.id);
        if (betrayal > 0 && actions.slice(0, betrayal).some(a => threats.has(a.to))) suspect.add(p.id);
        if (threats.has(p.id) || attacks.get(p.id)?.mass) continue;
        const defended = actions.filter(a => threats.has(a.to)).length;
        const hitGuard = actions.some(a => a.to === self.id);
        if (defended && hitGuard) suspect.add(p.id);
        if (defended && !hitGuard) trust.set(p.id, defended * 2 + Number(healers.has(p.id)));
    }
    // Доверие ограничено числом нераскрытых Конвойных.
    const allies = new Set([...trust.keys()].sort((a, b) => trust.get(b) - trust.get(a)).slice(0, slots));
    const focus = new Set();
    for (const {from, to} of recent.slice(-10)) {
        if ((from === marshal.id || allies.has(from)) && threats.has(to)) focus.add(to);
        if (allies.has(to) && !allies.has(from) && !threats.has(from)) suspect.add(from);
    }
    return { allies, focus, suspect, threats, alive };
}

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
    // Состав известен по числу мест. Учитываем свою роль и раскрытые роли выбывших.
    const teammate = outlaw ? 'Головорез' : 'Конвойный';
    const slots = rolesPool[view.players.length].filter(role => role === teammate).length -
        view.players.filter(p => p.role === teammate).length;
    const alliesPossible = slots > 0;
    const team = law ? planLaw(view, self, marshal, slots, attacksOnMarshal, recentTargets, marshalHealers) : null;
    const gang = outlaw && alliesPossible ?
        planGang(others, marshal, self, slots, attacksOnMarshal, recentTargets, marshalHealers) : null;

    // Считаем оставшихся Головорезов по открытым ролям, без доступа к чужим рукам.
    const outlawsLeft = renegade ? rolesPool[view.players.length].filter(r => r === 'Головорез').length -
        view.players.filter(p => p.role === 'Головорез').length : 0;
    const plan = renegade && !finalPair ?
        planRenegade(others, marshal, outlawsLeft, attacksOnMarshal, recentTargets, id) : null;
    const protectMarshal = !!plan?.protect;
    const targets = [];
    for (const p of others) {
        if (p === marshal && !outlaw && !(renegade && finalPair)) continue;
        const { direct = 0, mass = 0 } = attacksOnMarshal.get(p.id) || {};
        const history = recentTargets.filter(action => action.from === p.id);
        const hostile = history.some(action => action.to === id);
        const hinderedMarshal = history.some(action => action.to === marshal.id);
        const defender = !direct && history.some(action => attacksOnMarshal.get(action.to)?.direct);
        const helped = marshalHealers.has(p.id);
        // Союзников исключаем из адресных атак и краж, включая способность Нелл.
        if (gang?.allies.includes(p)) continue;

        let priority = (5 - p.hp) * 3 + (hostile ? 6 : 0);
        if (p === marshal) priority += 120;
        else if (law) {
            if (direct) priority += 65 + Math.min(direct, 4) * 3;
            else if (hinderedMarshal) priority += team.suspect.has(p.id) ? 48 : 38;
            else if (mass) priority += 24;
            else if (team.suspect.has(p.id)) priority += 19;
            else if (team.allies.has(p.id)) priority -= 45;
            else if (alliesPossible && !hostile && p.hp > 2) priority -= 18;
            if (team.focus.has(p.id)) priority += 15;
            if (helped) priority -= 1;
        } else if (outlaw) {
            if (defender) priority += 19;
            if (helped) priority += 3;
            if (gang?.focus.has(p.id)) priority += 26;
            else if (gang?.uncertain && !hostile && !defender && !helped) priority -= 20;
        } else if (protectMarshal) {
            if (direct) priority += 50 + Math.min(direct, 3) * 4;
            else if (outlawsLeft === others.length - 1) priority += 35;
            else if (mass || hinderedMarshal) priority += 20;
        } else {
            // Отступник при сильном Маршале ослабляет его вероятную поддержку.
            if (alliesPossible && defender) priority += 25;
            if (helped && !direct) priority += 7;
            priority += Math.min(p.handCount, 5) + p.table.length * 2;
        }
        if (self.char.key === 'SAM' && p.hp === 1) priority += 5 + (renegade ? Math.min(8, p.handCount + p.table.length) : 0);
        if (p.hp > 1 && (p.char.key === 'BART' || (p.char.key === 'GRINGO' && hand.length > 1))) priority -= 2;
        if (plan && !protectMarshal && p.hp > 1) {
            if (plan.engaged.has(p.id)) priority += 3;
            // Когда осталась только охрана, пассивная игра может затянуть партию.
            if (!outlawsLeft) priority += 30;
            if (plan.lawAhead && defender) priority += 5;
            if (!plan.lawAhead && direct) priority += 4;
        }
        // Не мешаем вероятному последнему Головорезу ослабить здорового Маршала.
        if (renegade && !protectMarshal && !finalPair && marshal.hp >= 4 && outlawsLeft === 1 &&
            (direct || others.length === 2) && !hostile && p.hp > 1) priority = -1;
        targets.push({ player: p, priority });
    }
    targets.sort((a, b) => b.priority - a.priority);
    return { self, hand, plan, gang, team, discard: view.discardTop, others, marshal, deputy, outlaw, renegade, finalPair, targets,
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
    if (t.team) return !t.others.some(p => p.hp === 1 && !t.team.threats.has(p.id));
    if (t.outlaw) return t.marshal.hp === 1 || !t.gang?.allies.some(p => p.hp === 1);
    return !t.others.some(p => p.hp === 1 && !t.targets.some(x => x.player === p && x.priority >= 0));
}

function useCharge(t) {
    // У Отиса две карты на проверку. Остальным нужен запас здоровья на случай взрыва.
    if (t.deputy || (t.renegade && !t.finalPair)) return false;
    if (t.self.hp <= 3 && !(t.self.char.key === 'LUCKY' && t.self.hp >= 2)) return false;
    return t.finalPair || (safeMassAttack(t) && (t.outlaw || t.self.char.key === 'LUCKY'));
}

// Одинаковая оценка для ярмарки, способностей, лишних карт и лечения Дока.
// Приоритеты при выборе карт и сбросе с учётом способности Отступника.
function specialty(t, key) {
    const hero = t.self.char.key;
    switch (key) {
        case 'MUSTANG': return ['PAUL', 'GRINGO', 'ROSE'].includes(hero) ? 3 : 0;
        case 'BARREL': return ['LUCKY', 'JOURDONNAIS', 'GRINGO'].includes(hero) ? 3 : 0;
        case 'BANG': return ['SLAB', 'WILLY', 'CALAMITY'].includes(hero) ? 2 : 0;
        case 'MISSED': return hero === 'CALAMITY' ? 2 : 0;
        case 'PANIC': return hero === 'ROSE' ? 2 : 0;
        case 'BEER': return ['BART', 'GRINGO', 'PAUL'].includes(hero) ? 2 : 0;
        case 'STAGECOACH': case 'WELLS_FARGO': return hero === 'SID' ? 2 : 0;
        case 'CAT_BALOU': return hero === 'SUZY' ? 2 : 0;
        case 'GATLING': case 'INDIANS':
            return ['PEDRO', 'KIT', 'BLACKJACK', 'JESSE'].includes(hero) ? 1 : 0;
        default: return 0;
    }
}

function value(t, c) {
    const score = baseValue(t, c);
    return t.renegade && score > 0 ? score + specialty(t, c.key) : score;
}

function baseValue(t, c) {
    const { self, finalPair, shots, unlimited, range } = t;
    const type = cardTypes[c.key];
    if (self.char.key === 'LUCKY' && c.key === 'BARREL' && !has(self, c.key)) return 15;
    if (self.char.key === 'PAUL' || self.char.key === 'GRINGO') {
        if (c.key === 'MUSTANG' && !has(self, c.key)) return 13;
        if (c.key === 'BARREL' && !has(self, c.key)) return 11;
        if (c.key === 'BEER' && !finalPair) return 13;
        if (c.key === 'MISSED') return self.hp === 1 ? 9 : 6;
    }
    if (self.char.key === 'SUZY') {
        if (c.key === 'DUEL' && self.hp > 1) return 8;
        if (c.key === 'BEER' && self.hp === self.maxHp) return 3;
        if (c.key === 'BANG' && (unlimited || !shots)) return 9;
        if (c.key === 'MISSED' && self.hp >= 3 && self !== t.marshal) return 4;
    }
    if (type?.action === 'weapon') {
        if (c.key === 'VOLCANIC' && !unlimited && shots >= 2) return 9;
        return type.range > range ? 6 + type.range / 2 : 1;
    }
    if (self === t.marshal && !finalPair) {
        if (c.key === 'MUSTANG' && !has(self, 'MUSTANG')) return 12;
        if (c.key === 'BARREL' && !has(self, 'BARREL')) return 11;
        if (c.key === 'MISSED') return 10;
        if (c.key === 'BEER') return 11;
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
        case 'GATLING': case 'INDIANS': return t.renegade || safeMassAttack(t) ? 7 : 1;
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

// Томас знает только верх сброса. Учитываем защиту в руке и доступные цели.
function takeDiscard(t) {
    const c = t.discard;
    if (!c) return false;
    const held = key => t.hand.some(x => x.key === key);
    if (c.key === 'MISSED') return !held('MISSED') && (t.self.hp <= 2 || t.self === t.marshal);
    if (c.key === 'BEER') return !t.finalPair && (t.self.hp < t.self.maxHp || !held('BEER'));
    if (c.key === 'BANG' && !t.shots && t.targets.some(x => x.priority >= 60 && x.player.dist <= t.range)) return true;
    if (c.key === 'PANIC') return t.targets.some(x => x.priority >= 0 && x.player.dist === 1 && pickFrom(x.player));
    if (c.type === 'blue' && held(c.key)) return false;
    return value(t, c) >= 9;
}

// Айра сравнивает все три пары вместе с картами, уже оставшимися на руке.
function returnFromThree(t, cards) {
    const main = t.targets.find(x => x.priority >= 0)?.player;
    let best = -Infinity, back;
    for (const candidate of cards) {
        const pair = cards.filter(c => c !== candidate);
        const all = [...t.hand, ...pair];
        const keys = new Set(all.map(c => c.key));
        const shots = all.filter(c => c.key === 'BANG').length;
        const burst = t.unlimited || keys.has('VOLCANIC');
        const context = { ...t, shots };
        let score = pair.reduce((sum, c) => sum + value(context, c), 0);
        for (const key of new Set(pair.map(c => c.key))) {
            if (all.filter(c => c.key === key).length < 2) continue;
            if (cardTypes[key].type === 'blue' && !cardTypes[key].target) score -= 7;
            if (key === 'BANG' && !burst && !keys.has('DUEL')) score -= 3;
        }
        if (shots && keys.has('DUEL')) score += 3;
        if (shots > 1 && burst && t.targets.some(x => x.priority >= 0 && x.player.dist === 1)) score += 5;
        if (main) {
            const reach = Math.max(t.range, ...pair.map(c => c.range || 1)) + Number(keys.has('SCOPE') && !has(t.self, 'SCOPE'));
            if (shots && reach >= main.dist && (t.range < main.dist || !t.shots)) score += 6;
            if (keys.has('PANIC') && main.dist === 1 && pickFrom(main)) score += 3;
        }
        if (score > best) { best = score; back = candidate.id; }
    }
    return back;
}

function drawChoice(t, pending) {
    if (pending.kind === 'KIT') return { cardId: returnFromThree(t, pending.cards) };
    if (pending.kind === 'PEDRO' && takeDiscard(t)) return { mode: 'discard' };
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
    // Док не тратит на лечение карту, которая нужна для ответа или спасения.
    const ranked = leastUseful(t, available);
    for (const x of ranked) {
        if (x.card.key === 'BANG' && t.bangUsed && !t.unlimited && !pending) x.score -= 2;
        if (x.card.key === 'BEER' && !t.finalPair) x.score += 4;
        if (x.card.key === 'MISSED' && !pending) x.score += 1;
        if (x.card.action === 'weapon' && x.card.range <= t.range && x.card.key !== 'VOLCANIC') x.score = 0;
    }
    const [first, second] = ranked.sort((a, b) => a.score - b.score);
    const urgent = self.hp === 1 || (self.hp === 2 && (pending || hand.length > self.hp));
    if (!urgent && (pending || second.score > 4 || hand.length <= self.hp)) return null;
    return [first.card.id, second.card.id];
}

// Отрицательные эффекты лучше оставить у соперника. Скрытая карта всегда случайна.
function pickFrom(p) {
    const useful = ['MUSTANG', 'BARREL', 'SCOPE'];
    const gear = weapon(p) || useful.map(key => p.table.find(c => c.key === key)).find(Boolean);
    return gear?.id ?? (p.handCount ? 'hand' : null);
}

function disruptionTarget(t, p) {
    if (t.self.char.key === 'PAUL' && has(p, 'SCOPE') && !weapon(p)) {
        return p.table.find(c => c.key === 'SCOPE').id;
    }
    if (t.team?.threats.has(p.id)) {
        const gear = weapon(p) || p.table.find(c => c.key === 'SCOPE');
        if (gear) return gear.id;
    }
    if (t.outlaw && p === t.marshal) {
        // Открываем дистанцию всей банде, затем убираем защиту и истощаем руку.
        const cover = p.table.find(c => c.key === 'MUSTANG') || p.table.find(c => c.key === 'BARREL');
        if (cover) return cover.id;
        if (p.handCount) return 'hand';
    }
    if (t.renegade && t.finalPair && p.handCount && !has(p, 'BARREL') && !has(p, 'MUSTANG')) return 'hand';
    return pickFrom(p);
}

// Проверяем открытое снаряжение и места за столом. Сброс особенно полезен,
// если после него нападающий больше не достаёт до Маршала.
function disarmScore(t, p, pick) {
    if (!t.deputy || !t.team.threats.has(p.id)) return 0;
    const item = p.table.find(c => c.id === pick);
    if (!item || (item.action !== 'weapon' && item.key !== 'SCOPE')) return 0;
    const { alive } = t.team;
    const gap = Math.abs(alive.indexOf(p) - alive.indexOf(t.marshal));
    const distance = Math.min(gap, alive.length - gap) + Number(has(t.marshal, 'MUSTANG')) +
        Number(t.marshal.char.key === 'PAUL') - Number(p.char.key === 'ROSE') - Number(has(p, 'SCOPE'));
    const range = weapon(p)?.range ?? 1;
    if (distance > range) return 0;
    const blocks = item.key === 'SCOPE' ? distance === range : distance > 1;
    return blocks || item.key === 'VOLCANIC' ? 165 : 0;
}

// Сопоставляем доступные действия, ничего не разыгрывая до выбора.
// Лечение и добор обычно идут первыми. Для адресных карт важнее приоритет цели.
function choosePlay(t) {
    const { self, hand, deputy, marshal, shots, unlimited, targets, range, bangUsed } = t;
    let best = null;
    function offer(score, card, target, pick) {
        // Для Эллы оставляем дуэль последней, если её можно начать с добором.
        if (self.char.key === 'SUZY' && hand.length === 2 && card.key === 'BANG' &&
            hand.some(c => c.key === 'DUEL') && self.hp > 1 && target.handCount <= 1) score += 22;
        if (self.char.key === 'PAUL' && target && pick && pick !== 'hand' &&
            target.table.some(c => c.id === pick && (c.action === 'weapon' || c.key === 'SCOPE'))) score += 18;
        if (score > (best?.score ?? 0)) best = { score, card, target, pick };
    }
    const adjacent = targets.some(x => x.player.dist === 1 && x.priority >= 0);
    const burst = adjacent && (shots > 1 || (bangUsed && shots > 0)) && self.char.key !== 'WILLY';
    // Сохраняем руку для финала, пока нет срочной угрозы или лишних карт.
    const reserve = t.renegade && !t.finalPair && !t.protectMarshal &&
        hand.length <= self.hp && self.char.key !== 'SUZY';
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
                if (!has(self, card.key)) {
                    const cover = (card.key === 'BARREL' && self.char.key === 'LUCKY') ||
                        (card.key === 'MUSTANG' && self.char.key === 'PAUL');
                    offer(cover ? 199 : 180, card);
                }
                break;
            case 'GENERAL_STORE':
                offer(32, card);
                break;
            case 'DYNAMITE':
                if (useCharge(t) && !has(self, 'DYNAMITE')) offer(12, card);
                break;
            case 'INDIANS': case 'GATLING':
                if (t.renegade && t.finalPair) offer(164, card);
                else if (safeMassAttack(t)) offer(t.outlaw && marshal.hp === 1 ? 145 : 39, card);
                break;
            case 'BANG': case 'DUEL': case 'PRISON': case 'PANIC': case 'CAT_BALOU':
                // Освобождаем союзника, если нет шанса быстро закончить партию.
                if (t.gang && (card.key === 'CAT_BALOU' || card.key === 'PANIC')) {
                    for (const ally of t.gang.allies) {
                        if (card.key === 'PANIC' && ally.dist !== 1) continue;
                        const jail = ally.table.find(c => c.key === 'PRISON');
                        if (jail) offer(marshal.hp > 2 ? 190 : 102, card, ally, jail.id);
                    }
                }
                if (t.plan?.prepare && (card.key === 'CAT_BALOU' || (card.key === 'PANIC' && marshal.dist === 1))) {
                    const gear = pickFrom(marshal);
                    if (gear && gear !== 'hand') offer(card.key === 'PANIC' ? 109 : 105, card, marshal, gear);
                }
                for (const { player: p, priority } of targets) {
                    if (priority < 0) continue;
                    if (reserve && priority < 25 && p.hp > 1 && card.key !== 'PANIC' && card.key !== 'PRISON') continue;
                    if (card.key === 'BANG') {
                        if ((bangUsed && !unlimited) || p.dist > range) continue;
                        const cover = has(p, 'BARREL') || p.char.key === 'JOURDONNAIS';
                        const penalty = cover && self.char.key !== 'SLAB' ? 8 : 0;
                        offer(priority + 50 - penalty, card, p);
                    } else if (card.key === 'DUEL') {
                        // Не начинаем заведомо рискованную дуэль без карт для ответа.
                        // Если дуэль останется последней картой, Элла сразу получит замену.
                        if (self.char.key === 'SUZY' && hand.length === 1 && self.hp > 1 && p.handCount <= 1) {
                            offer(priority + 48, card, p);
                            continue;
                        }
                        if (self.char.key === 'PAUL' && p.handCount && !shots && !t.finalPair) continue;
                        if (shots === 0 && p.handCount > 0 && (self.hp === 1 || t.renegade || (self === marshal && p.hp > 1))) continue;
                        if (!t.finalPair && p.handCount > shots + 1 && (self.hp <= 2 || t.renegade)) continue;
                        offer(priority + (shots >= p.handCount ? 46 : 27), card, p);
                    } else if (card.key === 'PRISON') {
                        if (p !== marshal && !has(p, 'PRISON')) offer(priority + 33, card, p);
                    } else {
                        if (card.key === 'PANIC' && p.dist > 1) continue;
                        const barrel = card.key === 'PANIC' && self.char.key === 'LUCKY' && !has(self, 'BARREL') &&
                            p.table.find(c => c.key === 'BARREL');
                        const pick = barrel ? barrel.id : disruptionTarget(t, p);
                        if (!pick) continue;
                        const protection = barrel ? 168 : disarmScore(t, p, pick);
                        const strip = (t.outlaw && p === marshal) || pick !== 'hand' || p.handCount === 1 || (t.renegade && t.finalPair);
                        offer(Math.max(protection, priority + (strip ? 58 : 40)) + (card.key === 'PANIC' ? 3 : 0), card, p, pick);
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
        // Рубен может сохранить защиту и забрать карту, если потерю здоровья можно восполнить.
        if (t.self.char.key === 'GRINGO' && pending.type === 'bang' && !t.finalPair &&
            t.self.hp >= 3 && t.self !== t.marshal && t.hand.some(c => c.key === 'BEER') &&
            t.hand.filter(c => c.key === 'MISSED').length >= pending.needs &&
            t.targets.some(x => x.player.id === pending.from && x.priority >= 0) &&
            t.others.some(p => p.id === pending.from && p.handCount >= 2)) return game.respond(id, null);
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
