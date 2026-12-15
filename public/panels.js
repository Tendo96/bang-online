'use strict';

(() => {
    const dialog = $('tools'), body = $('tools-body');
    let profile = null, guide, panel;
    const phrases = ['Привет, партнёры!', 'Хороший ход!', 'Я прикрою!', 'Давайте договоримся', 'Вот это поворот!', 'Удачи за столом!'];
    const action = (label, fn) => body.appendChild(btn(label, fn));
    const text = message => {
        const p = document.createElement('p');
        p.textContent = message;
        body.append(p);
    };
    function open(id, title) {
        panel = id;
        $('tools-title').textContent = title;
        body.replaceChildren();
        if (!dialog.open) dialog.showModal();
        dialog.scrollTop = 0;
    }
    function speedControl(parent) {
        const label = document.createElement('label');
        label.className = 'motion-setting';
        const select = document.createElement('select');
        const options = { normal: 'Обычные', slow: 'Медленные', fast: 'Быстрые', off: 'Выключены' };
        for (const [key, name] of Object.entries(options)) select.add(new Option(name, key));
        label.append('Анимации', select);
        parent.append(label);
        select.onchange = () => {
            localStorage.setItem('kartechMotion', select.value);
            updateMotion();
        };
        updateMotion();
    }
    speedControl(document.querySelector('.room-settings'));
    function table() {
        open('table', 'За столом');
        action('Справочник', reference);
        action('Как играть', () => learn());
        action(tableAudio.music ? 'Выключить музыку' : 'Включить музыку', () => {
            tableAudio.setMusic(!tableAudio.music);
            table();
        });
        speedControl(body);
        if (S.winner || !S.players.find(p => p.id === myId)?.alive) return;
        text('Реплика за столом · раз в 4 секунды');
        phrases.forEach((phrase, index) => action(phrase, () => {
            send('phrase', { index, gameId: S.gameId });
            dialog.close();
        }));
    }
    socket.on('phrase', ({ id, index }) => {
        if (S && phrases[index]) speak(id, phrases[index]);
    });
    $('listed').onchange = () => send('listRoom', $('listed').checked);
    function rooms() {
        open('rooms', 'Открытые комнаты');
        text('Ищем свободные места…');
        send('listRooms');
    }
    socket.on('rooms', list => {
        if (panel !== 'rooms' || !dialog.open) return;
        body.replaceChildren();
        const search = document.createElement('input');
        search.placeholder = 'Имя хозяина или код';
        search.setAttribute('aria-label', search.placeholder);
        body.append(search);
        const matches = document.createElement('div');
        body.append(matches);
        search.oninput = () => {
            matches.replaceChildren();
            const query = search.value.trim().toLowerCase();
            for (const r of list.filter(r => (r.name + ' ' + r.code).toLowerCase().includes(query))) {
                matches.append(btn(r.name + ' · ' + r.code + ' · ' + r.count + '/' + r.max, () => {
                    dialog.close();
                    send('joinRoom', r.code);
                }));
            }
            if (!matches.childElementCount) matches.textContent = 'Свободных столов пока нет';
        };
        search.oninput();
        action('Обновить список', rooms);
    });
    socket.on('session', data => {
        profile = data.profile || null;
        $('identity-type').textContent = profile ? 'Профиль' : 'Гость';
        if (profile) $('hello').textContent = data.name + ' · победы ' + profile.wins;
    });
    socket.on('profile', data => {
        profile = data;
        $('hello').textContent = data.name + ' · победы ' + data.wins;
        if (dialog.open && panel === 'history') send('profileHistory');
        if (dialog.open && panel === 'profile') account();
    });
    socket.on('profileError', () => {
        socket.auth.key = null;
        localStorage.removeItem('kartechKey');
        toast('Профиль не найден. Проверьте ключ или войдите как гость.');
    });
    async function submitAuth(mode, values, button, error) {
        button.disabled = true;
        error.textContent = '';
        try {
            const response = await fetch('/auth/' + mode, {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Kartech': '1' },
                body: JSON.stringify(values)
            });
            const data = await response.json();
            if (!data.ok) {
                error.textContent = data.error || 'Попробуйте ещё раз.';
                return;
            }
            localStorage.removeItem('kartechKey');
            localStorage.removeItem('bangToken');
            if (mode !== 'logout') sessionStorage.setItem('authNotice', mode);
            location.reload();
        } catch { error.textContent = 'Не удалось связаться с сервером.'; }
        finally { button.disabled = false; }
    }

    function authForm(mode) {
        const titles = { login: 'Вход', register: 'Регистрация', link: 'Привязать профиль', change: 'Смена пароля' };
        open('auth', titles[mode]);
        const form = document.createElement('form');
        form.className = 'auth-form';
        form.method = 'post';
        const field = (name, label, type, autocomplete, max = 128) => {
            const input = document.createElement('input');
            Object.assign(input, { name, type, autocomplete, required: true, maxLength: max, spellcheck: false });
            input.setAttribute('autocapitalize', 'none');
            const wrapper = document.createElement('label');
            wrapper.append(label, input);
            form.append(wrapper);
            return input;
        };
        const hint = message => {
            const small = document.createElement('small');
            small.textContent = message;
            form.append(small);
        };
        const saved = mode === 'link' && localStorage.getItem('kartechKey');
        if (mode === 'link') {
            hint('Статистика сохранится. После привязки старый ключ перестанет действовать.');
            if (!saved) field('key', 'Старый ключ', 'password', 'off', 64);
        }
        if (mode === 'change') field('oldPassword', 'Текущий пароль', 'password', 'current-password');
        else {
            const login = field('login', 'Логин', 'text', 'username', 16);
            if (mode !== 'login') {
                login.value = localStorage.getItem('bangName') || '';
                hint('3–16 символов. Буквы, цифры, дефис или подчёркивание.');
            }
        }
        const password = field('password', mode === 'change' ? 'Новый пароль' : 'Пароль', 'password',
            mode === 'login' ? 'current-password' : 'new-password');
        if (mode !== 'login') {
            hint('От 8 символов. Сохраните пароль, восстановления по почте пока нет.');
            field('confirm', 'Повторите пароль', 'password', 'new-password');
        }
        const error = document.createElement('div');
        error.setAttribute('role','alert');
        const submit = document.createElement('button');
        submit.type = 'submit';
        submit.textContent = { login:'Войти', register:'Создать профиль', link:'Привязать', change:'Сохранить пароль' }[mode];
        form.append(error, submit);
        form.onsubmit = event => {
            event.preventDefault();
            if (submit.disabled) return;
            const values = Object.fromEntries(new FormData(form));
            if (mode !== 'login' && password.value !== values.confirm) {
                error.textContent = 'Пароли не совпадают.';
                return;
            }
            delete values.confirm;
            if (mode === 'link') values.key = (saved || values.key).trim().toLowerCase();
            submitAuth(mode, values, submit, error);
        };
        body.append(form);
        if (mode === 'login') {
            action('Регистрация', () => authForm('register'));
            action('Есть старый ключ', () => authForm('link'));
        } else action('Назад', () => profile ? account() : authForm('login'));
        form.querySelector('input').focus();
    }
    function roleStats() {
        open('stats', 'Статистика ролей');
        text('Загружаем результаты…');
        send('roleStats');
    }
    socket.on('roleStats', rows => {
        if (panel !== 'stats' || !dialog.open) return;
        body.replaceChildren();
        if (!rows) {
            text('Не удалось получить данные.');
            action('Повторить', roleStats);
            return;
        }
        const box = document.createElement('section');
        box.className = 'role-stats';
        box.innerHTML = `<label>Завершённые партии
            <select aria-label="Состав стола">
                <option value="all">Все партии</option>
                <option value="humans">Только люди</option>
                <option value="bots">С ботами со старта</option>
                <option value="assisted">С заменой или автопилотом</option>
            </select></label>
            <div class="stat-sizes" role="group" aria-label="Игроков за столом"></div>
            <div aria-live="polite"></div>
            <small>Каждая роль учитывается один раз за партию. Маршал и Конвойный побеждают вместе, даже если Конвойный выбыл.</small>`;
        body.append(box);
        const sizes = box.querySelector('.stat-sizes');
        const output = box.querySelector('[aria-live]');
        const filter = box.querySelector('select');
        let size = 4;
        function draw() {
            const subset = rows.filter(r => filter.value === 'all' || filter.value === r.mode);
            const count = n => subset.filter(r => r.size === n).reduce((total, r) => total + r.games, 0);
            for (const button of sizes.children) {
                const n = Number(button.value);
                button.setAttribute('aria-pressed', String(n === size));
                button.innerHTML = n + ' <small>' + (n === 4 ? 'игрока' : 'игроков') + '</small>';
                button.title = 'Партий — ' + count(n);
            }
            const games = count(size);
            output.innerHTML = '<p>' + (games ? 'Сыграно партий — ' + games : 'Пока нет завершённых партий') + '</p>';
            const labels = ['Маршал','Конвойный','Головорез','Отступник'];
            labels.forEach((role, i) => {
                const wins = subset.filter(r => r.size === size).reduce((sum, r) => sum + (r.wins[i] || 0), 0);
                const absent = size === 4 && role === 'Конвойный';
                const percent = games ? wins * 100 / games : 0;
                const line = document.createElement('div');
                line.className = 'stat-line';
                const percentage = percent.toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + '%';
                line.innerHTML = '<b>' + role + '</b>' + (absent ? '<span>Нет роли</span>' :
                    '<span>' + (games ? wins + ' из ' + games : '—') + '</span><strong>' +
                    (games ? percentage : '—') + '</strong><i><i style="width:' + percent + '%"></i></i>');
                output.append(line);
            });
        }
        for (const n of [4,5,6,7]) {
            const button = btn('', () => { size = n; draw(); });
            button.value = n;
            sizes.append(button);
        }
        filter.onchange = draw;
        draw();
    });

    function historyPanel() {
        open('history', 'Последние партии');
        action('К профилю', account);
        text('Загружаем результаты…');
        send('profileHistory');
    }
    socket.on('profileHistory', async rows => {
        if (panel !== 'history' || !dialog.open) return;
        open('history', 'Последние партии');
        action('К профилю', account);
        if (!rows) {
            text('Не удалось загрузить результаты.');
            action('Попробовать ещё раз', historyPanel);
            return;
        }
        if (!rows.length) {
            text('Здесь появятся последние 10 партий, сыгранных с этим профилем после обновления.');
            return;
        }
        const list = document.createElement('div');
        list.className = 'history-list';
        body.append(list);
        try { await loadGuide(); } catch { /* The results also work without portraits. */ }
        if (!list.isConnected) return;
        for (const row of rows) {
            const character = guide?.characters.find(c => c.key === row.character_key);
            const date = new Date(row.played_at).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
            const item = document.createElement('article');
            item.innerHTML = portrait(row.character_key) +
                '<div><strong class="' + (row.won ? 'win' : 'loss') + '">' + (row.won ? 'Победа' : 'Поражение') +
                '</strong> <time>' + esc(date) + '</time><br>' + esc([row.player_role, character?.name].filter(Boolean).join(' · ')) +
                '<small>Урон ' + esc(row.damage) + ' · Лечение ' + esc(row.healing) + ' · Сыграно карт ' + esc(row.cards) + '</small></div>';
            list.append(item);
        }
    });
    function account() {
        open('profile', profile ? 'Мой профиль' : 'Профиль игрока');
        if (profile) {
            text(profile.name);
            text('Победы — ' + profile.wins + ' · Поражения — ' + profile.losses);
            action('Последние партии', historyPanel);
            if (profile.login) {
                text('Логин — ' + profile.login);
                action('Сменить пароль', () => authForm('change'));
            } else {
                text('Замените старый ключ логином и паролем, чтобы сохранить доступ с других устройств.');
                action('Привязать профиль', () => authForm('link'));
                action('Показать старый ключ', function () {
                    const field = document.createElement('input');
                    field.readOnly = true;
                    field.value = localStorage.getItem('kartechKey') || '';
                    this.replaceWith(field);
                    field.select();
                });
            }
            const error = document.createElement('p');
            error.setAttribute('role','alert');
            action(profile.login ? 'Выйти на всех устройствах' : 'Выйти из профиля', function () {
                if (!profile.login && !confirm('Для повторного входа понадобится старый ключ. Вы сохранили его?')) return;
                submitAuth('logout', {}, this, error);
            });
            body.append(error);
            return;
        }
        text('Войдите или зарегистрируйтесь, чтобы сохранять результаты новых партий.');
        action('Войти', () => authForm('login'));
        action('Регистрация', () => authForm('register'));
    }
    socket.on('session', () => {
        const mode = sessionStorage.getItem('authNotice');
        if (profile && mode) {
            sessionStorage.removeItem('authNotice');
            toast({ login:'Вы вошли в профиль', register:'Профиль создан', link:'Профиль привязан', change:'Пароль изменён' }[mode]);
        }
    });
    const lessons = [
        ['Соберите стол', 'Для партии нужны 4–7 участников. Создайте комнату, добавьте ботов или сообщите друзьям код. Маршал ходит первым.'],
        ['Узнайте цель', 'Нажмите на свою роль под именем. Маршал и Конвойные защищают город, Головорезы охотятся на Маршала. Отступнику нужно остаться последним.'],
        ['Выберите карту', 'Удерживайте карту для чтения. Нажмите «На мушке», затем выберите подсвеченную цель. Расстояние считают по кратчайшему пути через живых соседей.'],
        ['Защититесь', 'Если атакуют вас, нажмите подсвеченную карту ответа или примите урон. Следите за временем. Если таймер включён, при бездействии управление возьмёт автопилот.'],
        ['Завершите ход', 'Нажмите «Завершить ход». Если карт больше, чем здоровья, выберите лишние для сброса. На «Ярмарке» откройте описание и нажмите «Забрать карту».']
    ];
    function learn(i = 0) {
        const [title, description] = lessons[i];
        open('learn', title);
        text('Основы игры · ' + (i + 1) + ' из ' + lessons.length);
        text(description);
        if (i) action('Назад', () => learn(i - 1));
        if (i < lessons.length - 1) action('Дальше', () => learn(i + 1));
        else action('Понятно', () => dialog.close());
        action('Справочник', reference);
    }
    async function loadGuide() {
        if (guide) return;
        const response = await fetch('/guide.json', { cache: 'no-cache' });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const data = await response.json();
        if (!Array.isArray(data.cards) || !Array.isArray(data.characters)) throw new Error('Invalid guide');
        guide = data;
    }
    async function reference() {
        open('guide', 'Справочник');
        try {
            await loadGuide();
        } catch {
            if (panel === 'guide') {
                text('Справочник не загрузился. Проверьте соединение и повторите попытку.');
                action('Загрузить ещё раз', reference);
            }
            return;
        }
        if (panel !== 'guide') return;
        const cards = guide.cards.map(c => ({ ...c, desc: CARD_INFO[c.key], art: cardArtUrl(c) }));
        const groups = [
            ['Персонажи', guide.characters.map(c => ({ ...c, portrait: c.key }))],
            ['Карты действий', cards.filter(c => !gearInfo[c.key])],
            ['Снаряжение', cards.filter(c => gearInfo[c.key])],
            ['Роли', Object.entries(roleGoals).map(([name, desc]) => ({ name, desc }))]
        ];
        const search = document.createElement('input');
        search.type = 'search';
        search.placeholder = 'Поиск по всем разделам';
        search.setAttribute('aria-label', search.placeholder);
        const categories = document.createElement('div');
        categories.className = 'guide-categories';
        categories.setAttribute('role', 'group');
        categories.setAttribute('aria-label', 'Разделы справочника');
        const list = document.createElement('div');
        list.className = 'guide-list';
        body.replaceChildren(search, categories, list);
        let selected = 0;
        const normalize = value => value.toLowerCase().replaceAll('ё', 'е').trim();
        function filter() {
            const query = normalize(search.value);
            list.replaceChildren();
            groups.forEach(([title, entries], i) => {
                categories.children[i].setAttribute('aria-pressed', String(!query && i === selected));
                if (!query && i !== selected) return;
                const matches = entries.filter(e => normalize([title, e.name, e.desc].join(' ')).includes(query));
                if (!matches.length) return;
                if (query) {
                    const heading = document.createElement('h3');
                    heading.textContent = title;
                    list.append(heading);
                }
                for (const entry of matches) {
                    const row = document.createElement('details');
                    row.innerHTML = '<summary>' + esc(entry.name) + '</summary>' +
                        (entry.art ? '<img loading="lazy" alt="" src="' + esc(entry.art) + '">' : entry.portrait ? portrait(entry.portrait) : '') +
                        '<p>' + esc(entry.desc) + '</p>';
                    list.append(row);
                }
            });
            if (!list.childElementCount) list.textContent = 'Ничего не найдено. Попробуйте другое название.';
        }
        groups.forEach(([title, entries], i) => {
            const button = btn(title, () => {
                selected = i;
                search.value = '';
                filter();
            });
            const count = document.createElement('small');
            count.textContent = entries.length;
            button.append(count);
            categories.append(button);
        });
        search.oninput = filter;
        filter();
    }
    for (const button of document.querySelectorAll('[data-panel]')) {
        button.onclick = () => ({ table, rooms, learn, roleStats, profile: account, signin: () => authForm('login'), register: () => authForm('register') })[button.dataset.panel]();
    }
    // Сначала регистрируем обработчики профиля, затем запрашиваем сессию.
    socket.connect();
})();
