'use strict';
const crypto = require('node:crypto');
const express = require('express');
const derive = require('node:util').promisify(crypto.scrypt);
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const random = () => crypto.randomBytes(32).toString('hex');
const lifetime = 30 * 24 * 3600 * 1000;
const cookieName = 'kartech_session';
function sessionToken(headers) {
    return headers?.cookie?.match(/(?:^|;\s*)kartech_session=([0-9a-f]{64})(?:;|$)/)?.[1];
}
function sameSite(headers) {
    if (!headers?.origin) return true;
    try { return new URL(headers.origin).host === headers.host; }
    catch { return false; }
}

async function passwordHash(password, salt) {
    return derive(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
}
async function encode(password) {
    const salt = random();
    return salt + ':' + (await passwordHash(password, salt)).toString('hex');
}
async function matches(password, stored) {
    const [salt, value] = (stored || random() + ':' + '0'.repeat(128)).split(':');
    return crypto.timingSafeEqual(await passwordHash(password, salt), Buffer.from(value, 'hex'));
}

async function initAuth(db, lookup) {
    const pg = db.dialect === 'PostgreSQL';
    const columns = pg ? [] : await db.query('PRAGMA table_info(kartech_profiles)');
    for (const col of ['login','password_hash','session_hash','expires_at']) {
        if (!columns.some(c => c.name === col))
            await db.query('ALTER TABLE kartech_profiles ADD COLUMN ' + (pg ? 'IF NOT EXISTS ' : '') + col + ' TEXT');
    }
    await db.query('CREATE UNIQUE INDEX IF NOT EXISTS kartech_login ON kartech_profiles(login)');
    await db.query('CREATE UNIQUE INDEX IF NOT EXISTS kartech_session ON kartech_profiles(session_hash)');
    async function resolve(token) {
        if (!token) return null;
        return lookup(null, hash(token));
    }

    async function account(action, body, current) {
        const { password, oldPassword, key } = body;
        const token = random();
        const expiry = new Date(Date.now() + lifetime).toISOString();
        const login = typeof body.login === 'string' ? body.login.trim().normalize('NFC').toLowerCase() : '';
        const fail = error => ({ error });
        if (action === 'logout') {
            const [row] = current ? await db.query('UPDATE kartech_profiles SET session_hash=NULL,expires_at=NULL WHERE session_hash=$1 RETURNING id',[hash(current)]) : [];
            return { id: row?.id };
        }
        if (!['register','login','change','link'].includes(action)) return fail('Неизвестное действие');
        if (action !== 'change' && !/^[a-zа-яё0-9_-]{3,16}$/u.test(login))
            return fail('Логин от 3 до 16 символов. Подойдут русские и латинские буквы, цифры, дефис и подчёркивание.');
        if (typeof password !== 'string' || password.length < 8 || password.length > 128 || !password.trim())
            return fail('Пароль должен содержать от 8 до 128 символов.');
        const values = [hash(token), expiry];
        let row;
        if (action === 'login') {
            const [user] = await db.query('SELECT id,password_hash FROM kartech_profiles WHERE login=$1', [login]);
            if (!await matches(password, user?.password_hash) || !user) return fail('Неверный логин или пароль.');
            [row] = await db.query(`UPDATE kartech_profiles SET session_hash=$1,expires_at=$2
                WHERE id=$3 AND password_hash=$4 RETURNING id`, [...values, user.id, user.password_hash]);
        } else if (action === 'change') {
            if (!current || typeof oldPassword !== 'string' || oldPassword.length > 128) return fail('Введите текущий пароль.');
            const [user] = await db.query('SELECT password_hash FROM kartech_profiles WHERE session_hash=$1 AND expires_at>$2',
                [hash(current), new Date().toISOString()]);
            if (!user || !await matches(oldPassword, user.password_hash)) return fail('Неверный текущий пароль.');
            [row] = await db.query(`UPDATE kartech_profiles SET session_hash=$1,expires_at=$2,password_hash=$3
                WHERE session_hash=$4 RETURNING id`, [...values, await encode(password), hash(current)]);
        } else {
            const params = [...values, login, await encode(password)];
            if (action === 'link') {
                if (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key)) return fail('Проверьте старый ключ.');
                [row] = await db.query(`UPDATE kartech_profiles SET session_hash=$1,expires_at=$2,login=$3,password_hash=$4
                    WHERE id=$5 AND login IS NULL RETURNING id`, [...params, hash(key)]);
                if (!row) return fail('Ключ не найден или уже заменён паролем.');
            } else {
                [row] = await db.query(`INSERT INTO kartech_profiles(session_hash,expires_at,login,password_hash,id,name,created_at)
                    VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [...params, random(), body.login.trim().normalize('NFC'), new Date().toISOString()]);
            }
        }
        return row ? { token, id: row.id } : fail('Войдите в профиль ещё раз.');
    }
    return { resolve, account };
}

function authRoutes(app, store, invalidate) {
    const attempts = new Map();
    let active = 0;
    setInterval(() => {
        for (const [key, state] of attempts) if (state.until < Date.now()) attempts.delete(key);
    }, 60000).unref();
    app.post('/auth/:action', express.json({ limit: '3kb' }), async (req, res) => {
        res.set('Cache-Control', 'no-store');
        if (!sameSite(req.headers) || req.get('X-Kartech') !== '1' || !req.is('application/json'))
            return res.sendStatus(403);
        const ip = req.ip;
        let rate = attempts.get(ip);
        if (!rate || rate.until <= Date.now()) {
            rate = { count: 0, until: Date.now() + 60000 };
            attempts.set(ip, rate);
        }
        if (req.params.action !== 'logout' && (++rate.count > 15 || active >= 4))
            return res.status(429).json({ error: 'Слишком много попыток. Повторите через минуту.' });
        active++;
        try {
            const result = await store().auth.account(req.params.action, req.body || {}, sessionToken(req.headers));
            if (result.error) return res.status(400).json({ error: result.error });
            const options = { httpOnly: true, sameSite: 'lax', secure: !!process.env.RENDER || req.secure, path: '/' };
            if (result.token) res.cookie(cookieName, result.token, { ...options, maxAge: lifetime });
            else res.clearCookie(cookieName, options);
            if (result.id) invalidate(result.id);
            res.json({ ok: true });
        } catch (e) {
            if (e.code === '23505' || e.errcode === 2067)
                return res.status(409).json({ error: 'Этот логин уже занят.' });
            console.error('Ошибка авторизации', e.code);
            res.status(503).json({ error: 'Вход временно недоступен. Попробуйте ещё раз.' });
        } finally { active--; }
    });
}
module.exports = { initAuth, authRoutes, sessionToken, sameSite };
