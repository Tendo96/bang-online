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
