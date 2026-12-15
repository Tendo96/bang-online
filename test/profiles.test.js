'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { open } = require('../server/profiles');

const targets = [['SQLite', null]];
if (process.env.KARTECH_TEST_DATABASE_URL) targets.push(['PostgreSQL', process.env.KARTECH_TEST_DATABASE_URL]);

for (const [dialect, url] of targets) {
    test(dialect + ' imports keys, records games atomically and persists across restart', async t => {
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kartech-profiles-'));
        const options = { url, directory };
        let db;
        t.after(async () => {
            await db?.close();
            await fs.rm(directory, { recursive: true, force: true });
        });

        const oldKey = crypto.randomBytes(32).toString('hex');
        const id = crypto.createHash('sha256').update(oldKey).digest('hex');
        const legacyFile = path.join(directory, id + '.json');
        const baseline = { name: "О'Брайен", wins: 3, losses: 2 };
        await fs.writeFile(legacyFile, JSON.stringify(baseline));
        db = await open(options);
        assert.equal(db.dialect, dialect);
        assert.equal(db.imported, 1);
        assert.deepEqual((await db.login(oldKey)).data, baseline);
        assert.equal(await db.login('not a key'), null);
        assert.equal(await db.login('0'.repeat(64)), null);
        const key = await db.create('Тест');
        const other = await db.login(key);
        assert.notEqual(key, other.id);
        const a = { profileId: id, won: true, role: 'Маршал', character: 'BART', damage: 2, healing: 1, cards: 9 };
        const b = { ...a, profileId: other.id, won: false, role: 'Отступник' };
        await assert.rejects(db.recordGame('invalid', [a, { ...b, profileId: 'absent' }]));
        assert.equal((await db.recent(id)).length, 0);
        const gameId = crypto.randomUUID();
        await Promise.all([db.recordGame(gameId, [a,b]), db.recordGame(gameId, [a,b])]);
        await db.close();
        db = await open(options);
        assert.equal(db.imported, 0);
        assert.deepEqual((await db.login(oldKey)).data, { ...baseline, wins: 4 });
        assert.deepEqual((await db.login(key)).data, { name: 'Тест', wins: 0, losses: 1 });
        assert.deepEqual(JSON.parse(await fs.readFile(legacyFile, 'utf8')), baseline);
        const rows = await db.recent(id);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].player_role, 'Маршал');
        assert.equal(rows[0].damage, 2);
        assert.equal(rows[0].healing, 1);
        assert.equal(rows[0].cards, 9);
        await Promise.all(Array.from({ length: 11 }, () => db.recordGame(crypto.randomUUID(), [b])));
        assert.equal((await db.recent(other.id)).length, 10);
        assert.equal((await db.login(key)).data.losses, 12);
    });
}


if (process.env.KARTECH_TEST_DATABASE_URL) test('moving SQLite to PostgreSQL twice preserves each game once', async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kartech-copy-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const local = await open({ directory, url: null });
    const key = await local.create('Перенос');
    const { id } = await local.login(key);
    await local.recordGame(crypto.randomUUID(), [{ profileId: id, role: 'Маршал', character: 'BART',
        won: true, damage: 2, healing: 0, cards: 8 }]);
    await local.close();
    for (let i = 0; i < 2; i++) {
        const remote = await open({ directory, url: process.env.KARTECH_TEST_DATABASE_URL, migrate: true });
        try {
            assert.equal((await remote.login(key)).data.wins, 1);
            assert.equal((await remote.recent(id)).length, 1);
        } finally { await remote.close(); }
    }
});

for (const [dialect, url] of targets) {
    test(dialect + ' password accounts persist, reject duplicates and revoke old sessions', async t => {
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kartech-auth-'));
        const options = { url, directory };
        let db = await open(options);
        t.after(async () => {
            await db.close();
            await fs.rm(directory, { recursive: true, force: true });
        });
        const login = 'Игрок_' + crypto.randomBytes(4).toString('hex');
        const password = 'example password';
        assert.ok((await db.auth.account('register',{ login, password: 'short' })).error);
        const first = await db.auth.account('register', { login, password });
        assert.ok(first.token);
        await assert.rejects(db.auth.account('register',{ login: login.toUpperCase(), password }),
            e => e.code === '23505' || e.errcode === 2067);
        await db.close();
        db = await open(options);
        assert.equal((await db.auth.resolve(first.token)).data.name, login);
        assert.ok((await db.auth.account('login',{login,password:'bad password'})).error);
        const second = await db.auth.account('login',{login: login.toLowerCase(),password});
        assert.equal(await db.auth.resolve(first.token),null);
        assert.equal((await db.auth.resolve(second.token)).id,first.id);
        const change = await db.auth.account('change',{password:'replacement', oldPassword:password},second.token);
        assert.ok(change.token);
        assert.equal(await db.auth.resolve(second.token),null);
        assert.ok((await db.auth.account('login',{login,password})).error);
        await db.auth.account('logout',{},change.token);
        assert.equal(await db.auth.resolve(change.token),null);
    });

    test(dialect + ' legacy conversion keeps results and invalidates the old key', async t => {
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kartech-link-'));
        const db = await open({ url, directory });
        t.after(async () => {
            await db.close();
            await fs.rm(directory, {recursive:true,force:true});
        });
        const key = await db.create('Старое имя');
        const {id} = await db.login(key);
        await db.recordGame(crypto.randomUUID(), [{ profileId:id, role:'Маршал',character:'BART',
            won:true, damage:1, healing:0, cards:3 }]);
        const values = {key,login:crypto.randomBytes(6).toString('hex'),password:'example password'};
        const linked = await db.auth.account('link',values);
        assert.equal(linked.id,id);
        assert.equal(await db.login(key),null);
        assert.ok((await db.auth.account('link',values)).error);
        assert.equal((await db.auth.resolve(linked.token)).data.wins,1);
        assert.equal((await db.recent(id)).length,1);
    });
}

for (const [dialect, url] of targets) {
    test(dialect + ' role totals count teams once, split by size and bot activity, ignore repeat saves', async t => {
        const { summarizeRound } = require('../server/roleStats');
        const { Game } = require('../server/game');
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kartech-roles-'));
        const db = await open({ url, directory });
        t.after(async () => {
            await db.close();
            await fs.rm(directory, { recursive:true, force:true });
        });
        const before = await db.roleTotals();
        for (const size of [4,5,6,7]) {
            for (const [mode, winner] of [['humans','Головорезы'],['bots','Маршал и Конвойные'],['assisted','Отступник']]) {
                const g = new Game(Array.from({length:size}, (_,i) => ({id:String(i), name:'Guest '+i})));
                g.id = crypto.randomUUID();
                g.winner = winner;
                for (const p of g.players) if (p.role === 'Конвойный') p.alive = false;
                const round = summarizeRound(g, g.results(), mode);
                await Promise.all([db.saveRound(round), db.saveRound(round)]);
            }
        }
        const totals = await db.roleTotals();
        for (const size of [4,5,6,7]) {
            for (const mode of ['humans','bots','assisted']) {
                const same = r => r.size === size && r.mode === mode;
                const prev = before.find(same);
                const row = totals.find(same);
                assert.equal(row.games - (prev?.games || 0), 1);
                const win = Number(mode === 'bots');
                assert.deepEqual(row.wins.map((n,i) => n === null ? null : n - (prev?.wins[i] || 0)),
                    [win, size === 4 ? null : win, Number(mode === 'humans'), Number(mode === 'assisted')]);
            }
        }
    });
}
