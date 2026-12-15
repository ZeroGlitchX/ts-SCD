/** Stores the two CD sound sources at their own clock rates until the Genesis mixer drains. */
import type { State } from "../state.js";
export const SUB_HZ = 12_500_000;
export const CD_HZ = 44100;
export const SECTOR_FRAMES = CD_HZ / 75;
const MASK = 65536 - 1;

// More than the mixer's one-second backlog at either native rate.
export class StereoBuffer {
    private readonly samples = new Int16Array((MASK + 1) * 2);
    frames = 0;

    constructor(private readonly hz: number, private readonly divider = 1) {}

    push(left: number, right: number) {
        const i = (this.frames++ & MASK) * 2;
        this.samples[i] = Math.max(-32768, Math.min(32767, left));
        this.samples[i + 1] = Math.max(-32768, Math.min(32767, right));
    }

    // Keep a sample of lookbehind for interpolation. Use the absolute host
    // frame number so a drain never resets phase or needs future samples.
    mix(out: Float32Array, first: number, rate: number, gain: number) {
        const divisor = rate * this.divider;
        const scale = gain / 32768;
        const samples = this.samples;
        for (let i = 0; i < out.length; i += 2) {
            const pos = (first + i / 2) * this.hz / divisor - 1;
            if (pos < 0) continue;
            const frame = Math.floor(pos);
            const fraction = pos - frame;
            const a = ((frame - 1) & MASK) * 2, b = (frame & MASK) * 2;
            const left = frame ? samples[a] : 0, right = frame ? samples[a + 1] : 0;
            out[i] += (left + fraction * (samples[b] - left)) * scale;
            out[i + 1] += (right + fraction * (samples[b + 1] - right)) * scale;
        }
    }

    syncState(s: State, clock: number): void {
        // A pending mixer drain can still interpolate samples produced before the save.
        const end = this.hz === SUB_HZ ? clock / this.divider : clock * (this.hz / 100) / (SUB_HZ / 100);
        this.frames = s.int(this.frames, Math.floor(end));
        s.block(this.samples);
    }
}
