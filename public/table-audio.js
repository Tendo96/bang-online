'use strict';

const tableAudio = (() => {
    const preference = 'kartech-sound';
    let enabled = localStorage.getItem(preference) === 'on';
    let music = localStorage.getItem('kartech-music') === 'on';
    let playing = false, beat = 0, loop;
    const notes = new Set();
    let context;
    let noise;
    let output;
    const active = new Set();

    function unlock() {
        if (!enabled && !music) return;
        const Audio = window.AudioContext || window.webkitAudioContext;
        if (!Audio) return;
        try {
            if (!context) {
                context = new Audio();
                output = context.createGain();
                output.gain.value = .45;
                output.connect(context.destination);

                noise = context.createBuffer(1, Math.ceil(context.sampleRate * .18), context.sampleRate);
                const samples = noise.getChannelData(0);
                for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
            }
            if (context.state !== 'running') context.resume().catch(() => {});
        } catch {
            // На устройствах без доступного аудиовыхода игра остаётся рабочей.
        }
    }

    function setEnabled(value) {
        enabled = value;
        localStorage.setItem(preference, enabled ? 'on' : 'off');
        if (enabled) {
            unlock();
        } else {
            for (const source of active) source.stop();
        }
    }

    function play(source, destination, start, duration, volume, group = active) {
        const envelope = context.createGain();
        destination.connect(envelope);
        envelope.connect(output);
        envelope.gain.setValueAtTime(.0001, start);
        envelope.gain.linearRampToValueAtTime(volume, start + .008);
        envelope.gain.exponentialRampToValueAtTime(.0001, start + duration);
        group.add(source);
        source.onended = () => {
            group.delete(source);
            source.disconnect();
            if (destination !== source) destination.disconnect();
            envelope.disconnect();
        };
        source.start(start);
        source.stop(start + duration);
    }

    function rustle(start, frequency, duration, volume) {
        const source = context.createBufferSource();
        source.buffer = noise;
        const filter = context.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.value = frequency;
        source.connect(filter);
        play(source, filter, start, duration, volume);
    }

    function tone(start, frequency, duration, volume, group) {
        const source = context.createOscillator();
        source.type = 'sine';
        source.frequency.value = frequency;
        play(source, source, start, duration, volume, group);
    }

    function syncMusic() {
        if (!music || !playing || document.hidden) {
            clearInterval(loop);
            loop = null;
            for (const note of notes) note.stop();
            return;
        }
        if (loop) return;
        // Тихий перебор в размере 3/4.
        const chords = [[110, 330, 440], [147, 370, 440], [165, 392, 494], [110, 277, 330]];
        const tick = () => {
            if (context?.state !== 'running') return;
            const chord = chords[Math.floor(beat / 6) % chords.length];
            const f = chord[[0, 1, 2, 0, 2, 1][beat % 6]];
            tone(context.currentTime, f, .76, .046, notes);
            tone(context.currentTime, f * 2, .28, .012, notes);
            beat++;
        };
        tick();
        loop = setInterval(tick, 420);
    }
    document.addEventListener('visibilitychange', syncMusic);
    return {
        get music() { return music; },
        setMusic(on) {
            music = on;
            localStorage.setItem('kartech-music', on ? 'on' : 'off');
            if (on) unlock();
            syncMusic();
        },
        atTable(on) { playing = on; syncMusic(); },
        effect(kind, delay = 0) {
            if (!enabled || context?.state !== 'running') return;
            const t = context.currentTime + delay;
            if (kind === 'shot') {
                rustle(t, 2300, .13, .52);
                tone(t, 108, .22, .25);
            } else if (kind === 'boom') {
                for (let i = 0; i < 4; i++) rustle(t + i * .09, 600 - i * 120, .18, .6 - i * .1);
                tone(t, 68, .68, .32);
            } else if (kind === 'cover') {
                rustle(t, 3950, .15, .29);
                rustle(t + .06, 1700, .12, .23);
            } else {
                const melody = { heal: [1047, 1568], win: [330, 415, 494, 659], loss: [330, 294, 247, 165] };
                melody[kind]?.forEach((f, i) => tone(t + i * (kind === 'heal' ? .07 : .16), f, .48, .11));
            }
        },
        get enabled() { return enabled; },
        unlock,
        setEnabled,
        card(zone, delay, visitsTarget, scale = 1) {
            if (!enabled || context?.state !== 'running') return;
            const start = context.currentTime + delay + .015;
            rustle(start, 1900, .13, zone === 'hand' ? .19 : .12);
            if (zone !== 'hand') {
                const end = start + (visitsTarget ? .70 : .43) * scale;
                rustle(end, 650, .07, .19);
                tone(end, 125, .06, .12);
            }
        },
        turn() {
            if (!enabled || context?.state !== 'running') return;
            const start = context.currentTime + .025;
            tone(start, 392, .15, .12);
            tone(start + .10, 587, .22, .09);
        },
    };
})();
