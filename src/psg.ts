/** Generates the programmable sound generator’s three tone channels and noise output. */
import type { State } from "./state.js";
// Three square waves and the Sega 16-bit noise shifter. One divider step is
// 16 PSG input clocks, or 240 master ticks.
const gain = Float64Array.from({ length: 16 }, (_, i) => i === 15 ? 0 : 10 ** (-i / 10));

export class PSG {
    private latch = 0;
    private period = new Uint16Array(3);
    private count = new Int32Array(4);
    private levels = new Uint8Array(4).fill(15);
    private polarities = new Int8Array(3).fill(1);
    private noise = 0;
    private shift = 0x8000;
    private clock = 0;

    get noiseState() { return this.shift; }

    write(value: number): void {
        if (value & 128) this.latch = (value >>> 4) & 7;
        const index = this.latch >>> 1;
        if (this.latch & 1) this.levels[index] = value & 15;
        else if (index === 3) {
            this.noise = value & 7;
            this.shift = 0x8000;
            this.count[3] = this.noisePeriod();
        } else if (value & 128) this.period[index] = (this.period[index] & 0x3f0) | (value & 15);
        else this.period[index] = (this.period[index] & 15) | ((value & 63) << 4);
    }

    private noisePeriod(): number {
        const mode = this.noise & 3;
        return mode === 3 ? 2 * (this.period[2] || 1) : 32 << mode;
    }

    /** Advance counters even when muted. Integrate the high-frequency channels over the interval. */
    sample(tick: number): number {
        const steps = Math.floor(tick / 240) - this.clock;
        this.clock += steps;
        let sum = 0;
        for (let i = 0; i < 3; i++) {
            const period = this.period[i] || 1;
            let left = steps, area = 0;
            while (left > 0) {
                if (!this.count[i]) {
                    this.polarities[i] *= -1;
                    this.count[i] = period;
                }
                const part = Math.min(this.count[i], left);
                area += part * this.polarities[i];
                this.count[i] -= part;
                left -= part;
            }
            sum += gain[this.levels[i]] * (steps ? area / steps : this.polarities[i]);
        }
        this.count[3] -= steps;
        while (this.count[3] <= 0) {
            this.count[3] += this.noisePeriod();
            const feedback = this.noise & 4 ? this.shift ^ (this.shift >>> 3) : this.shift;
            this.shift = (this.shift >>> 1) | ((feedback & 1) << 15);
        }
        return sum + gain[this.levels[3]] * (this.shift & 1 ? 1 : -1);
    }

    syncState(s: State): void {
        this.latch = s.number(this.latch);
        s.block(this.period);
        s.block(this.count);
        s.block(this.levels);
        s.block(this.polarities);
        this.noise = s.number(this.noise);
        this.shift = s.number(this.shift);
        this.clock = s.number(this.clock);
    }
}
