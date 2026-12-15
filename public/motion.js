'use strict';

// One timeline for browser playback and the server's next bot decision.
const gameMotion = (() => {
    const speeds = new Map([['off', 0], ['fast', .65], ['normal', 1], ['slow', 1.5]]);
    function deal(players) {
        const flights = [];
        for (let round = 0; players.some(p => p.handCount > round); round++) {
            for (const p of players) if (p.handCount > round)
                flights.push({ from: 'deck', to: p.id, zone: 'hand', opening: true });
        }
        return flights;
    }
    function plan(flights) {
        let start = 0;
        return flights.map(f => {
            const steal = f.zone === 'hand' && !['deck','store','discard'].includes(f.from);
            const duration = f.zone === 'focus' ? 560 : f.opening ? 360 : f.zone === 'shuffle' ? 560 : steal ? 620 :
                f.zone === 'discard' && f.to ? 750 : 480;
            const delay = start;
            start += f.equipment ? 130 : f.zone === 'focus' ? 350 : f.opening ? 45 : f.zone === 'shuffle' ? duration :
                f.card && f.from !== 'store' ? duration : flights.length > 4 ? 85 : 185;
            return { ...f, delay, duration, steal };
        });
    }
    function botDelay(flights, effects, scale) {
        const end = Math.max(0, ...plan(flights).map(f => f.delay + f.duration));
        return Math.max(2000, Math.ceil((end + (effects.length ? 650 : 160)) * scale));
    }
    return { speeds, deal, plan, botDelay };
})();
if (typeof module !== 'undefined') module.exports = gameMotion;
