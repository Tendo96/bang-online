'use strict';

const tableAudio = (() => {
    const preference = 'kartech-sound';
    let enabled = localStorage.getItem(preference) === 'on';
    let context;
    let noise;
    let output;
    const active = new Set();

    function unlock() {
        if (!enabled) return;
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

    function play(source, destination, start, duration, volume) {
        const envelope = context.createGain();
        destination.connect(envelope);
        envelope.connect(output);
        envelope.gain.setValueAtTime(.0001, start);
        envelope.gain.linearRampToValueAtTime(volume, start + .008);
        envelope.gain.exponentialRampToValueAtTime(.0001, start + duration);
        active.add(source);
        source.onended = () => {
            active.delete(source);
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

    function tone(start, frequency, duration, volume) {
        const source = context.createOscillator();
        source.type = 'sine';
        source.frequency.value = frequency;
        play(source, source, start, duration, volume);
    }

    return {
        get enabled() { return enabled; },
        unlock,
        setEnabled,
        card(zone, delay, visitsTarget) {
            if (!enabled || context?.state !== 'running') return;
            const start = context.currentTime + delay + .015;
            rustle(start, 1900, .13, zone === 'hand' ? .19 : .12);
            if (zone !== 'hand') {
                const end = start + (visitsTarget ? .70 : .43);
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
