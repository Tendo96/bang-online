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
    if (view.phase === 'discard') {
        const card = hand.find(c => !['MISSED', 'BANG'].includes(c.key)) || hand[0];
        return game.discardCard(id, card.id);
    }

    const self = view.players.find(p => p.id === id);
    const opponents = view.players.filter(p => p.alive && p.id !== id);
    const targets = opponents.filter(p => p.role !== 'Маршал' || self.role === 'Головорез' || opponents.length === 1);
    targets.sort((a, b) => Number(b.role === 'Маршал') - Number(a.role === 'Маршал') || a.hp - b.hp);
    for (const card of hand) {
        if (card.key === 'BEER' && self.hp < self.maxHp && opponents.length > 1) return game.play(id, card.id);
        if (card.action === 'weapon' && (card.range > view.range || !self.table.some(c => c.action === 'weapon'))) return game.play(id, card.id);
        if (['BARREL', 'SCOPE', 'MUSTANG'].includes(card.key) && !self.table.some(c => c.key === card.key)) return game.play(id, card.id);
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
