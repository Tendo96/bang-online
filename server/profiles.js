'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const digest = key => crypto.createHash('sha256').update(key).digest('hex');
const defaultDirectory = () => process.env.KARTECH_PROFILE_DIR || path.join(os.homedir(), '.kartech-profiles');

function postgres(url) {
    const { Pool } = require('pg');
    const pool = new Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 5000,
        statement_timeout: 8000, query_timeout: 10000 });
    pool.on('error', e => console.error('Ошибка соединения с PostgreSQL', e.code));
    return {
        dialect: 'PostgreSQL',
        async query(sql, params) { return (await pool.query(sql, params)).rows; },
        close: () => pool.end()
    };
}

async function sqlite(directory) {
    const { DatabaseSync } = require('node:sqlite');
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(path.join(directory, 'profiles.sqlite'));
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;');
    return {
        dialect: 'SQLite',
        async query(sql, params = []) {
            const bindings = Object.fromEntries(params.map((v, i) => ['$' + (i + 1), v]));
            return db.prepare(sql).all(bindings);
        },
        close: () => db.close()
    };
}

// The old totals are a baseline. Each new game adds exactly one row per profile.
const roleStats = require('./roleStats');
const schema = [
    roleStats.schema,
    `CREATE TABLE IF NOT EXISTS kartech_profiles (
        id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL,
        initial_wins INTEGER NOT NULL DEFAULT 0 CHECK (initial_wins >= 0),
        initial_losses INTEGER NOT NULL DEFAULT 0 CHECK (initial_losses >= 0),
        created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS kartech_results (
        profile_id TEXT NOT NULL REFERENCES kartech_profiles(id),
        game_id TEXT NOT NULL, played_at TEXT NOT NULL,
        won INTEGER NOT NULL CHECK (won IN (0, 1)),
        player_role TEXT NOT NULL, character_key TEXT NOT NULL,
        damage INTEGER NOT NULL, healing INTEGER NOT NULL, cards INTEGER NOT NULL,
        PRIMARY KEY (profile_id, game_id)
    )`,
    'CREATE INDEX IF NOT EXISTS kartech_recent ON kartech_results(profile_id, played_at DESC)'
];

async function importLegacy(db, directory) {
    const files = await fs.readdir(directory).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
    });
    let imported = 0;
    for (const file of files.filter(name => /^[a-f0-9]{64}\.json$/.test(name))) {
        const { name, wins, losses } = JSON.parse(await fs.readFile(path.join(directory, file), 'utf8'));
        if (typeof name !== 'string' || !name.trim() || ![wins, losses].every(n => Number.isSafeInteger(n) && n >= 0))
            throw new Error('Invalid legacy profile');
        const rows = await db.query(`INSERT INTO kartech_profiles(id,name,initial_wins,initial_losses,created_at)
            VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING RETURNING id`,
            [file.slice(0, -5), name, wins, losses, new Date().toISOString()]);
        imported += rows.length;
    }
    return imported;
}

// Explicit one-way copy for an operator moving an existing installation to Postgres.
async function copySqlite(db, directory) {
    const { DatabaseSync } = require('node:sqlite');
    const source = new DatabaseSync(path.join(directory, 'profiles.sqlite'), { readOnly: true });
    try {
        source.exec('BEGIN');
        for (const p of source.prepare('SELECT * FROM kartech_profiles').iterate()) {
            await db.query(`INSERT INTO kartech_profiles(id,name,initial_wins,initial_losses,created_at,login,password_hash)
                VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING`,
                [p.id, p.name, p.initial_wins, p.initial_losses, p.created_at, p.login ?? null, p.password_hash ?? null]);
        }
        for (const r of source.prepare('SELECT * FROM kartech_results').iterate()) {
            await db.query(`INSERT INTO kartech_results
                (profile_id,game_id,played_at,won,player_role,character_key,damage,healing,cards)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (profile_id,game_id) DO NOTHING`,
                [r.profile_id,r.game_id,r.played_at,r.won,r.player_role,r.character_key,r.damage,r.healing,r.cards]);
        }
        if (source.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='kartech_rounds'").get()) {
            for (const row of source.prepare('SELECT * FROM kartech_rounds').iterate()) await roleStats.saveRound(db, row);
        }
        source.exec('COMMIT');
    } finally { source.close(); }
}

async function open({ url = process.env.DATABASE_URL, directory = defaultDirectory(), migrate = false } = {}) {
    const db = url ? postgres(url) : await sqlite(directory);
    let imported, auth;
    try {
        for (const sql of schema) await db.query(sql);
        auth = await require('./auth').initAuth(db, lookup);
        if (migrate && url && (await fs.readdir(directory)).includes('profiles.sqlite'))
            await copySqlite(db, directory);
        imported = await importLegacy(db, directory);
    } catch (error) {
        await db.close();
        throw error;
    }

    async function create(name) {
        const key = crypto.randomBytes(32).toString('hex');
        await db.query('INSERT INTO kartech_profiles(id,name,created_at) VALUES ($1,$2,$3)',
            [digest(key), name, new Date().toISOString()]);
        return key;
    }

    async function lookup(id, sessionHash) {
        const where = sessionHash ? 'p.session_hash=$1 AND p.expires_at>$2' : 'p.id=$1';
        const params = sessionHash ? [sessionHash, new Date().toISOString()] : [id];
        const [row] = await db.query(`SELECT p.id,p.name,p.login,
            p.initial_wins + COALESCE(SUM(r.won),0) AS wins,
            p.initial_losses + COUNT(r.game_id) - COALESCE(SUM(r.won),0) AS losses
            FROM kartech_profiles p LEFT JOIN kartech_results r ON r.profile_id = p.id
            WHERE ${where} GROUP BY p.id,p.name,p.login,p.initial_wins,p.initial_losses`, params);
        return row ? { id: row.id, data: { name: row.name, ...(row.login ? { login: row.login } : {}), wins: Number(row.wins), losses: Number(row.losses) } } : null;
    }

    async function login(key) {
        if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) return null;
        const profile = await lookup(digest(key));
        return profile?.data.login ? null : profile;
    }

    async function recordGame(gameId, results) {
        if (!results.length) return;
        const params = [];
        const now = new Date().toISOString();
        // One statement commits all players together. A retried write is harmless.
        const tuples = results.map(r => {
            const values = [r.profileId, gameId, now, Number(r.won), r.role, r.character,
                r.damage, r.healing, r.cards];
            return '(' + values.map(value => '$' + params.push(value)).join(',') + ')';
        });
        await db.query(`INSERT INTO kartech_results
            (profile_id,game_id,played_at,won,player_role,character_key,damage,healing,cards)
            VALUES ${tuples.join(',')} ON CONFLICT (profile_id,game_id) DO NOTHING`, params);
    }

    async function recent(id) {
        return db.query(`SELECT played_at,won,player_role,character_key,damage,healing,cards
            FROM kartech_results WHERE profile_id = $1 ORDER BY played_at DESC, game_id LIMIT 10`, [id]);
    }

    return { saveRound: round => roleStats.saveRound(db, round), roleTotals: () => roleStats.totals(db),
        auth, dialect: db.dialect, imported, create, login, lookup, recordGame, recent, close: db.close };
}

if (require.main === module) {
    if (!process.env.DATABASE_URL || !process.env.KARTECH_PROFILE_DIR) {
        console.error('Укажите DATABASE_URL и KARTECH_PROFILE_DIR для переноса в PostgreSQL.');
        process.exitCode = 1;
    } else {
        open({ migrate: true }).then(async store => {
            await store.close();
            console.log('Перенос профилей в PostgreSQL завершён.');
        }).catch(error => {
            console.error('Ошибка переноса. Проверьте подключение и папку с профилями.', error.code);
            process.exitCode = 1;
        });
    }
}
module.exports = { open };
