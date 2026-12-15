/** Paces the emulator and presents video and stereo audio in the browser. */
import type { Genesis } from "./genesis.js";
import type { Machine } from "./machine.js";
import type { VideoFrame } from "./vdp.js";

export function createBrowserHost(display: HTMLCanvasElement, onFault: (cause: unknown) => void) {
    const graphics = display.getContext("2d", { alpha: false });
    if (!graphics) throw new Error("Video display unavailable");
    let animation: number | undefined;
    let audio: AudioContext | undefined;
    let gain: GainNode | undefined;
    let level = 0, queuedUntil = 0;
    const playing = new Set<AudioBufferSourceNode>();

    function unlock() {
        if (!window.AudioContext) return;
        try {
            if (!audio) {
                audio = new AudioContext({ latencyHint: "interactive" });
                gain = audio.createGain();
                gain.connect(audio.destination);
                gain.gain.value = level;
            }
            if (audio.state === "suspended") audio.resume().catch(() => {});
        } catch { /* A device without sound can still display and control the game. */ }
    }

    function flush() {
        for (const source of playing) {
            source.stop();
            source.disconnect();
        }
        playing.clear();
        queuedUntil = 0;
    }

    function enqueue(samples: Float32Array, sampleRate: number) {
        if (!samples.length || audio?.state !== "running" || !gain) return;
        const now = audio.currentTime;
        if (queuedUntil > now + 0.15) flush();
        if (queuedUntil < now + 0.003) queuedUntil = now + 0.045;
        const block = audio.createBuffer(2, samples.length / 2, sampleRate);
        const left = block.getChannelData(0), right = block.getChannelData(1);
        for (let i = 0; i < left.length; i++) {
            left[i] = samples[2 * i];
            right[i] = samples[2 * i + 1];
        }
        const source = audio.createBufferSource();
        source.buffer = block;
        source.connect(gain);
        source.onended = () => playing.delete(source);
        playing.add(source);
        source.start(queuedUntil);
        queuedUntil += block.duration;
    }

    const draw = (frame?: VideoFrame) => {
        if (!frame) return;
        if (display.width !== frame.width) display.width = frame.width;
        if (display.height !== frame.height) display.height = frame.height;
        const { buffer, byteOffset, length } = frame.pixels;
        const pixels = buffer instanceof ArrayBuffer
            ? new Uint8ClampedArray(buffer, byteOffset, length)
            : new Uint8ClampedArray(frame.pixels);
        graphics.putImageData(new ImageData(pixels, frame.width, frame.height), 0, 0);
    };

    function stop() {
        if (animation !== undefined) cancelAnimationFrame(animation);
        animation = undefined;
        flush();
    }

    function play(machine: Genesis | Machine, onFrame?: () => void, ready?: () => boolean) {
        let lastTick = performance.now();
        function animate(now: number) {
            // Use elapsed time across refresh rates, with bounded recovery after a host stall.
            const elapsed = Math.max(0, Math.min(65, now - lastTick));
            lastTick = now;
            try {
                // A pending local read must not advance the game past its soundtrack.
                if (ready && !ready()) {
                    animation = requestAnimationFrame(animate);
                    return;
                }
                const previous = machine.vdp.frame;
                machine.runMilliseconds(elapsed);
                if (machine.vdp.frame !== previous) draw(machine.vdp.frame);
                enqueue(machine.audio.drain(), machine.audio.sampleRate);
                onFrame?.();
                animation = requestAnimationFrame(animate);
            } catch (cause) {
                onFault(cause);
            }
        }
        animation = requestAnimationFrame(animate);
    }

    return {
        unlock, play, stop, draw,
        clear: () => graphics.clearRect(0, 0, display.width, display.height),
        get sampleRate() { return audio?.sampleRate; },
        setVolume(value: number) {
            level = value;
            if (gain) gain.gain.value = level;
        }
    };
}
