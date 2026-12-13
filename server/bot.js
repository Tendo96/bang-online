'use strict';

function playBot(game, id) {
    const view = game.viewFor(id);
    const hand = view.me.hand;
    const pending = view.pending;
    if (pending) {
        if (pending.type === 'check') return game.autoCheck();
        if (pending.type === 'store') return game.pickStore(id, pending.cards[0].id);
        if (pending.type === 'draw') return game.drawChoice(id, {mode: 'deck', cardId: pending.cards?.[0]?.id});
        return game.respond(id, hand.find(c => c.key === pending.need)?.id || null);
    }
    const self = view.players.find(p => p.id === id);
    const marshal = self.role === 'Конвойный' ? view.players.find(p => p.alive && p.role === 'Маршал') : null;
    if (view.phase === 'discard') {
        const candidates = marshal ? hand.filter(c => c.key !== 'SALOON') : hand;
        const card = candidates.find(c => !['MISSED', 'BANG'].includes(c.key)) || candidates[0] || hand[0];
        return game.discardCard(id, card.id);
    }

    if (marshal && marshal.hp <= 2 && marshal.maxHp - marshal.hp > 1) {
        const saloon = hand.find(c => c.key === 'SALOON');
        if (saloon) return game.play(id, saloon.id);
    }

    const opponents = view.players.filter(p => p.alive && p.id !== id);
    const targets = opponents.filter(p => p.role !== 'Маршал' || self.role === 'Головорез' || opponents.length === 1);
    const isMarshal = self.role === 'Маршал';
    const compareTargets = (a, b) => Number(b.role === 'Маршал') - Number(a.role === 'Маршал') || a.hp - b.hp ||
        (isMarshal ? Number(game.marshalHealers.has(a.id)) - Number(game.marshalHealers.has(b.id)) : 0);
    targets.sort(compareTargets);
    for (const card of hand) {
        if (card.key === 'BEER' && self.hp < self.maxHp && opponents.length > 1) return game.play(id, card.id);
        if (card.action === 'weapon' && (card.range > view.range || !self.table.some(c => c.action === 'weapon'))) return game.play(id, card.id);
        if (['BARREL', 'SCOPE', 'MUSTANG'].includes(card.key) && !self.table.some(c => c.key === card.key)) return game.play(id, card.id);
    }
    if (isMarshal || self.role === 'Конвойный') {
        const threats = targets.filter(target => {
            const record = game.attacksOnMarshal.get(target.id);
            return record && (!isMarshal || record.direct > 0);
        });
        threats.sort((a, b) => {
            const first = game.attacksOnMarshal.get(a.id);
            const second = game.attacksOnMarshal.get(b.id);
            return second.direct - first.direct || second.mass - first.mass || compareTargets(a, b);
        });
        const attacks = hand.filter(card => card.key === 'BANG' || card.key === 'DUEL');
        for (const target of threats) {
            for (const card of attacks) {
                if (card.key === 'BANG' && target.dist > view.range) continue;
                const result = game.play(id, card.id, target.id);
                if (result.ok) return result;
            }
        }
    }

    for (const card of hand) {
        for (const target of targets) {
            let pick;
            switch (card.key) {
                case 'BANG':
                    if (target.dist > view.range) continue;
                    break;
                case 'DUEL': break;
                case 'PANIC':
                case 'CAT_BALOU':
                    if (card.key === 'PANIC' && target.dist > 1) continue;
                    pick = target.table.find(c => c.action === 'weapon')?.id || (target.handCount ? 'hand' : target.table[0]?.id);
                    if (!pick) continue;
                    break;
                default: continue;
            }
            const result = game.play(id, card.id, target.id, pick);
            if (result.ok) return result;
        }
        if (['INDIANS', 'GATLING'].includes(card.key) && targets.length === opponents.length) return game.play(id, card.id);
    }
    return game.endTurn(id);
}

module.exports = { playBot };
