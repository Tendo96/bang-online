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
    function table() {
        open('table', 'За столом');
        action('Справочник', reference);
        action('Как играть', () => learn());
        action(tableAudio.music ? 'Выключить музыку' : 'Включить музыку', () => {
            tableAudio.setMusic(!tableAudio.music);
            table();
        });
        if (S.winner || !S.players.find(p => p.id === myId)?.alive) return;
        text('Реплика за столом · раз в 4 секунды');
        phrases.forEach((phrase, index) => action(phrase, () => {
            send('phrase', { index, gameId: S.gameId });
            dialog.close();
        }));
    }
    socket.on('phrase', ({ id, index }) => {
        if (S && phrases[index]) toast(nameOf(id) + ' — ' + phrases[index]);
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
    function account() {
        open('profile', profile ? 'Мой профиль' : 'Профиль игрока');
        if (profile) {
            text(profile.name);
            text('Победы — ' + profile.wins + ' · Поражения — ' + profile.losses);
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
            text('Профиль сохраняет победы и поражения. Игра сама выдаст вам личный ключ.');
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
    async function reference() {
        open('guide', 'Справочник');
        try {
            if (!guide) {
                const response = await fetch('/guide.json', { cache: 'no-cache' });
                if (!response.ok) throw new Error('HTTP ' + response.status);
                const data = await response.json();
                if (!Array.isArray(data.cards) || !Array.isArray(data.characters)) throw new Error('Invalid guide');
                guide = data;
            }
        } catch {
            if (panel === 'guide') {
                text('Справочник не загрузился. Проверьте соединение и повторите попытку.');
                action('Загрузить ещё раз', reference);
            }
            return;
        }
        if (panel !== 'guide') return;
        const search = document.createElement('input');
        search.placeholder = 'Карта, роль или персонаж';
        search.setAttribute('aria-label', search.placeholder);
        body.append(search);
        const entries = [
            ...Object.entries(roleGoals).map(([name, desc]) => ({ name, desc })),
            ...guide.cards.map(c => ({ name: c.name, desc: CARD_INFO[c.key], art: cardArtUrl(c) })),
            ...guide.characters.map(c => ({ name: c.name, desc: c.desc, portrait: c.key }))
        ];
        for (const entry of entries) {
            const row = document.createElement('details');
            row.innerHTML = '<summary>' + esc(entry.name) + '</summary>' +
                (entry.art ? '<img loading="lazy" alt="" src="' + esc(entry.art) + '">' : entry.portrait ? portrait(entry.portrait) : '') +
                '<p>' + esc(entry.desc) + '</p>';
            body.append(row);
        }
        search.oninput = () => {
            for (const row of body.querySelectorAll('details')) {
                row.hidden = !row.textContent.toLowerCase().includes(search.value.trim().toLowerCase());
            }
        };
    }
    for (const button of document.querySelectorAll('[data-panel]')) {
        button.onclick = () => ({ table, rooms, learn, profile: account })[button.dataset.panel]();
    }
    // Сначала регистрируем обработчики профиля, затем запрашиваем сессию.
    socket.connect();
})();
