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
    function useKey(key) {
        if (key) localStorage.setItem('kartechKey', key);
        else {
            localStorage.removeItem('kartechKey');
            localStorage.removeItem('bangToken');
        }
        location.reload();
    }
    socket.on('profileCreated', key => {
        sessionStorage.setItem('newProfile', '1');
        useKey(key);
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
            text('В этом браузере вход автоматический. Сохраните личный ключ перед выходом или сменой устройства. Он даёт доступ к профилю, храните его в секрете.');
            action('Показать личный ключ', function () {
                const field = document.createElement('input');
                field.readOnly = true;
                field.value = localStorage.getItem('kartechKey');
                field.onclick = () => field.select();
                this.replaceWith(field);
                field.select();
                action('Скопировать ключ', async function () {
                    try {
                        await navigator.clipboard.writeText(field.value);
                        this.textContent = 'Ключ скопирован';
                    } catch {
                        field.select();
                        this.textContent = 'Скопируйте выделенный ключ';
                    }
                });
            });
            action('Выйти из профиля', () => useKey(null));
            return;
        }
        if (!$('menu').hidden) {
            text('Профиль сохраняет победы, поражения и историю партий. Игра сама выдаст вам личный ключ.');
            action('Создать профиль', () => send('createProfile'));
            action('У меня есть ключ', keyLogin);
            return;
        }
        keyLogin();
    }
    function keyLogin() {
        open('profile', 'Вход в профиль');
        text('На устройстве, где вы создали профиль, откройте «Профиль» → «Показать личный ключ». Скопируйте его сюда.');
        text('Код комнаты из четырёх цифр нужен только для игры с друзьями.');
        const field = document.createElement('input');
        field.placeholder = 'Личный ключ';
        field.type = 'password';
        field.autocomplete = 'off';
        field.maxLength = 64;
        field.setAttribute('aria-label', field.placeholder);
        body.append(field);
        action('Войти по ключу', () => {
            const key = field.value.trim().toLowerCase();
            if (/^[a-f0-9]{64}$/.test(key)) useKey(key);
            else field.setCustomValidity('Введите 64 символа ключа');
            field.reportValidity();
        });
        field.oninput = () => field.setCustomValidity('');
        if ($('menu').hidden) {
            text('Впервые здесь? Играйте гостем, затем выберите «Профиль» → «Создать профиль».');
            action('Вернуться к гостевой игре', () => dialog.close());
        } else action('Назад', account);
    }
    socket.on('session', () => {
        if (profile && sessionStorage.getItem('newProfile')) {
            sessionStorage.removeItem('newProfile');
            account();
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
        button.onclick = () => ({ table, rooms, learn, profile: account })[button.dataset.panel]();
    }
    // Сначала регистрируем обработчики профиля, затем запрашиваем сессию.
    socket.connect();
})();
