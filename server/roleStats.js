'use strict';

function summarizeRound(game, results, mode) {
    // All players with the same role share a single outcome, even after elimination.
    const wins = new Map(results.map(row => [game.byId(row.id).role, Number(row.won)]));
    return {
        game_id: game.id, played_at: new Date().toISOString(), player_count: game.players.length, mode,
        marshal: wins.get('Маршал'), deputy: wins.get('Конвойный') ?? null,
        outlaw: wins.get('Головорез'), renegade: wins.get('Отступник')
    };
}

const schema = `CREATE TABLE IF NOT EXISTS kartech_rounds (
    game_id TEXT PRIMARY KEY NOT NULL, played_at TEXT NOT NULL,
    player_count INTEGER NOT NULL CHECK (player_count BETWEEN 4 AND 7),
    mode TEXT NOT NULL CHECK (mode IN ('humans','bots','assisted')),
    marshal INTEGER NOT NULL CHECK (marshal IN (0,1)),
    deputy INTEGER CHECK (deputy IN (0,1)),
    outlaw INTEGER NOT NULL CHECK (outlaw IN (0,1)),
    renegade INTEGER NOT NULL CHECK (renegade IN (0,1))
)`;

async function saveRound(db, round) {
    await db.query(`INSERT INTO kartech_rounds
        (game_id,played_at,player_count,mode,marshal,deputy,outlaw,renegade)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (game_id) DO NOTHING`,
        [round.game_id, round.played_at, round.player_count, round.mode,
            round.marshal, round.deputy, round.outlaw, round.renegade]);
}

async function totals(db) {
    const rows = await db.query(`SELECT player_count,mode,COUNT(*) AS games,
        SUM(marshal) AS marshal,SUM(deputy) AS deputy,SUM(outlaw) AS outlaw,SUM(renegade) AS renegade
        FROM kartech_rounds GROUP BY player_count,mode ORDER BY player_count,mode`);
    return rows.map(r => ({
        size: r.player_count, mode: r.mode, games: Number(r.games),
        wins: [Number(r.marshal), r.deputy == null ? null : Number(r.deputy), Number(r.outlaw), Number(r.renegade)]
    }));
}

module.exports = { summarizeRound, schema, saveRound, totals };
