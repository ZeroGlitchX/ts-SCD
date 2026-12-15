/** Mixes FM, PSG and optional expansion audio on the Genesis master clock. */
import type { State } from "./state.js";
import { NTSC, type Timing } from "./region.js";
import { PSG } from "./psg.js";
import { YM2612, FM_TICKS } from "./ym2612.js";

export const MASTER_HZ = NTSC.masterHz;
export const psgPort = (address: number) => (address & 0xe700f8) === 0xc00010;

/** One bounded stereo queue in the host sample domain. Volume is a host concern. */
export class Mixer {
    private fm = new YM2612();
    private readonly psg = new PSG();
    private readonly queue: Float32Array;
    private writeIndex = 0;
    private count = 0;
    private nextFM = FM_TICKS;
    private phase = 0;
    private time = 0;
    frames = 0;
    fmWrites = 0;
    psgWrites = 0;
    dacWrites = 0;

    constructor(readonly sampleRate = 48000, private readonly timing: Timing = NTSC,
        private readonly mixExpansion?: (samples: Float32Array, first: number, rate: number) => void) {
        if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 384000) {
            throw new RangeError("Invalid audio sample rate");
        }
        this.queue = new Float32Array(sampleRate * 2);
    }

    resetFM(tick: number): void {
        this.sync(tick);
        this.fm = new YM2612();
        this.nextFM = tick + FM_TICKS;
    }

    writeFM(port: number, value: number, tick: number): void {
        this.sync(tick);
        this.fmWrites++;
        if (this.fm.write(port, value, tick)) this.dacWrites++;
    }

    writePSG(value: number, tick: number): void {
        this.sync(tick);
        this.psg.sample(tick);
        this.psg.write(value);
        this.psgWrites++;
    }

    status(tick?: number): number {
        if (tick !== undefined) this.sync(tick);
        return this.fm.status(this.time);
    }

    private advanceFM(end: number): void {
        while (this.nextFM <= end) {
            this.fm.sample();
            this.nextFM += FM_TICKS;
        }
    }

    sync(tick: number): void {
        if (tick <= this.time) return;
        while (true) {
            const gap = Math.ceil((this.timing.masterHz - this.phase) / this.sampleRate);
            if (this.time + gap > tick) break;
            this.time += gap;
            this.phase += gap * this.sampleRate - this.timing.masterHz;
            this.advanceFM(this.time);
            const mono = this.psg.sample(this.time) * 0.075;
            this.queue[this.writeIndex++] = this.fm.left * 0.11 + mono;
            this.queue[this.writeIndex++] = this.fm.right * 0.11 + mono;
            if (this.writeIndex === this.queue.length) this.writeIndex = 0;
            this.count = Math.min(this.queue.length, this.count + 2);
            this.frames++;
        }
        this.phase += (tick - this.time) * this.sampleRate;
        this.time = tick;
        this.advanceFM(tick);
        this.fm.timers(tick);
    }

    /** Oldest first, interleaved L/R. If the host falls behind, retain the latest second. */
    drain(): Float32Array {
        const out = this.pending();
        if (this.mixExpansion && out.length) {
            // Both processors have finished this slice. FM writes can arrive earlier.
            this.mixExpansion(out, this.frames - out.length / 2, this.sampleRate);
            for (let i = 0; i < out.length; i++) out[i] = Math.max(-1, Math.min(1, out[i]));
        }
        this.count = 0;
        return out;
    }

    private pending(): Float32Array {
        const out = new Float32Array(this.count);
        const start = this.writeIndex - this.count;
        if (start < 0) out.set(this.queue.subarray(start));
        out.set(this.queue.subarray(Math.max(start, 0), this.writeIndex), Math.max(-start, 0));
        return out;
    }

    syncState(s: State): void {
        this.fm.syncState(s);
        this.psg.syncState(s);
        this.nextFM = s.int(this.nextFM);
        this.phase = s.number(this.phase);
        this.time = s.int(this.time);
        this.frames = s.int(this.frames);
        this.fmWrites = s.int(this.fmWrites);
        this.psgWrites = s.int(this.psgWrites);
        this.dacWrites = s.int(this.dacWrites);
        // Store only undrained samples. The host playback queue is independent.
        const count = s.int(this.count, this.queue.length);
        if (s.loading) {
            this.count = count;
            this.writeIndex = count % this.queue.length;
            s.block(this.queue.subarray(0, count));
        } else s.block(this.pending());
    }
}
