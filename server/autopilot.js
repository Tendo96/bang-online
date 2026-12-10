'use strict';

function autoStep(game) {
    const pending = game.pending;
    if (pending?.type === 'check') return game.autoCheck();
    if (pending?.type === 'store') return game.pickStore(pending.cur, pending.cards[0].id);
    if (pending && pending.type !== 'draw') return game.respond(pending.cur, null);

    const player = game.cur;
    if (pending) {
        const choice = game.drawChoice(player.id, { mode: 'deck', cardId: pending.cards?.[0]?.id });
        if (!choice.ok) return choice;
    }
    if (game.phase === 'play') game.endTurn(player.id);
    while (game.cur === player && game.phase === 'discard') {
        const result = game.discardCard(player.id, player.hand[0].id);
        if (!result.ok) return result;
    }
}

module.exports = { autoStep };
