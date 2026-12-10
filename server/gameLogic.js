'use strict';
// Роли по числу игроков (2 — тестовый режим)
const rolesPool = {
    2: ['Маршал', 'Головорез'],
    3: ['Маршал', 'Головорез', 'Отступник'],
    4: ['Маршал', 'Отступник', 'Головорез', 'Головорез'],
    5: ['Маршал', 'Конвойный', 'Головорез', 'Головорез', 'Отступник'],
    6: ['Маршал', 'Конвойный', 'Головорез', 'Головорез', 'Головорез', 'Отступник'],
    7: ['Маршал', 'Конвойный', 'Конвойный', 'Головорез', 'Головорез', 'Головорез', 'Отступник']
};

// target: кого нужно выбрать — 'range' (в дальности оружия), 'dist1' (расстояние 1), 'any' (любой другой игрок)
const cardTypes = {
    BANG:          { name: 'На мушке',       type: 'brown', icon: '🔫', target: 'range' },
    MISSED:        { name: 'За укрытие',       type: 'brown', icon: '🛡️' },
    BEER:          { name: 'Кружка эля',        type: 'brown', icon: '🍺' },
    CAT_BALOU:     { name: 'Скандал',    type: 'brown', icon: '💃', target: 'any' },
    PANIC:         { name: 'Ловкая рука',     type: 'brown', icon: '🖐️', target: 'dist1' },
    DUEL:          { name: 'Один на один',       type: 'brown', icon: '⚔️', target: 'any' },
    STAGECOACH:    { name: 'Почтовый рейс',    type: 'brown', icon: '🐴' },
    INDIANS:       { name: 'Налёт',    type: 'brown', icon: '🪶' },
    GENERAL_STORE: { name: 'Ярмарка',     type: 'brown', icon: '🛒' },
    WELLS_FARGO:   { name: 'Ценный груз', type: 'brown', icon: '📦' },
    GATLING:       { name: 'Шквал огня',     type: 'brown', icon: '💥' },
    SALOON:        { name: 'За мой счёт',       type: 'brown', icon: '🍷' },

    MUSTANG:  { name: 'Вороной', type: 'blue', icon: '🐎' },
    SCOPE:    { name: 'Подзорная труба',  type: 'blue', icon: '🔭' },
    BARREL:   { name: 'Дубовая бочка',   type: 'blue', icon: '🛢️' },
    PRISON:   { name: 'Под арестом',  type: 'blue', icon: '🔒', target: 'any' },
    DYNAMITE: { name: 'Пороховой заряд', type: 'blue', icon: '🧨' },

    VOLCANIC:   { name: 'Трещотка',  type: 'blue', action: 'weapon', range: 1, icon: '🌋' },
    SCHOFIELD:  { name: 'Верный друг',   type: 'blue', action: 'weapon', range: 2, icon: '🗡️' },
    REMINGTON:  { name: 'Ястреб', type: 'blue', action: 'weapon', range: 3, icon: '🎯' },
    CARBINE:    { name: 'Следопыт',   type: 'blue', action: 'weapon', range: 4, icon: '🏹' },
    WINCHESTER: { name: 'Горизонт', type: 'blue', action: 'weapon', range: 5, icon: '🦅' }
};

// Классическая колода — ровно 80 карт
const deckList = [
    ['BANG', 25], ['MISSED', 12], ['BEER', 6], ['CAT_BALOU', 4], ['PANIC', 4], ['DUEL', 3],
    ['STAGECOACH', 2], ['INDIANS', 2], ['GENERAL_STORE', 2], ['WELLS_FARGO', 1], ['GATLING', 1], ['SALOON', 1],
    ['MUSTANG', 2], ['SCOPE', 1], ['BARREL', 2], ['PRISON', 3], ['DYNAMITE', 1],
    ['VOLCANIC', 2], ['SCHOFIELD', 3], ['REMINGTON', 1], ['CARBINE', 1], ['WINCHESTER', 1]
];

const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const pick = arr => arr[Math.floor(Math.random() * arr.length)];

// Фишер-Йетс — равномерное перемешивание
function shuffle(array) {
    for (let i = array.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [array[i], array[j]] = [array[j], array[i]];
    }
    return array;
}

function createDeck() {
    const deck = [];
    let n = 0;
    for (const [key, count] of deckList) {
        for (let i = 0; i < count; i++) {
            deck.push({ id: 'c' + n++, key, ...cardTypes[key], suit: pick(SUITS), rank: pick(RANKS) });
        }
    }
    return shuffle(deck);
}

// Динамит взрывается на пиках 2–9
const isExplosion = c => c.suit === '♠' && ['2', '3', '4', '5', '6', '7', '8', '9'].includes(c.rank);

module.exports = { rolesPool, cardTypes, createDeck, shuffle, isExplosion };
