'use strict';

function autoRespond(game, view) {
    const { pending, me, players } = view;
    const options = me.hand.filter(card => card.key === pending.need);
    if (!options.length) return game.respond(me.id, null);
    // Элла может получить вторую защиту сразу после розыгрыша последней карты.
    const canDraw = me.hand.length === 1 && players.find(p => p.id === me.id).char.key === 'SUZY';
    const enough = options.length >= pending.needs || canDraw;
    return game.respond(me.id, enough ? options[0].id : null);
}

function autoStep(game) {
    const pending = game.pending;
    if (pending?.type === 'check') return game.autoCheck();
    if (pending?.type === 'store') return game.pickStore(pending.cur, pending.cards[0].id);
    if (pending && pending.type !== 'draw') return autoRespond(game, game.viewFor(pending.cur));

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

module.exports = { autoStep, autoRespond };
