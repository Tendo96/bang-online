'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

// Ключ хранится у игрока. На сервере именем файла служит только его хеш.
const directory = () => process.env.KARTECH_PROFILE_DIR || path.join(os.homedir(), '.kartech-profiles');
const file = id => path.join(directory(), id + '.json');
function digest(key) {
    return crypto.createHash('sha256').update(key).digest('hex');
}
function create(name) {
    const key = crypto.randomBytes(32).toString('hex');
    const id = digest(key);
    fs.mkdirSync(directory(), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file(id), JSON.stringify({ name, wins: 0, losses: 0 }), { flag: 'wx', mode: 0o600 });
    return key;
}
function login(key) {
    if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) return null;
    const id = digest(key);
    try { return { id, data: JSON.parse(fs.readFileSync(file(id), 'utf8')) }; }
    catch { return null; }
}
function record(profile, won) {
    const data = { ...profile.data };
    data[won ? 'wins' : 'losses']++;
    const target = file(profile.id);
    fs.writeFileSync(target + '.tmp', JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(target + '.tmp', target);
    profile.data = data;
}
module.exports = { create, login, record };
