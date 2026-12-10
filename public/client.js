// Постоянный токен браузера — по нему сервер узнаёт игрока после обновления страницы
const token = localStorage.getItem('bangToken') || (() => {
    const t = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('bangToken', t);
    return t;
})();
const socket = io({ auth: { token } });

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let myId = null;     // публичный id игрока (приходит с сервера)
let S = null;        // последнее состояние игры
let sel = null;      // выбранная карта, которой нужна цель
let pickFor = null;  // {card, target} для «Ловкая рука» и «Скандал»
let inGame = false;
let prevHp = {};     // для анимации урона
let prevHand = null; // для анимации раздачи карт
const flightEnds = new Map();
const seatOutcomes = new Map();
let autopilotTicker;
let editionTimer;
let sidPick = null;  // выбранные карты для способности персонажа

const show = id => ['login', 'menu', 'lobby', 'game'].forEach(s => { $(s).hidden = s !== id; });
function toast(m) {
    const t = $('toast'); t.textContent = m; t.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 3200);
}
function btn(text, fn) { const b = document.createElement('button'); b.textContent = text; b.onclick = fn; return b; }

// ---------- вход, меню, лобби ----------
$('username').value = localStorage.getItem('bangName') || '';
const login = () => {
    const n = $('username').value.trim();
    if (n) { localStorage.setItem('bangName', n); socket.emit('setName', n); }
};
$('join-btn').onclick = login;
$('username').onkeydown = e => { if (e.key === 'Enter') login(); };
$('create-btn').onclick = () => socket.emit('createRoom');
const enter = () => socket.emit('joinRoom', $('code-input').value);
$('enter-btn').onclick = enter;
$('code-input').onkeydown = e => { if (e.key === 'Enter') enter(); };
$('add-bot').onclick = () => socket.emit('changeBots', 1);
$('remove-bot').onclick = () => socket.emit('changeBots', -1);
$('start-btn').onclick = () => socket.emit('requestStartGame');
$('leave-btn').onclick = () => socket.emit('leaveRoom');
let hostedGame = null;
$('finish-btn').onclick = () => {
    if (hostedGame && socket.connected) $('finish-dialog').showModal();
};
$('confirm-finish').onclick = () => {
    if (hostedGame && socket.connected) socket.emit('finishGame', hostedGame);
};
$('again-btn').onclick = () => socket.emit('backToLobby');
$('edition-again').onclick = $('again-btn').onclick;
$('edition-btn').onclick = () => showEdition(S);
$('end-btn').onclick = () => socket.emit('endTurn');
$('sid-btn').onclick = () => { sidPick = sidPick ? null : []; sel = null; pickFor = null; render(); };
$('take-btn').onclick = () => socket.emit('respond', { cardId: null });

const soundButton = $('sound-btn');
const soundOption = $('sound-option');
function syncSoundControls() {
    const enabled = tableAudio.enabled;
    soundButton.textContent = enabled ? 'Звук вкл.' : 'Звук выкл.';
    soundButton.setAttribute('aria-pressed', String(enabled));
    soundOption.checked = enabled;
}
function setSound(enabled) {
    tableAudio.setEnabled(enabled);
    syncSoundControls();
}
soundButton.onclick = () => setSound(!tableAudio.enabled);
soundOption.onchange = () => setSound(soundOption.checked);
$('settings-btn').onclick = () => $('sound-settings').showModal();
syncSoundControls();
document.addEventListener('pointerdown', tableAudio.unlock, { passive: true });
document.addEventListener('keydown', tableAudio.unlock);

socket.on('errorMsg', toast);
socket.on('disconnect', () => {
    hostedGame = null;
    showAutopilotCountdown(null);
    $('finish-dialog').close();
    $('finish-btn').hidden = true;
    toast('Связь потеряна, переподключаемся…');
});
socket.on('noSession', () => { myId = null; inGame = false; S = null; show('login'); });
socket.on('session', d => {
    myId = d.pid;
    $('hello').textContent = d.name;
    if (!$('login').hidden) show('menu');
});
socket.on('left', () => { inGame = false; S = null; show('menu'); });
socket.on('room', d => {
    const nextHostedGame = d.host === myId ? d.gameId : null;
    if (hostedGame !== nextHostedGame) $('finish-dialog').close();
    hostedGame = nextHostedGame;
    if (!d.inGame) {
        document.querySelectorAll('.card-flight').forEach(card => card.remove());
        toggleEventLog(false);
        showAutopilotCountdown(null);
        flightEnds.clear();
        clearTimeout(editionTimer);
        for (const outcome of seatOutcomes.values()) clearTimeout(outcome.timer);
        seatOutcomes.clear();
        $('sound-settings').close();
        $('edition').close();
        $('role-dialog').close();
        $('card-details').close();
        $('modal').hidden = true;
        sidPick = null;
    }
    if (d.inGame) return;   // дальше работает событие state
    inGame = false; S = null; sel = null; pickFor = null; prevHp = {}; prevHand = null;
    show('lobby');
    $('room-code').textContent = d.code;
    $('player-list').innerHTML = d.members
        .map(m => `<li>${esc(m.name)}${m.online ? '' : ' <span class="off">(нет связи)</span>'}</li>`).join('');
    const host = d.host === myId, ready = d.members.filter(m => m.online).length;
    $('bot-controls').hidden = !host;
    $('add-bot').hidden = d.members.length >= d.max;
    $('remove-bot').hidden = !d.members.some(m => m.bot);
    $('start-btn').hidden = !(host && ready >= d.min);
    $('lobby-hint').textContent = ready < d.min
        ? `Для начала партии нужно минимум ${d.min} участника. Сейчас готово: ${ready} из ${d.min}.`
        : host ? 'Можно начинать' : 'Ждём, пока хозяин салуна начнёт игру';
});

socket.on('cardFlights', flights => {
    if (!inGame) return;
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

    const seat = id => document.querySelector(`.seat[data-id="${CSS.escape(id)}"]`);
    const deck = document.querySelector('.deck-back');
    const discard = document.querySelector('.discard-face');
    const boardLimit = $('play-dock').getBoundingClientRect().top - 46;
    const position = (element, scale = 1) => {
        const rect = element.getBoundingClientRect();
        const hand = element === $('hand') || element.closest('#hand');
        const maxY = hand ? innerHeight - 40 : Math.min(innerHeight - 46, boardLimit);
        const x = Math.max(32, Math.min(innerWidth - 32, rect.left + rect.width / 2));
        const y = Math.max(46, Math.min(maxY, rect.top + rect.height / 2));
        return `translate(${x}px, ${y}px) translate(-50%, -50%) scale(${scale})`;
    };

    let nextStart = 0;
    for (const { from, to, card, zone } of flights) {
        const visitsTarget = zone === 'discard' && Boolean(to);
        const duration = visitsTarget ? 750 : 480;
        tableAudio.card(zone, nextStart / 1000, visitsTarget);
        const delay = nextStart;
        nextStart += card ? duration : 100;
        if (reduceMotion) continue;
        if (zone === 'discard') {
            const end = performance.now() + delay + duration;
            if (from) flightEnds.set(from, end);
            if (to) flightEnds.set(to, end);
        }
        const cardMatch = card ? `[data-card-id="${CSS.escape(card.id)}"]` : null;
        const source = from === 'deck' ? deck
            : from === 'discard' ? discard
            : from === 'store' ? (cardMatch && $('store').querySelector(cardMatch)) || deck
            : from === myId ? (cardMatch && $('hand').querySelector(cardMatch)) || seat(from)
            : seat(from);
        const recipient = to ? seat(to) : null;
        const destination = zone === 'discard' ? discard
            : zone === 'hand' && to === myId ? $('hand')
            : recipient || seat(from);
        if (!source || !destination) continue;

        const flight = document.createElement('div');
        flight.className = 'card small card-flight ' + (card?.type || 'card-flight-back');
        flight.setAttribute('aria-hidden', 'true');
        if (card) flight.innerHTML = cardHTML(card);
        document.body.append(flight);

        const origin = position(source, .8);
        const frames = [{ transform: origin, opacity: 0 }, { transform: origin, opacity: 1, offset: .06 }];
        if (visitsTarget && recipient) {
            const transform = position(recipient);
            frames.push({ transform, offset: .46 }, { transform, offset: .64 });
        }
        frames.push({ transform: position(destination, .72), opacity: .35 });
        const animation = flight.animate(frames, {
            duration, delay, fill: 'backwards', easing: 'ease-in-out',
        });
        animation.finished.then(() => flight.remove(), () => flight.remove());
    }
});

function drawSeatOutcome(playerId) {
    const seat = $('roster').querySelector(`[data-id="${CSS.escape(playerId)}"]`);
    if (!seat) return;
    seat.querySelector('.seat-outcome')?.remove();
    const outcome = seatOutcomes.get(playerId);
    if (!outcome?.visible) return;
    const badge = document.createElement('span');
    badge.className = 'seat-outcome ' + outcome.kind;
    badge.textContent = outcome.kind === 'cover' ? 'За укрытием' : `−${outcome.amount} здоровье`;
    seat.append(badge);
}

socket.on('cardEffects', effects => {
    if (!inGame) return;
    for (const effect of effects) {
        const { playerId } = effect;
        clearTimeout(seatOutcomes.get(playerId)?.timer);
        const now = performance.now();
        const delay = Math.max(0, (flightEnds.get(playerId) || 0) - now);
        const outcome = { ...effect, visible: false, until: now + delay + 1200 };
        seatOutcomes.set(playerId, outcome);
        outcome.timer = setTimeout(() => {
            outcome.visible = true;
            drawSeatOutcome(playerId);
            outcome.timer = setTimeout(() => {
                seatOutcomes.delete(playerId);
                drawSeatOutcome(playerId);
            }, 1200);
        }, delay);
    }
});

function showAutopilotCountdown(waiting) {
    clearInterval(autopilotTicker);
    const notice = $('autopilot-countdown');
    notice.hidden = !waiting;
    if (!waiting) return;
    const deadline = performance.now() + waiting.remainingMs;
    const update = () => {
        const seconds = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
        const name = nameOf(waiting.playerId);
        notice.textContent = seconds
            ? `${name} отключился · автопилот через ${seconds} с`
            : `Автопилот делает ход за ${name}`;
        if (!seconds) clearInterval(autopilotTicker);
    };
    autopilotTicker = setInterval(update, 200);
    update();
}

// ---------- игра ----------
socket.on('state', s => {
    const justFinished = s.winner && !S?.winner;
    if (!s.winner && s.turn === myId && S?.turn !== myId) tableAudio.turn();
    inGame = true; S = s;
    if (sel && (!s.me.hand.some(c => c.id === sel.id) || cardAction(sel) !== 'target')) sel = null;
    if (!sel || (pickFor && !validTarget(sel, s.players.find(p => p.id === pickFor.target.id)))) pickFor = null;
    show('game'); render();
    showAutopilotCountdown(s.autopilot);
    if (justFinished) {
        const latestOutcome = Math.max(0, ...[...seatOutcomes.values()].map(outcome => outcome.until));
        const delay = latestOutcome - performance.now();
        if (delay > 0) editionTimer = setTimeout(() => showEdition(S), delay);
        else showEdition(s);
    }
});

function validTarget(card, player) {
    if (!card || !player?.alive || player.id === myId) return false;
    if (card.key === 'BANG') return player.dist <= S.range;
    if (card.key === 'PRISON') return player.role !== 'Маршал' && !player.table.some(c => c.key === 'PRISON');
    if (card.key === 'PANIC' && player.dist > 1) return false;
    if (card.key === 'PANIC' || card.key === 'CAT_BALOU') return player.handCount > 0 || player.table.length > 0;
    return true;
}

function cardAction(card) {
    const me = S.players.find(player => player.id === myId);
    if (S.winner || !me?.alive) return null;
    if (sidPick) return 'ability';

    const pending = S.pending;
    if (pending) return pending.cur === myId && pending.need === card.key ? 'respond' : null;
    if (S.turn !== myId) return null;
    if (S.phase === 'discard') return 'discard';
    if (S.phase !== 'play' || card.key === 'MISSED') return null;
    if (card.key === 'BEER' && (me.hp >= me.maxHp || S.players.filter(p => p.alive).length <= 2)) return null;
    if (card.key === 'BANG' && S.bangUsed && me.char.key !== 'WILLY' && !me.table.some(c => c.key === 'VOLCANIC')) return null;
    if (card.type === 'blue' && !card.target && card.action !== 'weapon' && me.table.some(c => c.key === card.key)) return null;
    if (card.target) return S.players.some(player => validTarget(card, player)) ? 'target' : null;
    return 'play';
}

function onSeat(id) {
    const p = S.players.find(x => x.id === id);
    if (!sel || cardAction(sel) !== 'target' || !validTarget(sel, p)) return;
    if (sel.key === 'PANIC' || sel.key === 'CAT_BALOU') { pickFor = { card: sel, target: p }; return render(); }
    socket.emit('playCard', { cardId: sel.id, targetId: id });
    sel = null;
}

function doPick(pick) {
    socket.emit('playCard', { cardId: pickFor.card.id, targetId: pickFor.target.id, pick });
    pickFor = null; sel = null;
}

function onCard(c) {
    const action = cardAction(c);
    if (!action) return;
    if (action === 'ability') {
        sidPick = sidPick.includes(c.id) ? sidPick.filter(x => x !== c.id) : [...sidPick, c.id];
        if (sidPick.length === 2) { socket.emit('ability', { ids: sidPick }); sidPick = null; }
        return render();
    }
    if (action === 'respond') return socket.emit('respond', { cardId: c.id });
    if (action === 'discard') return socket.emit('discardCard', { cardId: c.id });
    if (action === 'target') {
        sel = sel?.id === c.id ? null : c;
        pickFor = null;
        render();
        if (sel) $('targets').querySelector('button')?.focus();
        else $('hand').querySelectorAll('.card')[S.me.hand.indexOf(c)]?.focus();
        return;
    }
    socket.emit('playCard', { cardId: c.id });
}

const nameOf = id => (S.players.find(p => p.id === id) || {}).name || '?';

function promptText() {
    const s = S, pd = s.pending;
    if (s.winner) return `🏆 Победа: ${s.winner}`;
    const myCharacter = s.players.find(p => p.id === myId).char.name;
    if (sidPick) return `${myCharacter}: выберите две карты для сброса`;
    if (pd) {
        const mine = pd.cur === myId;
        if (pd.type === 'check') {
            if (!mine) return `${nameOf(pd.cur)} выбирает карту проверки`;
            const hint = {
                barrel: 'Бочка: черва даёт укрытие',
                prison: 'Под арестом: черва освобождает',
                dynamite: 'Пороховой заряд: пики от 2 до 9 вызывают взрыв',
            };
            return `Выберите одну из двух карт. ${hint[pd.kind]}`;
        }
        if (pd.type === 'draw') return mine
            ? `${myCharacter}: ${pd.kind === 'KIT' ? 'верните одну из трёх карт на верх колоды' : 'откуда взять первую карту?'}`
            : `${nameOf(pd.cur)} берёт карты`;
        if (pd.type === 'store') return mine ? 'Выберите карту с ярмарки' : `На ярмарке выбирает ${nameOf(pd.cur)}`;
        if (!mine) return `Ждём ответа: ${nameOf(pd.cur)}`;
        if (pd.type === 'bang') return `${nameOf(pd.from)} стреляет в вас! Сыграйте «За укрытие» или примите урон`;
        if (pd.type === 'gatling') return 'Шквал огня! Сыграйте «За укрытие» или примите урон';
        if (pd.type === 'indians') return 'Налёт! Сбросьте «На мушке» или примите урон';
        return 'Один на один! Сбросьте «На мушке» или примите урон';
    }
    if (s.turn !== myId) return `Ходит ${nameOf(s.turn)}`;
    if (s.phase === 'discard') return 'Сбросьте лишние карты: в руке не больше, чем здоровья';
    if (pickFor) return `Что взять у ${pickFor.target.name}?`;
    if (sel?.key === 'BANG') return `Выберите цель для «На мушке» · дальность ${s.range}`;
    if (sel?.key === 'PANIC') return 'Выберите цель для «Ловкой руки» · дальность 1';
    if (sel) return `Выберите цель для «${sel.name}»`;
    return 'Ваш ход — играйте карты';
}

const CARD_INFO = {
    BANG: 'Выстрел по игроку в пределах дальности. Один раз за ход.',
    MISSED: 'Отменяет выстрел «На мушке» или «Шквал огня».',
    BEER: 'Восстанавливает 1 ❤️. Не действует, когда осталось двое.',
    CAT_BALOU: 'Выбранный игрок сбрасывает карту из руки или со стола.',
    PANIC: 'Заберите карту у игрока на расстоянии 1 (из руки или со стола).',
    DUEL: 'По очереди сбрасывайте «На мушке». Кто не смог — теряет ❤️.',
    STAGECOACH: 'Возьмите 2 карты из колоды.',
    INDIANS: 'Все остальные сбрасывают «На мушке» или теряют ❤️.',
    GENERAL_STORE: 'Откройте по карте на каждого игрока, каждый берёт одну.',
    WELLS_FARGO: 'Возьмите 3 карты из колоды.',
    GATLING: 'Выстрел по всем остальным. Нужна карта «За укрытие».',
    SALOON: 'Все игроки восстанавливают 1 ❤️.',
    MUSTANG: 'Другие видят вас на расстоянии +1.',
    SCOPE: 'Вы видите всех на расстоянии −1.',
    BARREL: 'При выстреле вскройте карту: ♥ — выстрел мимо.',
    PRISON: 'На любого, кроме маршала: в начале хода вскрывается карта, не ♥ — ход пропущен.',
    DYNAMITE: 'В начале хода вскройте карту: ♠ 2–9 — взрыв (−3 ❤️), иначе заряд идёт дальше.',
    VOLCANIC: 'Оружие, дальность 1. Любое число «На мушке» за ход.',
    SCHOFIELD: 'Оружие, дальность 2.',
    REMINGTON: 'Оружие, дальность 3.',
    CARBINE: 'Оружие, дальность 4.',
    WINCHESTER: 'Оружие, дальность 5.'
};
const CHAR_ICON = {
    BART: '🤠', BLACKJACK: '🎰', CALAMITY: '👩‍🌾', GRINGO: '🌵', JOURDONNAIS: '🛡️', PAUL: '🏇', ROSE: '🔭', SLAB: '🔪',
    SUZY: '👩‍🦰', SAM: '🦅', WILLY: '👦', KIT: '🧭', LUCKY: '🍀', PEDRO: '🧔', JESSE: '🤝', SID: '🩹'
};
const ROLE_CLS = { 'Маршал': 'sheriff', 'Головорез': 'outlaw', 'Отступник': 'renegade', 'Конвойный': 'deputy' };

const CARD_ACTION_LABEL = {
    ability: 'Выбрать для способности', respond: 'Ответить', discard: 'Сбросить',
    target: 'Выбрать цель', play: 'Сыграть',
};

function cardArtUrl(card) {
    return 'cards/' + (card.printedKey || card.key).toLowerCase() + '.jpg';
}

function openCardDetails(card) {
    $('card-details-art').src = cardArtUrl(card);
    $('card-details-name').textContent = `${card.name} · ${card.rank}${card.suit}`;
    $('card-details-rule').textContent = CARD_INFO[card.key] || '';
    $('card-details').showModal();
}

const cardHTML = c => `<div class="sr ${c.suit === '♥' || c.suit === '♦' ? 'red' : ''}">${esc(c.rank)}<br>${c.suit}</div>
    <div class="art"><img src="${esc(cardArtUrl(c))}" alt="" draggable="false"></div><div class="nm">${esc(c.name)}</div>
    <div class="rule">${esc(CARD_INFO[c.key] || '')}</div>`;

// Карточка персонажа
const PORTRAITS = {
    BART: 'bart', BLACKJACK: 'blackjack', CALAMITY: 'calamity', GRINGO: 'gringo',
    JOURDONNAIS: 'jourdonnais', PAUL: 'paul', ROSE: 'rose', SLAB: 'slab',
    SUZY: 'suzy', SAM: 'sam', WILLY: 'willy', KIT: 'kit',
    LUCKY: 'lucky', PEDRO: 'pedro', JESSE: 'jesse', SID: 'sid',
};
function portrait(key) {
    const file = PORTRAITS[key];
    return file ? `<img class="portrait" src="portraits/${file}.jpg" alt="">` : "";
}

const roleGoals = {
    'Маршал': 'Останьтесь в живых и устраните всех Головорезов и Отступника. Конвойные играют на вашей стороне.',
    'Конвойный': 'Защищайте Маршала. Вы победите вместе с ним, если он выживет, а все Головорезы и Отступник будут устранены. Ваша команда может победить даже после вашего выбытия.',
    'Головорез': 'Добейтесь гибели Маршала. Ваша банда победит, даже если вы уже выбыли. Исключение: если после гибели Маршала останется только Отступник, победит он.',
    'Отступник': 'Останьтесь единственным выжившим. Сначала устраните остальных соперников, а Маршала оставьте напоследок.',
};

function roleButton(role, extraClass = '') {
    return `<button type="button" class="role role-help ${ROLE_CLS[role]} ${extraClass}" data-role="${esc(role)}" aria-haspopup="dialog" aria-label="Цель роли: ${esc(role)}">${esc(role)}</button>`;
}

function showRole(event) {
    const button = event.target.closest('.role-help');
    if (!button) return false;
    const role = button.dataset.role;
    $('role-title').textContent = role;
    $('role-goal').textContent = roleGoals[role];
    $('role-dialog').showModal();
    return true;
}

$('char-info').onclick = showRole;

function toggleEventLog(open) {
    $('log-wrap').classList.toggle('is-open', open);
    $('open-log').setAttribute('aria-expanded', String(open));
}
$('open-log').onclick = () => {
    toggleEventLog(true);
    $('close-log').focus();
};
$('close-log').onclick = () => {
    toggleEventLog(false);
    $('open-log').focus();
};
$('log-wrap').addEventListener('keydown', event => {
    if (event.key === 'Escape' && $('log-wrap').classList.contains('is-open')) $('close-log').click();
});

function stat(kind, label, value) {
    return `<span class="game-stat" role="img" aria-label="${label} ${value}" title="${label} ${value}">
        <span class="stat-icon stat-${kind}" aria-hidden="true"></span><span aria-hidden="true">${value}</span>
    </span>`;
}

function health(p) {
    return stat('health', 'Здоровье', `${p.hp}/${p.maxHp}`);
}

const charCard = (p, big) => `<div class="ccard ${big ? 'big' : ''}">
    <div class="cc-hp">${health(p)}</div>
    <div class="cc-art">${portrait(p.char.key) || CHAR_ICON[p.char.key] || '🤠'}</div>
    <div class="cc-name">${esc(p.char.name)}</div>
    <div class="cc-desc">${esc(p.char.desc)}</div>
    ${p.role ? roleButton(p.role, "cc-role") : ''}
</div>`;

const editions = {
    'Отступник': { title: 'Отступник остался последним', roles: ['Отступник'] },
    'Головорезы': { title: 'Головорезы одержали верх', roles: ['Головорез'] },
    'Маршал и Конвойные': { title: 'Маршал удержал город', roles: ['Маршал', 'Конвойный'] },
};

function showEdition(game) {
    clearTimeout(editionTimer);
    const edition = editions[game?.winner];
    const dialog = $('edition');
    if (!edition || dialog.open) return;
    $('edition-title').textContent = edition.title;
    $('edition-winners').innerHTML = game.players
        .filter(player => edition.roles.includes(player.role))
        .map(player => `<figure>
            ${portrait(player.char.key)}
            <figcaption><strong>${esc(player.name)}</strong><span>${esc(player.role)}</span></figcaption>
        </figure>`)
        .join('');
    dialog.showModal();
}

function openChar(p) {
    const m = $('modal');
    m.innerHTML = charCard(p, true) + p.table.map(c => `<div class="card small ${c.type}">${cardHTML(c)}</div>`).join('');
    m.hidden = false;
}
$('modal').onclick = event => { if (!showRole(event)) $('modal').hidden = true; };
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('role-dialog').open) $('modal').hidden = true; });

// Рассадка по часовой стрелке, начиная с игрока внизу.
const TABLE_SEATS = {
    2: ['south', 'north'],
    3: ['south', 'west', 'east'],
    4: ['south', 'west', 'north', 'east'],
    5: ['south', 'west', 'northwest', 'northeast', 'east'],
    6: ['south', 'west', 'northwest', 'north', 'northeast', 'east'],
    7: ['south', 'southwest', 'west', 'northwest', 'northeast', 'east', 'southeast'],
};

function renderLog(lines, players) {
    const names = [...new Set(players.map(player => player.name))]
        .sort((a, b) => b.length - a.length);
    const turnPrefix = '— Ход игрока ';
    $('log').innerHTML = lines.slice().reverse().map(line => {
        const turn = line.startsWith(turnPrefix);
        const prefix = turn ? turnPrefix : line.startsWith('💀 ') ? '💀 ' : '';
        const body = line.slice(prefix.length);
        const name = names.find(player => body.startsWith(player + ' ') || body.startsWith(player + ':'));
        const rest = name ? body.slice(name.length) : body;
        const highlighted = rest.split(/(«[^»]+»)/).map((part, index) =>
            index % 2 === 1 ? `<span class="log-card">${esc(part)}</span>` : esc(part)
        ).join('');
        const player = name ? `<strong class="log-player">${esc(name)}</strong>` : '';
        return `<div class="log-entry${turn ? ' log-turn' : ''}">${esc(prefix)}${player}${highlighted}</div>`;
    }).join('');
}

function renderSeatMap(order, s) {
    const list = $('seat-map-list');
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.seatId : null;
    list.innerHTML = order.map((player, index) => {
        const name = index === 0 ? 'Вы' : player.name;
        const turn = player.alive && !s.winner && s.turn === player.id;
        const label = `Место ${index + 1}. ${name}${player.alive ? '' : '. Выбыл'}${turn ? '. Ходит сейчас' : ''}`;
        return `<li><button type="button" class="seat-chip${player.alive ? '' : ' is-out'}${turn ? ' is-turn' : ''}"
            data-seat-id="${esc(player.id)}" aria-label="${esc(label)}" title="${esc(label)}">
            <b>${index + 1}</b><span>${esc(name)}</span>
        </button></li>`;
    }).join('');
    if (focused) list.querySelector(`[data-seat-id="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

$('seat-map-list').onclick = event => {
    const chip = event.target.closest('.seat-chip');
    if (!chip) return;
    const seat = $('roster').querySelector(`[data-id="${CSS.escape(chip.dataset.seatId)}"]`);
    seat?.scrollIntoView({
        block: 'center',
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
};

function render() {
    const s = S, myTurn = s.turn === myId && !s.pending && s.phase === 'play';

    const selfIndex = s.players.findIndex(p => p.id === myId);
    const order = [...s.players.slice(selfIndex), ...s.players.slice(0, selfIndex)];
    const positions = TABLE_SEATS[order.length];
    const neighbors = order[0].alive ? order.slice(1).filter(player => player.alive) : [];
    renderSeatMap(order, s);
    const seats = order.map((p, index) => {
        const target = !pickFor && validTarget(sel, p);
        const left = p === neighbors[0], right = p === neighbors.at(-1);
        const side = left && right ? 'Слева и справа' : left ? 'Слева' : right ? 'Справа' : '';
        const hit = prevHp[p.id] !== undefined && p.hp < prevHp[p.id];
        return `<div class="seat ${p.alive ? '' : 'dead'} ${p.id === s.turn && p.alive && !s.winner ? 'turn' : ''} ${p.id === myId ? 'me' : ''} ${target ? 'target' : ''} ${hit ? 'hit' : ''}" style="--position: ${positions[index]}" data-id="${esc(p.id)}" ${target ? 'tabindex="0"' : ''}>
            <div class="seat-profile">
            <div class="nm"><span class="seat-number" aria-hidden="true">${index + 1}</span>${esc(p.name)}${p.id === myId ? ' (вы)' : ''}</div>
            ${p.role ? roleButton(p.role) : '<div class="role">Скрыто</div>'}
            <button type="button" class="chr" title="${esc(p.char.desc)}">${portrait(p.char.key)}<span>${esc(p.char.name)}</span></button>
            <div class="hp">${health(p)}</div>
            <div class="meta">${stat('hand', 'Карт в руке', p.handCount)}${p.dist ? stat('range', 'Дальность', p.dist) : ''}</div>
            ${side ? `<span class="seat-side">${side}</span>` : ''}
            </div>
            ${p.alive ? '' : '<span class="out-stamp">Выбыл</span>'}
            ${target ? '<span class="target-tag">' + (sel.target === 'range' || sel.target === 'dist1' ? 'В радиусе' : 'Можно выбрать') + '</span>' : ''}
            <div class="tbl">${p.table.map(c => `<button type="button" class="equipment" data-card="${esc(c.id)}" title="${esc(c.name)}" aria-label="${esc(c.name)}"><img src="${esc(cardArtUrl(c))}" alt=""></button>`).join('')}</div>
        </div>`;
    }).join('');
    $('deck-count').textContent = s.deckCount;
    $('discard-top').textContent = s.discardTop?.name || 'Сброс пуст';
    const discardArt = $('discard-art');
    discardArt.hidden = !s.discardTop?.key;
    if (!discardArt.hidden) discardArt.src = cardArtUrl(s.discardTop);
    const discardValue = $('discard-value');
    const { rank, suit } = s.discardTop || {};
    discardValue.hidden = !rank || !suit;
    discardValue.textContent = rank && suit ? rank + suit : '';
    discardValue.classList.toggle('red', suit === '♥' || suit === '♦');
    $('roster').innerHTML = seats;
    seatOutcomes.forEach((_, playerId) => drawSeatOutcome(playerId));
    s.players.forEach(p => { prevHp[p.id] = p.hp; });
    document.querySelectorAll('.seat').forEach(el => {
        el.onclick = event => {
            if (showRole(event)) return;
            const item = event.target.closest('.equipment');
            const player = s.players.find(p => p.id === el.dataset.id);
            if (item && !validTarget(sel, player)) {
                openCardDetails(player.table.find(card => card.id === item.dataset.card));
                return;
            }
            onSeat(el.dataset.id);
        };
        el.onkeydown = e => { if (e.target === el && e.key === 'Enter') onSeat(el.dataset.id); };
    });

    $('prompt').textContent = promptText();
    const mc = s.players.find(p => p.id === myId);
    $('char-info').innerHTML = mc ? charCard(mc) : '';
    document.querySelectorAll('.seat .chr').forEach(el => {
        el.onclick = e => {
            const p = S.players.find(x => x.id === el.closest('.seat').dataset.id);
            if (!pickFor && validTarget(sel, p)) return;   // выбираем цель — клик идёт на игрока
            e.stopPropagation(); openChar(p);
        };
    });
    $('end-btn').hidden = !myTurn;
    $('take-btn').hidden = !(s.pending && s.pending.cur === myId && s.pending.type !== 'store' && s.pending.type !== 'draw' && s.pending.type !== 'check');
    $('again-btn').hidden = !s.winner;
    $('edition-btn').hidden = !s.winner;
    $('finish-btn').hidden = !hostedGame || !!s.winner;
    if (s.winner) $('finish-dialog').close();

    const store = $('store');
    store.hidden = !(s.pending && s.pending.cards);
    store.innerHTML = '';
    if (!store.hidden) s.pending.cards.forEach(c => {
        const b = document.createElement('button');
        b.className = 'card small ' + c.type;
        b.dataset.cardId = c.id;
        b.innerHTML = cardHTML(c);
        const event = { store: 'pickStore', draw: 'drawChoice', check: 'chooseCheck' }[s.pending.type];
        b.setAttribute('aria-label', `${c.name}, ${c.rank}${c.suit}`);
        b.disabled = s.pending.cur !== myId;
        b.onclick = () => socket.emit(event, { cardId: c.id });
        store.appendChild(b);
    });

    const targets = $('targets');
    targets.replaceChildren();
    const eligible = sel && !pickFor ? s.players.filter(player => validTarget(sel, player)) : [];
    targets.hidden = eligible.length === 0;
    for (const player of eligible) {
        const label = sel.key === 'BANG' ? `${player.name} · расстояние ${player.dist}` : player.name;
        targets.append(btn(label, () => onSeat(player.id)));
    }
    if (eligible.length) {
        const cancel = btn('Отменить выбор', () => onCard(sel));
        cancel.className = 'ghost';
        targets.append(cancel);
    }

    const pick = $('pick');
    pick.hidden = !pickFor;
    pick.innerHTML = '';
    if (pickFor) {
        const t = S.players.find(p => p.id === pickFor.target.id);
        if (t.handCount) pick.appendChild(btn(`🃏 Случайная из руки (${t.handCount})`, () => doPick('hand')));
        t.table.forEach(c => pick.appendChild(btn(`${c.icon} ${c.name}`, () => doPick(c.id))));
        pick.appendChild(btn('Отмена', () => { pickFor = null; sel = null; render(); }));
    }

    const d = s.pending;
    if (d && d.type === 'draw' && d.cur === myId && d.kind !== 'KIT') {
        pick.hidden = false; pick.innerHTML = '';
        pick.appendChild(btn('📚 Из колоды', () => socket.emit('drawChoice', { mode: 'deck' })));
        if (d.kind === 'PEDRO' && s.discardTop) pick.appendChild(btn(`🗑️ Из сброса: ${s.discardTop.icon} ${s.discardTop.name}`, () => socket.emit('drawChoice', { mode: 'discard' })));
        if (d.kind === 'JESSE') s.players.filter(p => p.alive && p.id !== myId && p.handCount)
            .forEach(p => pick.appendChild(btn(`🃏 У ${p.name}`, () => socket.emit('drawChoice', { targetId: p.id }))));
    }

    const canSid = !!mc && mc.char.key === 'SID' && mc.alive && mc.hp < mc.maxHp && s.me.hand.length >= 2 && !s.winner &&
        (myTurn || (d && d.cur === myId && d.type !== 'store' && d.type !== 'draw' && d.type !== 'check'));
    if (!canSid) sidPick = null;
    $('sid-btn').hidden = !canSid;
    $('sid-btn').textContent = sidPick ? 'Отмена' : 'Лечение за 2 карты';

    const hand = $('hand');
    hand.replaceChildren();
    for (const c of s.me.hand) {
        const action = cardAction(c);
        const selected = sel?.id === c.id || !!sidPick?.includes(c.id);
        const item = document.createElement('div');
        item.className = 'hand-card';
        item.dataset.cardId = c.id;
        const play = document.createElement('button');
        play.className = `card ${c.type}`;
        play.classList.toggle('sel', selected);
        play.classList.toggle('new', !!prevHand && !prevHand.has(c.id));
        play.disabled = !action;
        const label = CARD_ACTION_LABEL[action];
        const effectiveName = c.key === 'MISSED' ? 'За укрытие' : c.key === 'BANG' ? 'На мушке' : c.name;
        const alternate = effectiveName === c.name ? '' : ` как «${effectiveName}»`;
        const instruction = label ? `${label.toLowerCase()}${alternate}` : 'сейчас недоступна';
        play.setAttribute('aria-label', `${c.name}, ${c.rank}${c.suit} — ${instruction}`);
        if (action === 'target' || action === 'ability') play.setAttribute('aria-pressed', selected);
        play.innerHTML = cardHTML(c);
        if (action === 'respond' || action === 'target' || action === 'discard' || action === 'ability') {
            const rule = play.querySelector('.rule');
            rule.classList.add('alternate');
            rule.textContent = `${label}${alternate}`;
        }
        play.onclick = () => onCard(c);

        const info = btn('ⓘ', () => {
            info.focus({ preventScroll: true });
            openCardDetails(c);
        });
        info.className = 'card-info';
        info.setAttribute('aria-label', `Описание карты «${c.name}»`);
        item.append(play, info);
        hand.append(item);
    }

    prevHand = new Set(s.me.hand.map(c => c.id));
    renderLog(s.log, s.players);
}
