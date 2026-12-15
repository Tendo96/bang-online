'use strict';
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
let motionScale = 1;
function updateMotion() {
    const saved = localStorage.getItem('kartechMotion');
    const key = reduced.matches ? 'off' : gameMotion.speeds.has(saved) ? saved : 'normal';
    motionScale = gameMotion.speeds.get(key);
    document.documentElement.classList.toggle('still', !motionScale);
    document.documentElement.style.setProperty('--pace', motionScale);
    for (const select of document.querySelectorAll('.motion-setting select')) {
        select.value = key;
        select.disabled = reduced.matches;
        select.title = reduced.matches ? 'Уменьшение движения включено в системе' : '';
    }
    if (!motionScale) {
        flightEnds.clear();
        for (const animation of document.getAnimations()) animation.cancel();
    }
    if (socket.connected) socket.emit('motionSpeed', key);
}
reduced.addEventListener('change', updateMotion);
socket.on('session', updateMotion);
updateMotion();

function playMotion(node, frames, options) {
    if (!motionScale || !node) return;
    const animation = node.animate(frames, options);
    animation.playbackRate = 1 / motionScale;
    return animation;
}

function flare(node, kind, delay = 0) {
    if (!motionScale || !node) return;
    const box = node.getBoundingClientRect();
    const fx = document.createElement('i');
    fx.className = 'table-fx ' + kind;
    fx.setAttribute('aria-hidden', 'true');
    fx.style.left = box.left + box.width / 2 + 'px';
    fx.style.top = box.top + box.height / 2 + 'px';
    document.body.append(fx);
    const aim = kind === 'aim';
    const frames = kind === 'ricochet' ? ['translate(-32px,20px) rotate(-35deg)', 'rotate(-35deg)', 'translate(50px,-42px) rotate(-50deg)'] :
        aim ? ['scale(1.6) rotate(-40deg)', 'scale(.85)', 'scale(.85)'] : ['scale(.15)', 'scale(1)', 'scale(1.55)'];
    const anim = playMotion(fx, frames.map((transform, i) => ({ transform, opacity: i === 1 ? 1 : 0 })),
        { duration: aim ? 560 : kind === 'blast' ? 630 : 380, delay, fill: 'backwards', easing: 'ease-out' });
    anim.finished.then(() => fx.remove(), () => fx.remove());
}

function arrive() {
    if (!motionScale) return;
    document.querySelectorAll('#roster .seat').forEach((seat, index) => {
        playMotion(seat, [{ opacity: 0, transform: 'translateY(-13px) rotate(-3deg)' },
            { opacity: 1, transform: 'none' }], { duration: 230, delay: index * 32, fill: 'backwards', easing: 'ease-out' });
    });
}
