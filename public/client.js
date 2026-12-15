// Постоянный токен браузера — по нему сервер узнаёт игрока после обновления страницы
const token = localStorage.getItem('bangToken') || (() => {
    const t = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('bangToken', t);
    return t;
})();
const socket = io({ autoConnect: false, auth: { token, key: localStorage.getItem('kartechKey') } });

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let myId = null;     // публичный id игрока (приходит с сервера)
let S = null;        // последнее состояние игры
let sel = null;      // выбранная карта, которой нужна цель
let pickFor = null;  // {card, target} для «Ловкая рука» и «Скандал»
let inGame = false;
let room = null;
let readyForInput = false;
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

function choiceCard(label, onClick, card, player) {
    const button = btn('', onClick);
    button.className = 'card small ' + (card?.type || 'back-choice');
    button.setAttribute('aria-label', label);
    if (card) {
        button.innerHTML = cardHTML(card);
        if (card.id) button.dataset.cardId = card.id;
    } else {
        const image = player ? portrait(player.char.key) : '<span class="deck-back"></span>';
        button.innerHTML = `<div class="art">${image}</div><div class="nm">${esc(label)}</div>`;
    }
    return button;
}

const speech = new Map();
function speak(id, message) {
    const seat = $('roster').querySelector(`[data-id="${CSS.escape(id)}"]`);
    if (!seat || seat.classList.contains('dead')) return;
    const previous = speech.get(id);
    clearTimeout(previous?.timer);
    previous?.bubble.remove();
    const bubble = document.createElement('span');
    bubble.className = 'speech';
    bubble.setAttribute('role', 'status');
    bubble.textContent = message;
    seat.append(bubble);
    const timer = setTimeout(() => {
        bubble.remove();
        speech.delete(id);
    }, 3600);
    speech.set(id, { bubble, timer });
}

$('cancel-pick').onclick = () => { pickFor = null; sel = null; render(); };
function renderTableChoice(s, pending, me) {
    const panel = $('table-choice'), store = $('store'), pick = $('pick');
    const market = pending?.type === 'store';
    const privateChoice = pending?.cur === myId && ['draw', 'check'].includes(pending.type);
    const target = pickFor && !s.paused && s.players.find(p => p.id === pickFor.target.id);
    const visible = !s.winner && !!(market || privateChoice || target);
    const firstReveal = panel.hidden;
    panel.hidden = !visible;
    $('roster').inert = visible;
    document.querySelector('.board-piles').inert = visible;
    store.replaceChildren();
    pick.replaceChildren();
    store.hidden = pick.hidden = true;
    syncStorePreview();
    if (!visible) return;

    $('cancel-pick').hidden = !target;
    let title, hint;
    if (target) {
        const stealing = pickFor.card.key === 'PANIC';
        title = pickFor.card.name;
        hint = (stealing ? 'Забрать карту' : 'Сбросить карту') + ' · ' + target.name;
        if (target.handCount) pick.append(choiceCard('Из руки наугад', () => doPick('hand')));
        for (const card of target.table) pick.append(choiceCard(card.name, () => doPick(card.id), card));
    } else if (market || pending.cards) {
        title = market ? 'Ярмарка' : me.char.name;
        hint = market ? (pending.cur === myId ? 'Ваш выбор · откройте карту, чтобы забрать её' :
            'Сейчас выбирает ' + nameOf(pending.cur)) :
            pending.type === 'check' ? 'Выберите карту для проверки' : 'Верните одну карту на верх колоды';
        for (const card of pending.cards) {
            const choose = market ? () => openCardDetails(card, true)
                : () => {
                    // Карты проверки и добора видит только выбирающий игрок.
                    const check = pending.type === 'check';
                    animateCards(pending.cards.map(c => ({
                        card: c, from: 'store', to: myId,
                        zone: check ? 'check' : c.id === card.id ? 'deck' : 'hand'
                    })));
                    move(check ? 'chooseCheck' : 'drawChoice', { cardId: card.id });
                };
            const button = choiceCard(`${card.name}, ${card.rank}${card.suit}`, choose, card);
            if (market) button.setAttribute('aria-haspopup', 'dialog');
            store.append(button);
        }
    } else {
        title = me.char.name;
        hint = 'Откуда взять первую карту?';
        pick.append(choiceCard('Из колоды', () => move('drawChoice', { mode: 'deck' })));
        if (pending.kind === 'PEDRO' && s.discardTop) {
            pick.append(choiceCard('Из сброса · ' + s.discardTop.name, () => move('drawChoice', { mode: 'discard' }), s.discardTop));
        }
        if (pending.kind === 'JESSE') {
            for (const p of s.players.filter(p => p.alive && p.id !== myId && p.handCount)) {
                pick.append(choiceCard('У ' + p.name, () => move('drawChoice', { targetId: p.id }), null, p));
            }
        }
    }
    $('choice-title').textContent = title;
    $('choice-hint').textContent = hint;
    const row = store.childElementCount ? store : pick;
    row.hidden = false;
    const count = row.childElementCount;
    row.style.setProperty('--count', count);
    row.style.setProperty('--compact-cols', count <= 4 ? count : Math.ceil(count / 2));
    if (firstReveal && motionScale) {
        [...row.children].forEach((button, i) => playMotion(button, [
            { opacity: 0, transform: 'translateY(12px) perspective(480px) rotateY(76deg)' },
            { opacity: 1, transform: 'none' }
        ], { duration: 230, delay: i * 55, fill: 'backwards', easing: 'ease-out' }));
    }
}

// ---------- вход, меню, лобби ----------
function send(event, data) {
    if (socket.connected && readyForInput) socket.emit(event, data);
}
function move(event, data = {}) {
    if (S && !S.paused && !S.winner) send(event, { ...data, gameId: S.gameId, revision: S.revision });
}
$('username').value = localStorage.getItem('bangName') || '';
const login = () => {
    const n = $('username').value.trim();
    if (n) { localStorage.setItem('bangName', n); send('setName', n); }
};
$('join-btn').onclick = login;
$('username').onkeydown = e => { if (e.key === 'Enter') login(); };
$('create-btn').onclick = () => send('createRoom');
const enter = () => send('joinRoom', $('code-input').value);
$('enter-btn').onclick = enter;
$('code-input').onkeydown = e => { if (e.key === 'Enter') enter(); };
$('add-bot').onclick = () => send('changeBots', 1);
$('remove-bot').onclick = () => send('changeBots', -1);
$('idle-timer').onchange = () => send('setIdleTimer', $('idle-timer').checked);
$('start-btn').onclick = () => send('requestStartGame');
$('copy-code').onclick = async () => {
    try {
        await navigator.clipboard.writeText($('room-code').textContent);
        toast('Код скопирован');
    } catch {
        const range = document.createRange();
        range.selectNodeContents($('room-code'));
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        toast('Код выделен. Выберите «Копировать»');
    }
};
$('leave-btn').onclick = () => send('leaveRoom');
let hostedGame = null;
$('pause-btn').onclick = () => {
    if (hostedGame && S) send('setGamePaused', { gameId: hostedGame, paused: !S.paused });
};
$('finish-btn').onclick = () => {
    if (hostedGame && socket.connected) $('finish-dialog').showModal();
};
$('confirm-finish').onclick = () => {
    if (hostedGame) send('finishGame', hostedGame);
};
function updateExitNote() {
    const others = room.members.some(m => !m.bot && m.id !== myId);
    $('exit-note').textContent = !others ? 'Вы последний игрок. Комната закроется.'
        : S.winner ? 'Вы вернётесь в меню. Остальные смогут посмотреть итоги.'
        : !S.players.find(p => p.id === myId).alive ? 'Вы уже выбыли. Остальные продолжат партию.'
        : 'Ваше место займёт бот. Карты, здоровье и роль сохранятся. Вернуться в эту партию уже не получится.';
}
$('exit-btn').onclick = () => {
    if (!S || !room || !readyForInput) return;
    updateExitNote();
    $('exit-dialog').showModal();
};
$('confirm-exit').onclick = () => send('leaveGame', S?.gameId);
$('resume-btn').onclick = () => send('resumeControl', S?.gameId);
$('again-btn').onclick = () => send('backToLobby', S?.gameId);
$('edition-again').onclick = $('again-btn').onclick;
$('edition-btn').onclick = () => showEdition(S);
$('end-btn').onclick = () => move('endTurn');
$('sid-btn').onclick = () => { sidPick = sidPick ? null : []; sel = null; pickFor = null; render(); };
$('take-btn').onclick = () => move('respond', { cardId: null });

const soundButton = $('sound-btn');
function syncSoundControls() {
    const enabled = tableAudio.enabled;
    soundButton.textContent = enabled ? 'Звук вкл.' : 'Звук выкл.';
    soundButton.setAttribute('aria-pressed', String(enabled));
}
function setSound(enabled) {
    tableAudio.setEnabled(enabled);
    syncSoundControls();
}
soundButton.onclick = () => setSound(!tableAudio.enabled);
syncSoundControls();
document.addEventListener('pointerdown', tableAudio.unlock, { passive: true });
document.addEventListener('keydown', tableAudio.unlock);

socket.on('errorMsg', toast);
function resetTable() {
    document.querySelectorAll('.card-flight, .table-fx').forEach(card => card.remove());
    toggleEventLog(false);
    $('tools').close();
    tableAudio.atTable(false);
    showAutopilotCountdown(null);
    for (const { timer, bubble } of speech.values()) {
        clearTimeout(timer);
        bubble.remove();
    }
    speech.clear();
    flightEnds.clear();
    clearTimeout(editionTimer);
    for (const outcome of seatOutcomes.values()) clearTimeout(outcome.timer);
    seatOutcomes.clear();
    for (const id of ['edition', 'role-dialog', 'card-details', 'finish-dialog', 'exit-dialog']) $(id).close();
    $('modal').hidden = true;
    sidPick = null; inGame = false; S = null; sel = null; pickFor = null; prevHand = null;
    room = null; hostedGame = null;
}
function synced() {
    readyForInput = true;
    $('connection-dialog').close();
}
function blockInput(message, retry) {
    readyForInput = false;
    resetTable();
    $('connection-message').textContent = message;
    $('reconnect-btn').textContent = retry;
    if (!$('connection-dialog').open) $('connection-dialog').showModal();
}
$('connection-dialog').oncancel = event => event.preventDefault();
$('reconnect-btn').onclick = () => socket.connect();
socket.on('disconnect', () => blockInput('Связь потеряна. Восстанавливаем соединение…', 'Повторить'));
socket.on('connect_error', error => blockInput(error.message === 'PROFILE_UNAVAILABLE'
    ? 'База профилей временно недоступна. Ваш ключ сохранён.'
    : 'Не удалось подключиться. Повторяем попытку…', 'Повторить'));
socket.on('sessionReplaced', () => {
    socket.disconnect();
    blockInput('Игра открыта в другой вкладке. Там сейчас управление.', 'Играть здесь');
});
socket.on('noSession', () => {
    resetTable();
    myId = null;
    show('login');
    synced();
});
socket.on('session', d => {
    myId = d.pid;
    $('hello').textContent = d.name;
    if (!d.room) { resetTable(); show('menu'); synced(); }
});
socket.on('left', () => { resetTable(); show('menu'); synced(); });
function legacyNotice(container) {
    if (location.port !== '8080' || !['localhost', '127.0.0.1'].includes(location.hostname)) return;
    const link = document.createElement('a');
    const url = new URL('/', location.origin);
    url.port = '8081';
    link.href = url.href;
    link.textContent = 'Открыть обновлённый салун на порту 8081';
    link.target = '_blank';
    link.rel = 'noopener';
    link.style.color = 'inherit';
    container.append(document.createElement('br'), link);
}

socket.on('room', d => {
    if (room?.gameId !== d.gameId) resetTable();
    room = d;
    const nextHostedGame = d.host === myId ? d.gameId : null;
    if (hostedGame !== nextHostedGame) $('finish-dialog').close();
    hostedGame = nextHostedGame;
    if (d.inGame) return;   // дальше работает событие state
    show('lobby');
    synced();
    $('room-code').textContent = d.code;
    $('seat-count').textContent = d.members.length + ' / ' + d.max;
    $('player-list').innerHTML = d.members
        .map(m => `<li><span>${esc(m.name)}${m.id === myId ? ' (вы)' : ''}</span><small>${!m.online ? 'Нет связи' : m.id === d.host ? 'Хозяин' : m.bot ? 'Бот' : 'Игрок'}</small></li>`).join('');
    const host = d.host === myId, ready = d.members.filter(m => m.online).length;
    $('listed').closest('label').hidden = d.listed === undefined;
    $('listed').checked = d.listed;
    $('listed').disabled = !host;
    $('idle-timer').checked = d.idleTimer;
    $('idle-timer').disabled = !host;
    $('bot-controls').hidden = !host;
    $('add-bot').hidden = d.members.length >= d.max;
    $('remove-bot').hidden = !d.members.some(m => m.bot);
    $('start-btn').hidden = !(host && ready >= d.min);
    $('lobby-hint').textContent = ready < d.min
        ? `Для начала партии нужно минимум ${d.min} участника. Сейчас готово: ${ready} из ${d.min}.`
        : host ? 'Можно начинать' : 'Ждём, пока хозяин салуна начнёт игру';
    if (d.listed === undefined) {
        $('lobby-hint').append(document.createElement('br'), 'Старая версия сервера. Статистика и реванш недоступны.');
        legacyNotice($('lobby-hint'));
    }
});

socket.on('cardFlights', animateCards);
function animateCards(flights) {
    if (!inGame) return;


    const seat = id => document.querySelector(`.seat[data-id="${CSS.escape(id)}"]`);
    const deck = document.querySelector('.deck-back');
    const discard = document.querySelector('.discard-face');
    const boardLimit = $('players').getBoundingClientRect().bottom - 46;
    const position = (element, scale = 1) => {
        const rect = element.getBoundingClientRect();
        const hand = element === $('hand') || element.closest('#hand');
        const maxY = hand ? innerHeight - 40 : Math.min(innerHeight - 46, boardLimit);
        const x = Math.max(32, Math.min(innerWidth - 32, rect.left + rect.width / 2));
        const y = Math.max(46, Math.min(maxY, rect.top + rect.height / 2));
        return `translate(${x}px, ${y}px) translate(-50%, -50%) scale(${scale})`;
    };

    for (const { from, to, card, zone, delay, duration, opening, steal, equipment } of gameMotion.plan(flights)) {
        const visitsTarget = zone === 'discard' && Boolean(to);
        const nextStart = delay * motionScale;
        if (zone === 'focus') {
            flare(seat(to), 'aim', delay);
            if (motionScale) flightEnds.set(to, performance.now() + (delay + 300) * motionScale);
            continue;
        }
        if (!opening || (motionScale && delay % 180 === 0)) tableAudio.card(zone, nextStart / 1000, visitsTarget, motionScale);
        if (card && zone === 'discard' && !S.pending && ((to && ['BANG', 'MISSED'].includes(card.key)) || card.key === 'GATLING')) tableAudio.effect('shot', nextStart / 1000 + .32 * motionScale);
        if (!motionScale) continue;
        if (zone === 'shuffle') {
            if (deck && discard) for (let i = 0; i < 4; i++) {
                const back = document.createElement('div');
                back.className = 'card small card-flight card-flight-back';
                back.setAttribute('aria-hidden', 'true');
                document.body.append(back);
                const shuffle = playMotion(back, [
                    { transform: position(discard, .7), opacity: 0 },
                    { transform: position(discard) + ' translateY(-20px) rotate(18deg)', opacity: 1 },
                    { transform: position(deck) + ' rotate(-12deg)', opacity: 1 },
                    { transform: position(deck, .8), opacity: 0 }
                ], { duration: 410, delay: delay + i * 50, fill: 'backwards' });
                shuffle.finished.then(() => back.remove(), () => back.remove());
            }
            continue;
        }
        if (visitsTarget && !S.pending && ['BANG', 'MISSED'].includes(card?.key)) flare(seat(to), 'aim', delay);
        if (zone === 'discard' && !equipment) {
            const end = performance.now() + (delay + duration) * motionScale;
            if (from) flightEnds.set(from, end);
            if (to) flightEnds.set(to, end);
            if (card?.key === 'SALOON') {
                for (const player of S.players) flightEnds.set(player.id, end);
            }
        }
        const cardMatch = card ? `[data-card-id="${CSS.escape(card.id)}"]` : null;
        const item = card && seat(from)?.querySelector('.equipment[data-card="' + CSS.escape(card.id) + '"]');
        const source = item || (from === 'deck' ? deck
            : from === 'discard' ? discard
            : from === 'store' ? (cardMatch && $('store').querySelector(cardMatch)) || deck
            : from === myId ? (cardMatch && $('hand').querySelector(cardMatch)) || seat(from)
            : seat(from));
        const recipient = to ? seat(to) : null;
        const destination = zone === 'deck' ? deck : zone === 'discard' || zone === 'check' ? discard
            : zone === 'hand' && to === myId ? $('hand')
            : recipient || seat(from);
        if (!source || !destination) continue;

        const flight = document.createElement('div');
        flight.className = 'card small card-flight ' + (card?.type || 'card-flight-back');
        flight.setAttribute('aria-hidden', 'true');
        if (card) flight.innerHTML = cardHTML(card);
        document.body.append(flight);

        const origin = position(source, item ? Math.min(.78, item.offsetWidth / 64) : .8);
        const frames = [{ transform: origin, opacity: 0 }, { transform: origin, opacity: 1, offset: .06 }];
        if (item) {
            frames.push({ transform: position(source, .92) + ' translateY(-12px) rotate(5deg)', offset: .26 });
        }
        if (visitsTarget && recipient) {
            const transform = position(recipient);
            frames.push({ transform, offset: .46 }, { transform, offset: .64 });
        }
        if (steal) {
            const a = source.getBoundingClientRect(), b = destination.getBoundingClientRect();
            const x = (a.left + a.right + b.left + b.right) / 4;
            const y = Math.max(50, (a.top + a.bottom + b.top + b.bottom) / 4 - 40);
            frames.push({ transform: `translate(${x}px,${y}px) translate(-50%,-50%) rotate(-12deg)`, offset: .5 });
        }
        const launch = () => {
            if (!flight.isConnected || !motionScale) return flight.remove();
            const slot = zone === 'table' && seat(to || from)?.querySelector('.equipment[data-card="' + CSS.escape(card.id) + '"]');
            if (slot) playMotion(slot, [{ opacity: 0, transform: 'scale(.65)' }, { opacity: 1, transform: 'scale(1)' }],
                { delay: delay + duration - 70, duration: 180, fill: 'backwards' });
            frames.push({ transform: position(slot || (zone === 'table' && seat(to || from)) || destination, slot ? .45 : .72), opacity: .35 });
            const animation = playMotion(flight, frames, { duration, delay, fill: 'backwards', easing: 'ease-in-out' });
            animation.finished.then(() => flight.remove(), () => flight.remove());
        };
        if (zone === 'table') {
            flight.style.opacity = '0';
            requestAnimationFrame(() => { flight.style.opacity = ''; launch(); });
        } else launch();
    }
}

function drawSeatOutcome(playerId, animate = false) {
    const seat = $('roster').querySelector(`[data-id="${CSS.escape(playerId)}"]`);
    if (!seat) return;
    seat.querySelector('.seat-outcome')?.remove();
    const outcome = seatOutcomes.get(playerId);
    seat.removeAttribute('data-effect');
    const stamp = seat.querySelector('.out-stamp');
    if (stamp) stamp.style.visibility = outcome?.kind === 'damage' && !outcome.visible ? 'hidden' : '';
    if (!outcome?.visible) return;
    seat.dataset.effect = outcome.kind;
    const badge = document.createElement('span');
    badge.className = 'seat-outcome ' + outcome.kind;
    const healing = outcome.kind === 'heal';
    const cover = outcome.kind === 'cover';
    badge.textContent = cover ? 'За укрытием' : `${healing ? '+' : '−'}${outcome.amount} ♥`;
    badge.setAttribute('role', 'status');
    if (!cover) badge.setAttribute('aria-label', `${healing ? 'Лечение' : 'Урон'}: ${outcome.amount}`);
    const anchor = cover && seat.querySelector('.meta');
    (anchor || seat.querySelector('.chr')).append(badge);
    if (!animate || !motionScale) return;
    playMotion(badge, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }],
        { duration: 180, easing: 'ease-out' });
    const face = seat.querySelector('.portrait') || seat;
    if (cover) return flare(face, 'ricochet');
    flare(face, healing ? 'bloom' : outcome.explosion ? 'blast' : 'hit');
    if (stamp) {
        playMotion(stamp, [
            { opacity: 0, transform: 'rotate(-14deg) scale(1.85)' },
            { opacity: 1, transform: 'rotate(-5deg) scale(.93)', offset: .75 },
            { transform: 'rotate(-6deg) scale(1)' },
        ], { duration: 340, easing: 'ease-out' });
    }
    const portrait = seat.querySelector('.portrait');
    if (healing) {
        playMotion(portrait, [{ filter: 'brightness(1)' }, { filter: 'brightness(1.32)' }, { filter: 'brightness(1)' }], 640);
    } else {
        playMotion(portrait, [0, -3, 3, -2, 0].map(x => ({ transform: `translateX(${x}px)` })), 260);
    }
}

function scheduleOutcome(effect) {
    const { playerId } = effect;
    clearTimeout(seatOutcomes.get(playerId)?.timer);
    const now = performance.now();
    const delay = Math.max(0, (flightEnds.get(playerId) || 0) - now);
    const outcome = { ...effect, visible: false, until: now + delay + 1200 };
    seatOutcomes.set(playerId, outcome);
    outcome.timer = setTimeout(() => {
        outcome.visible = true;
        drawSeatOutcome(playerId, true);
        outcome.timer = setTimeout(() => {
            seatOutcomes.delete(playerId);
            drawSeatOutcome(playerId);
        }, 1200);
    }, delay);
}

socket.on('cardEffects', effects => {
    if (!inGame) return;
    for (const effect of effects) {
        scheduleOutcome(effect);
        const sound = effect.kind === 'cover' ? 'cover' : effect.explosion ? 'boom' : null;
        if (sound) tableAudio.effect(sound, Math.max(0, ((flightEnds.get(effect.playerId) || 0) - performance.now()) / 1000));
    }
});

function showAutopilotCountdown(waiting) {
    clearInterval(autopilotTicker);
    const notice = $('autopilot-countdown');
    $('clock').hidden = !waiting;
    notice.hidden = !waiting;
    if (!waiting) return;
    const deadline = performance.now() + waiting.remainingMs;
    const update = () => {
        const seconds = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
        $('clock').textContent = seconds + ' с';
        $('clock').classList.toggle('urgent', seconds <= 10);
        $('clock').title = 'До автопилота · ' + nameOf(waiting.playerId);
        const name = nameOf(waiting.playerId);
        const mine = waiting.playerId === myId;
        notice.hidden = waiting.mode === 'idle' && seconds > 15;
        const reason = waiting.mode === 'offline' ? `${name} отключился` : mine ? 'Ваше действие' : `Ждём ${name}`;
        notice.textContent = seconds && waiting.mode !== 'auto'
            ? `${reason} · автопилот через ${seconds} с`
            : `Автопилот делает ход за ${name}`;
        if (!seconds) clearInterval(autopilotTicker);
    };
    autopilotTicker = setInterval(update, 200);
    update();
}

// ---------- игра ----------
socket.on('state', s => {
    if (!room?.inGame || s.gameId !== room.gameId || s.me.id !== myId) return;
    synced();
    const opening = !S && s.revision === 0 && sessionStorage.getItem('dealtGame') !== s.gameId;
    const justFinished = s.winner && !S?.winner;
    let healAt = null;
    if (S && S.gameId === s.gameId) {
        for (const player of s.players) {
            const before = S.players.find(p => p.id === player.id);
            if (before?.alive && player.alive && player.hp > before.hp) {
                healAt = Math.max(healAt || 0, flightEnds.get(player.id) || 0);
                scheduleOutcome({ playerId: player.id, kind: 'heal', amount: player.hp - before.hp });
            }
        }
    }
    if (healAt !== null) tableAudio.effect('heal', Math.max(0, (healAt - performance.now()) / 1000));
    tableAudio.atTable(!s.paused && !s.winner);
    if (!s.winner && s.turn === myId && S?.turn !== myId) tableAudio.turn();
    inGame = true; S = s;
    if (sel && (!s.me.hand.some(c => c.id === sel.id) || cardAction(sel) !== 'target')) sel = null;
    if (!sel || (pickFor && !validTarget(sel, s.players.find(p => p.id === pickFor.target.id)))) pickFor = null;
    show('game'); render();
    if (opening) {
        sessionStorage.setItem('dealtGame', s.gameId);
        animateCards(gameMotion.deal(s.players));
        arrive();
    }
    showAutopilotCountdown(s.autopilot);
    if (s.winner) updateRematch(s);
    if (justFinished) {
        $('tools').close();
        $('card-details').close();
        const latestOutcome = Math.max(0, ...[...seatOutcomes.values()].map(outcome => outcome.until));
        const delay = latestOutcome - performance.now();
        tableAudio.effect(editions[s.winner]?.roles.includes(s.players.find(p => p.id === myId)?.role) ? 'win' : 'loss', Math.max(0, delay / 1000));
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
    if (S.paused || S.winner || !me?.alive) return null;
    if (sidPick) return 'ability';

    const pending = S.pending;
    if (pending) return pending.cur === myId && pending.need === card.key ? 'respond' : null;
    if (S.turn !== myId) return null;
    if (S.phase === 'discard') return 'discard';
    if (S.phase !== 'play' || card.key === 'MISSED') return null;
    if (card.key === 'BEER' && (me.hp >= me.maxHp || S.players.filter(p => p.alive).length <= 2)) return null;
    if (card.key === 'BANG') {
        return S.bangUsed && me.char.key !== 'WILLY' && !me.table.some(c => c.key === 'VOLCANIC') ? null : 'target';
    }
    if (card.type === 'blue' && !card.target && card.action !== 'weapon' && me.table.some(c => c.key === card.key)) return null;
    if (card.target) return S.players.some(player => validTarget(card, player)) ? 'target' : null;
    return 'play';
}

function onSeat(id) {
    const p = S.players.find(x => x.id === id);
    if (!sel || cardAction(sel) !== 'target' || !validTarget(sel, p)) return;
    if (sel.key === 'PANIC' || sel.key === 'CAT_BALOU') { pickFor = { card: sel, target: p }; return render(); }
    move('playCard', { cardId: sel.id, targetId: id });
    sel = null;
}

function doPick(pick) {
    if (!pickFor) return;
    move('playCard', { cardId: pickFor.card.id, targetId: pickFor.target.id, pick });
    pickFor = null; sel = null;
}

function onCard(c) {
    const action = cardAction(c);
    if (!action) return;
    if (action === 'ability') {
        sidPick = sidPick.includes(c.id) ? sidPick.filter(x => x !== c.id) : [...sidPick, c.id];
        if (sidPick.length === 2) { move('ability', { ids: sidPick }); sidPick = null; }
        return render();
    }
    if (action === 'respond') return move('respond', { cardId: c.id });
    if (action === 'discard') return move('discardCard', { cardId: c.id });
    if (action === 'target') {
        sel = sel?.id === c.id ? null : c;
        pickFor = null;
        render();
        if (sel) {
            const choice = sel.key === 'BANG' ? $('roster').querySelector('.seat.target') : $('targets').querySelector('button');
            (choice ?? $('targets').querySelector('.ghost'))?.focus({ preventScroll: true });
        } else {
            $('hand').querySelectorAll('.card')[S.me.hand.indexOf(c)]?.focus({ preventScroll: true });
        }
        return;
    }
    move('playCard', { cardId: c.id });
}

const nameOf = id => (S.players.find(p => p.id === id) || {}).name || '?';

function defensePrompt(pending, hand) {
    const attacker = nameOf(pending.from);
    const titles = {
        bang: `${attacker} атакует вас`,
        gatling: `Шквал огня от ${attacker}`,
        indians: `Налёт от ${attacker}`,
        duel: `Дуэль · ${nameOf(pending.from === myId ? pending.target : pending.from)}`,
    };
    const cover = pending.need === 'MISSED';
    const card = cover ? 'За укрытие' : 'На мушке';
    const count = hand.filter(c => c.key === pending.need).length;
    const needs = pending.needs ?? 1;
    let hint = `Сыграйте «${card}»`;
    if (!count) hint = cover ? 'Нет карты для защиты' : 'В руке нет «На мушке»';
    else if (needs > 1) hint = `Нужно ${needs} карты «${card}» · в руке ${count}`;
    return { title: titles[pending.type], hint, canRespond: count > 0 };
}

function promptText(targetCount, defense) {
    const s = S, pd = s.pending;
    if (s.winner) return `🏆 Победа: ${s.winner}`;
    if (s.paused) return 'Партия на паузе';
    if (s.idle) return 'За вас играет автопилот';
    const myCharacter = s.players.find(p => p.id === myId).char.name;
    if (sidPick) return `${myCharacter}: выберите две карты для сброса`;
    if (defense) return defense.title;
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
        if (pd.type === 'store') return mine ? 'Ярмарка · нажмите на карту' : `На ярмарке выбирает ${nameOf(pd.cur)}`;
        if (!mine) return `Ждём ответа: ${nameOf(pd.cur)}`;
    }
    if (s.turn !== myId) return `Ходит ${nameOf(s.turn)}`;
    if (s.phase === 'discard') return 'Сбросьте лишние карты: в руке не больше, чем здоровья';
    if (pickFor) return pickFor.card.key === 'PANIC' ? 'Выберите карту для кражи' : 'Выберите карту для сброса';
    if (sel?.key === 'BANG') {
        const prompt = targetCount ? 'Выберите цель для «На мушке»' : 'Все соперники вне дальности';
        return `${prompt} · дальность ${s.range}`;
    }
    if (sel?.key === 'PANIC') return 'Выберите цель для «Ловкой руки» · дальность 1';
    if (sel) return `Выберите цель для «${sel.name}»`;
    return 'Ваш ход';
}

const CARD_INFO = {
    BANG: 'Выстрел по игроку в пределах дальности. Один раз за ход.',
    MISSED: 'Отменяет выстрел «На мушке» или «Шквал огня».',
    BEER: 'Восстановите 1 единицу здоровья. При смертельном уроне эль используется автоматически, если его хватит для спасения. Не действует, когда осталось двое.',
    CAT_BALOU: 'Выберите игрока и сбросьте одну из его открытых карт со стола или случайную карту из его руки.',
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

const gearInfo = {
    MUSTANG: ['distance', '+1', 'Расстояние до вас +1'],
    SCOPE: ['distance', '−1', 'Расстояние до других −1'],
    BARREL: ['guard', '♥', 'Черва даёт укрытие'],
    PRISON: ['danger', '!', 'Без червы ход пропущен'],
    DYNAMITE: ['danger', '−3', 'При взрыве −3 здоровья'],
    VOLCANIC: ['bronze', '1', 'Дальность 1, без ограничения выстрелов'],
    SCHOFIELD: ['bronze', '2', 'Дальность 2'],
    REMINGTON: ['bronze', '3', 'Дальность 3'],
    CARBINE: ['bronze', '4', 'Дальность 4'],
    WINCHESTER: ['bronze', '5', 'Дальность 5']
};

function gearButton(card) {
    const [group, stat, hint] = gearInfo[card.key] || ['bronze', '', ''];
    const label = esc([card.name, hint].filter(Boolean).join(' · '));
    return `<button type="button" class="equipment gear-${group}" data-key="${esc(card.key)}"
        data-card="${esc(card.id)}" title="${label}" aria-label="${label}">
        <img src="${esc(cardArtUrl(card))}" alt=""><b aria-hidden="true">${stat}</b></button>`;
}

function cardArtUrl(card) {
    return 'cards/' + (card.printedKey || card.key).toLowerCase() + '.jpg';
}

function effectiveCardName(card) {
    if (card.key === 'BANG') return 'На мушке';
    if (card.key === 'MISSED') return 'За укрытие';
    return card.name;
}

// Не перехватываем прокрутку руки. Браузер отменяет указатель при свайпе.
function bindCardPreview(item, info) {
    let timer, suppressClick = false;
    const cancel = () => clearTimeout(timer);
    item.onpointerdown = event => {
        cancel();
        suppressClick = false;
        if (!event.isPrimary || event.button !== 0 || info.contains(event.target)) return;
        const { clientX, clientY } = event;
        item.onpointermove = move => {
            if (Math.hypot(move.clientX - clientX, move.clientY - clientY) > 9) cancel();
        };
        timer = setTimeout(() => {
            if (!item.isConnected || document.hidden || document.querySelector('dialog[open]')) return;
            suppressClick = true;
            info.click();
        }, 460);
    };
    item.onpointerup = item.onpointercancel = item.onpointerleave = cancel;
    item.oncontextmenu = event => {
        if (event.pointerType === 'touch') event.preventDefault();
    };
    item.addEventListener('click', event => {
        if (suppressClick && event.detail > 0) {
            event.preventDefault();
            event.stopPropagation();
        }
    }, true);
}

let storePreview = null;
function syncStorePreview() {
    const take = $('take-store-card');
    take.hidden = true;
    if (!storePreview) return;
    const pending = S?.pending;
    if (S?.paused || S?.winner || pending?.type !== 'store' ||
        !pending.cards.some(c => c.id === storePreview.id)) {
        $('card-details').close();
        storePreview = null;
        return;
    }
    take.hidden = pending.cur !== myId;
}
$('card-details').onclose = () => { storePreview = null; };
$('take-store-card').onclick = () => {
    syncStorePreview();
    if (!storePreview || $('take-store-card').hidden) return;
    const cardId = storePreview.id;
    storePreview = null;
    $('card-details').close();
    move('pickStore', { cardId });
};

function unavailableReason(card) {
    if (!S || !S.me.hand.includes(card) || cardAction(card)) return '';
    const p = S.players.find(x => x.id === myId);
    if (S.winner) return 'Партия завершена';
    if (!p.alive) return 'Вы выбыли';
    if (S.paused) return 'Игра на паузе';
    if (S.pending) return S.pending.cur !== myId ? 'Ждём другого игрока' :
        S.pending.need ? 'Эта карта не подходит для ответа' : 'Сначала завершите выбор на столе';
    if (S.turn !== myId) return 'Сейчас ход другого игрока';
    if (S.phase !== 'play') return 'Сначала завершите текущее действие';
    if (card.key === 'BEER') return p.hp >= p.maxHp ? 'Здоровье уже полное' : 'Осталось только двое';
    if (card.key === 'MISSED') return 'Только для ответа на атаку';
    if (card.key === 'BANG') return 'Вы уже стреляли в этот ход';
    if (card.target) return 'Нет подходящей цели';
    return 'Такая карта уже лежит на столе';
}

function openCardDetails(card, fromStore = false) {
    storePreview = fromStore ? card : null;
    syncStorePreview();
    $('card-details-art').src = cardArtUrl(card);
    $('card-details-name').textContent = `${card.name} · ${card.rank}${card.suit}`;
    const printed = card.printedKey || card.key;
    const rule = CARD_INFO[printed] || '';
    $('card-details-rule').textContent = printed === card.key
        ? rule
        : `${rule} Тэсс Перевёртыш может сыграть эту карту как «${effectiveCardName(card)}».`;
    const reason = unavailableReason(card);
    if (reason) $('card-details-rule').textContent += ' Сейчас недоступна. ' + reason + '.';
    $('card-details').showModal();
}

const cardHTML = c => `<div class="sr ${c.suit === '♥' || c.suit === '♦' ? 'red' : ''}">${esc(c.rank)}<br>${c.suit}</div>
    <div class="art"><img src="${esc(cardArtUrl(c))}" alt="" draggable="false"></div><div class="nm">${esc(c.name)}</div>
    <div class="rule">${esc(CARD_INFO[c.printedKey || c.key] || '')}</div>`;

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

function health(p) {
    const hp = Math.max(0, p.hp);
    const segments = Array.from({ length: p.maxHp }, (_, index) =>
        `<span class="${index < hp ? 'filled' : ''}"></span>`
    ).join('');
    return `<span class="health-meter" role="img" aria-label="Здоровье: ${hp} из ${p.maxHp}">
        <span class="health-track" aria-hidden="true">${segments}</span>
        <b aria-hidden="true">${hp}/${p.maxHp}</b>
    </span>`;
}

function seatStat(kind, label, value) {
    return `<span class="seat-stat" role="img" aria-label="${label}: ${value}" title="${label}: ${value}">
        <span class="stat-icon stat-${kind}" aria-hidden="true"></span><b aria-hidden="true">${value}</b>
    </span>`;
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

$('rematch').onclick = () => send('rematch', S?.gameId);
function updateRematch(game) {
    const r = game.rematch;
    $('rematch').hidden = !r;
    $('rematch').disabled = !r?.available;
    $('rematch').textContent = !r?.available ? 'Для реванша нужен полный состав' :
        (r.votes.includes(myId) ? 'Отменить голос' : 'Реванш') + ' · ' + r.votes.length + '/' + r.total;
}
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
    const stats = new Map((game.results ?? []).map(row => [row.id, row]));
    const names = game.players.filter(p => stats.get(p.id)?.best)
        .map(p => p.name + ' (' + stats.get(p.id).score + ')');
    dialog.querySelector('details').hidden = !stats.size;
    $('edition-best').textContent = names.length
        ? '★ ' + (names.length > 1 ? 'Лучшие игроки' : 'Лучший игрок') + ' — ' + names.join(', ')
        : 'Для этой партии сохранились только роли и победители. Сервер не передал статистику.';
    if (!stats.size) legacyNotice($('edition-best'));
    $('results').innerHTML = game.players.map(player => {
        const row = stats.get(player.id);
        const won = edition.roles.includes(player.role);
        return `<tr class="${won ? 'won' : ''}"><th>${row?.best ? '★ ' : ''}${esc(player.name)}<small>${esc(player.role)}</small></th><td>${row?.damage ?? '—'}</td><td>${row?.healing ?? '—'}</td><td>${row?.cards ?? '—'}</td></tr>`;
    }).join('');
    updateRematch(game);
    dialog.showModal();
    dialog.scrollTop = 0;
    playMotion(dialog, [
        { opacity: 0, transform: 'perspective(900px) rotateX(-45deg) scaleY(.1) rotate(-5deg)' },
        { opacity: 1, transform: 'perspective(900px) rotateX(3deg) scaleY(1.02)', offset: .78 },
        { transform: 'none' }
    ], { duration: 470, easing: 'ease-out' });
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

const TURN_LOG_PREFIX = '— Ход игрока ';
const isTurnHeading = line => line.startsWith(TURN_LOG_PREFIX) && line.endsWith(' —');

function renderLog(lines, players) {
    const names = [...new Set(players.map(player => player.name))]
        .sort((a, b) => b.length - a.length);
    const groups = [];
    for (const line of lines) {
        if (isTurnHeading(line)) {
            groups.push({ player: line.slice(TURN_LOG_PREFIX.length, -2), entries: [] });
            continue;
        }
        if (!groups.length) groups.push({ player: null, entries: [] });
        groups.at(-1).entries.push(line);
    }

    const eventHTML = line => {
        const prefix = line.startsWith('💀 ') ? '💀 ' : '';
        const body = line.slice(prefix.length);
        const name = names.find(player => body.startsWith(player + ' ') || body.startsWith(player + ':'));
        const rest = name ? body.slice(name.length) : body;
        const highlighted = rest.split(/(«[^»]+»)/).map((part, index) =>
            index % 2 === 1 ? `<span class="log-card">${esc(part)}</span>` : esc(part)
        ).join('');
        const player = name ? `<strong class="log-player">${esc(name)}</strong>` : '';
        return `<div class="log-entry">${esc(prefix)}${player}${highlighted}</div>`;
    };
    $('log').innerHTML = groups.reverse().map(({ player, entries }) => {
        const heading = player == null ? 'Предыдущие события' : `Ход игрока <strong class="log-player">${esc(player)}</strong>`;
        return `<section class="log-group"><h4 class="log-turn">${heading}</h4>${entries.map(eventHTML).join('')}</section>`;
    }).join('');
}

function attackResultText(attack) {
    if (!attack?.outcomes.length) return '';
    const labels = { damage: '−1 здоровье', cover: 'Защита', saved: 'Спас эль', eliminated: 'Выбыл' };
    const personal = { damage: 'Вы потеряли 1 ед. здоровья', cover: 'Вы защитились', saved: 'Вас спас эль', eliminated: 'Вы выбыли' };
    const shortName = id => id === myId ? 'Вы' : nameOf(id);
    if (attack.outcomes.length === 1) {
        const { playerId, kind, from } = attack.outcomes[0];
        if (playerId === myId) return `${personal[kind]} · «${attack.name}» · ${nameOf(from)}`;
        return `${labels[kind]} · ${shortName(from)} → ${shortName(playerId)} · «${attack.name}»`;
    }
    const counts = { damage: 0, cover: 0, saved: 0, eliminated: 0 };
    for (const outcome of attack.outcomes) counts[outcome.kind]++;
    const totals = [
        ['Урон', counts.damage], ['Защита', counts.cover],
        ['Спаслись элем', counts.saved], ['Выбыли', counts.eliminated],
    ].filter(([, count]) => count > 0).map(([label, count]) => `${label}: ${count}`);
    const mine = attack.outcomes.find(outcome => outcome.playerId === myId);
    if (mine) totals.unshift(personal[mine.kind]);
    return `${totals.join(' · ')} · «${attack.name}» · ${shortName(attack.from)}`;
}

function render() {
    const s = S, myTurn = !s.paused && s.turn === myId && !s.pending && s.phase === 'play';
    const pending = s.paused ? null : s.pending;
    const mc = s.players.find(p => p.id === myId);
    const responding = !s.winner && pending?.cur === myId && !!pending.need;
    const canSid = mc?.char.key === 'SID' && mc.alive && mc.hp < mc.maxHp && s.me.hand.length >= 2 &&
        !s.winner && (myTurn || responding);
    if (!canSid) sidPick = null;
    const defense = responding && !sidPick ? defensePrompt(pending, s.me.hand) : null;
    const aimedCard = pickFor || s.paused ? null : sel;
    const eligible = aimedCard ? s.players.filter(player => validTarget(aimedCard, player)) : [];
    const shotSelected = aimedCard?.key === 'BANG';

    const selfIndex = s.players.findIndex(p => p.id === myId);
    const order = [...s.players.slice(selfIndex), ...s.players.slice(0, selfIndex)];
    const positions = TABLE_SEATS[order.length];
    const seats = order.map((p, index) => {
        const target = eligible.includes(p);
        const outOfRange = shotSelected && p.alive && p.id !== myId && !target;
        let targetTag = '';
        if (target) {
            const label = shotSelected ? 'Можно стрелять' : aimedCard.target === 'dist1' ? 'В радиусе' : 'Можно выбрать';
            targetTag = `<span class="target-tag">${label}</span>`;
        } else if (outOfRange) {
            targetTag = '<span class="target-tag is-unavailable">Вне дальности</span>';
        }
        const spectator = s.pending?.type === 'duel' && ![s.pending.from, s.pending.target].includes(p.id);
        return `<div class="seat ${spectator ? 'duel-other' : ''} ${p.alive ? '' : 'dead'} ${p.id === s.turn && p.alive && !s.winner ? 'turn' : ''} ${p.id === myId ? 'me' : ''} ${target ? 'target' : ''}" data-edge="${positions[index].startsWith('north') ? 'north' : 'other'}" style="--position: ${positions[index]}" data-id="${esc(p.id)}" ${target ? 'tabindex="0"' : ''}>
            <div class="seat-profile">
            <div class="nm" title="${esc(p.name)}">${p.id === myId ? `<span class="own-name">${esc(p.name)} (вы)</span><span class="own-short">Вы</span>` : esc(p.name)}</div>
            <button type="button" class="chr" aria-label="${esc(p.char.name)}" title="${esc(p.char.desc)}">${portrait(p.char.key)}</button>
            <div class="seat-character" title="${esc(p.char.name)}">${esc(p.char.name)}</div>
            ${p.role ? roleButton(p.role) : ''}
            <div class="hp">${health(p)}</div>
            ${p.alive ? `<div class="meta">
                ${seatStat('hand', 'Карт в руке', p.handCount)}
                ${p.dist != null ? seatStat('distance', 'Расстояние', p.dist) : ''}
            </div>` : '<span class="out-stamp">Выбыл</span>'}
            </div>
            <div class="tbl">${p.table.map(gearButton).join('')}</div>
            ${targetTag}
        </div>`;
    }).join('');
    $('deck-count').textContent = s.deckCount;
    const discard = $('discard-face');
    const top = s.discardTop;
    discard.disabled = !top;
    discard.classList.toggle('blue', top?.type === 'blue');
    discard.setAttribute('aria-label', top ? `Сброс: ${top.name}, ${top.rank}${top.suit}` : 'Сброс пуст');
    discard.innerHTML = top ? cardHTML(top) : '';
    discard.onclick = top ? () => openCardDetails(top) : null;
    $('roster').innerHTML = seats;
    seatOutcomes.forEach((_, playerId) => drawSeatOutcome(playerId));
    for (const [id, { bubble }] of speech) {
        $('roster').querySelector(`.seat:not(.dead)[data-id="${CSS.escape(id)}"]`)?.append(bubble);
    }
    document.querySelectorAll('.seat').forEach(el => {
        el.onclick = event => {
            if (showRole(event)) return;
            const item = event.target.closest('.equipment');
            const player = s.players.find(p => p.id === el.dataset.id);
            if (item) {
                openCardDetails(player.table.find(card => card.id === item.dataset.card));
                return;
            }
            onSeat(el.dataset.id);
        };
        el.onkeydown = e => { if (e.target === el && e.key === 'Enter') onSeat(el.dataset.id); };
    });

    $('status').classList.toggle('under-attack', !!defense);
    $('status').classList.toggle('can-defend', !!defense?.canRespond);
    $('status').classList.toggle('is-paused', !!s.paused);
    $('prompt').textContent = promptText(eligible.length, defense);
    const defenseHint = $('defense-hint');
    defenseHint.hidden = !defense;
    defenseHint.textContent = defense?.hint || '';
    const attackResult = attackResultText(s.lastAttack);
    const recent = attackResult || s.log.findLast(line => !isTurnHeading(line));
    const recentEvent = $('recent-event');
    recentEvent.classList.toggle('attack-result', !!attackResult);
    recentEvent.textContent = recent || '';
    recentEvent.title = recent || '';
    recentEvent.hidden = !recent || (!attackResult && (!!defense || !!s.paused));
    $('char-info').innerHTML = mc ? charCard(mc) : '';
    document.querySelectorAll('.seat .chr').forEach(el => {
        el.onclick = e => {
            const p = S.players.find(x => x.id === el.closest('.seat').dataset.id);
            if (!pickFor && validTarget(sel, p)) return;   // выбираем цель — клик идёт на игрока
            e.stopPropagation(); openChar(p);
        };
    });
    $('end-btn').hidden = !myTurn || !!pickFor;
    $('resume-btn').hidden = !s.idle;
    $('take-btn').hidden = !responding;
    $('again-btn').hidden = !s.winner;
    $('edition-btn').hidden = !s.winner;
    $('finish-btn').hidden = !hostedGame || !!s.winner;
    $('pause-btn').hidden = !hostedGame || !!s.winner;
    $('pause-btn').textContent = s.paused ? 'Продолжить' : 'Пауза';
    if (s.winner) { $('finish-dialog').close(); $('exit-dialog').close(); }
    else if ($('exit-dialog').open) updateExitNote();

    renderTableChoice(s, pending, mc);

    const targets = $('targets');
    targets.replaceChildren();
    targets.hidden = !aimedCard;
    targets.classList.toggle('aiming-shot', shotSelected);
    if (aimedCard) {
        const cancel = btn('Отмена', () => onCard(aimedCard));
        cancel.setAttribute('aria-label', 'Отменить выбор карты');
        cancel.className = 'ghost';
        targets.append(cancel);
    }

    $('sid-btn').hidden = !canSid || !!pickFor;
    $('sid-btn').textContent = sidPick ? 'Отмена' : 'Лечение за 2 карты';

    const hand = $('hand');
    const previousResponse = hand.querySelector('.can-respond')?.closest('.hand-card').dataset.cardId;
    hand.replaceChildren();
    for (const c of s.me.hand) {
        const action = pickFor ? null : cardAction(c);
        const selected = sel?.id === c.id || !!sidPick?.includes(c.id);
        const item = document.createElement('div');
        item.className = 'hand-card';
        item.dataset.cardId = c.id;
        const play = document.createElement('button');
        play.className = `card ${c.type}`;
        play.classList.toggle('sel', selected);
        play.classList.toggle('new', !!prevHand && !prevHand.has(c.id));
        play.classList.toggle('can-respond', action === 'respond');
        play.disabled = !action;
        const label = CARD_ACTION_LABEL[action];
        const effectiveName = effectiveCardName(c);
        const alternate = effectiveName === c.name ? '' : ` как «${effectiveName}»`;
        const instruction = label ? `${label.toLowerCase()}${alternate}` : 'сейчас недоступна';
        play.setAttribute('aria-label', `${c.name}, ${c.rank}${c.suit} — ${instruction}`);
        if (action === 'target' || action === 'ability') play.setAttribute('aria-pressed', selected);
        play.innerHTML = cardHTML(c);
        if (action === 'respond' || action === 'target' || action === 'discard' || action === 'ability') {
            const rule = play.querySelector('.rule');
            rule.classList.add('alternate');
            rule.textContent = `${label}${alternate}`;
            rule.dataset.short = alternate ? `Как «${effectiveName}»` : label;
        }
        play.onclick = () => onCard(c);

        const info = btn('ⓘ', () => {
            info.focus({ preventScroll: true });
            openCardDetails(c);
        });
        info.className = 'card-info';
        info.setAttribute('aria-label', `Описание карты «${c.name}»`);
        if (!action) info.title = item.title = unavailableReason(c);
        item.append(play, info);
        bindCardPreview(item, info);
        hand.append(item);
    }

    const firstResponse = hand.querySelector('.can-respond')?.closest('.hand-card');
    if (firstResponse && firstResponse.dataset.cardId !== previousResponse) {
        const bounds = hand.getBoundingClientRect();
        const cardBounds = firstResponse.getBoundingClientRect();
        if (cardBounds.left < bounds.left || cardBounds.right > bounds.right) {
            hand.scrollLeft += cardBounds.left - bounds.left - 4;
        }
        if (cardBounds.top < bounds.top || cardBounds.bottom > bounds.bottom) {
            hand.scrollTop += cardBounds.top - bounds.top - 4;
        }
    }

    prevHand = new Set(s.me.hand.map(c => c.id));
    renderLog(s.log, s.players);
}
