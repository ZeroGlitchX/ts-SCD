/** Synthesizes six channels of FM audio and models the YM2612 timers, DAC and modulation. */
import type { State } from "./state.js";
// The six-channel OPN2 produces one stereo pair per 144 input clocks.
// This is a sample-domain model. It does not simulate the multiplexed analog output.
export const FM_TICKS = 144 * 7;
const wave = Float64Array.from({ length: 1024 }, (_, i) => Math.sin(2 * Math.PI * i / 1024));
const levels = Float64Array.from({ length: 2048 }, (_, i) => 2 ** (-i / 64));
const lfoSteps = [108, 77, 71, 67, 62, 44, 8, 5];
const vibrato = [0, 3.4, 6.7, 10, 14, 20, 40, 80].map(cents => 2 ** (cents / 1200) - 1);
const tremolo = [0, 8, 32, 126];
const slotOrder = [0, 2, 1, 3];
const specialOrder = [2, 0, 1];

// Attenuation units are 1/8 of a total-level step. Smooth the envelope
// generator's discrete steps over one internal sample at a time.
const rates = Float64Array.from({ length: 64 }, (_, rate) =>
    rate < 2 ? 0 : (4 + (rate & 3)) / 12 * 2 ** ((rate >>> 2) - 12));

class Operator {
    private phase = 0;
    private attenuation = 1023;
    private state: "attack" | "decay" | "sustain" | "release" | "hold" | "off" = "off";
    private keyed = false;
    private multiple = 0.5;
    private detune = 0;
    private level = 0;
    private attack = 0;
    private decay = 0;
    private sustain = 0;
    private release = 2;
    private threshold = 0;
    private scale = 3;
    private am = false;
    private ssg = 0;
    private inverted = false;

    set(group: number, value: number): void {
        switch (group) {
            case 3:
                this.multiple = (value & 15) || 0.5;
                this.detune = ((value >>> 4) & 3) * (value & 64 ? -1 : 1);
                break;
            case 4: this.level = (value & 127) * 8; break;
            case 5: this.scale = 3 - (value >>> 6); this.attack = (value & 31) * 2; break;
            case 6: this.am = !!(value & 128); this.decay = (value & 31) * 2; break;
            case 7: this.sustain = (value & 31) * 2; break;
            case 8:
                this.threshold = (value >>> 4) === 15 ? 992 : (value >>> 4) * 32;
                this.release = (value & 15) * 4 + 2;
                break;
            case 9: this.ssg = value & 15; break;
        }
    }

    key(on: boolean): void {
        if (this.keyed === on) return;
        this.keyed = on;
        if (on) {
            this.phase = 0;
            this.inverted = (this.ssg & 12) === 12;
            this.state = "attack";
        } else {
            if (this.inverted) this.attenuation = Math.max(0, 512 - this.attenuation);
            this.inverted = false;
            this.state = "release";
        }
    }

    output(pitch: number, input: number, pm: number, am: number): number {
        if (this.state === "off") return 0;
        const block = pitch >>> 11, fnum = pitch & 2047;
        const key = (block << 2) | (fnum >>> 9);
        const adjust = key >>> this.scale;
        if (this.state === "attack") {
            const r = this.attack ? Math.min(63, this.attack + adjust) : 0;
            this.attenuation -= (this.attenuation + 1) * rates[r] / 16;
            if (this.attenuation <= 0 || r >= 62) {
                this.attenuation = 0;
                this.state = this.threshold ? "decay" : "sustain";
            }
        } else if (this.state !== "hold") {
            const rate = this.state === "release" ? this.release :
                this.state === "decay" ? this.decay : this.sustain;
            const ssg = this.keyed && (this.ssg & 8);
            if (rate) this.attenuation += rates[Math.min(63, rate + adjust)] * (ssg ? 4 : 1);
            if (this.state === "decay" && this.attenuation >= this.threshold) this.state = "sustain";
            if (ssg && this.attenuation >= 512) {
                if (this.ssg & 2) this.inverted = !this.inverted;
                if (this.ssg & 1) {
                    this.attenuation = this.inverted ? 0 : 1023;
                    this.inverted = false;
                    this.state = "hold";
                } else {
                    this.attenuation = 0;
                    if (!(this.ssg & 2)) this.phase = 0;
                }
            } else if (this.attenuation >= 1023) {
                this.state = "off";
                this.attenuation = 1023;
                return 0;
            }
        }
        const env = this.inverted ? Math.max(0, 512 - this.attenuation) : this.attenuation;
        const volume = levels[Math.min(2047, env + this.level + (this.am ? am : 0)) | 0];
        const step = ((fnum << block) * 0.5 * pm + this.detune * (1 + (key >>> 2))) * this.multiple;
        const index = Math.floor(this.phase / 1024 + 512 * input) & 1023;
        this.phase = (this.phase + step + 1048576) % 1048576;
        return wave[index] * volume;
    }

    syncState(s: State): void {
        this.phase = s.number(this.phase);
        this.attenuation = s.number(this.attenuation);
        this.keyed = s.flag(this.keyed);
        this.multiple = s.number(this.multiple);
        this.detune = s.number(this.detune);
        this.level = s.number(this.level);
        this.attack = s.number(this.attack);
        this.decay = s.number(this.decay);
        this.sustain = s.number(this.sustain);
        this.release = s.number(this.release);
        this.threshold = s.number(this.threshold);
        this.scale = s.number(this.scale);
        this.am = s.flag(this.am);
        this.ssg = s.number(this.ssg);
        this.inverted = s.flag(this.inverted);
        this.state = s.choice(this.state, ["attack", "decay", "sustain", "release", "hold", "off"]);
    }
}

class Channel {
    readonly ops = [new Operator(), new Operator(), new Operator(), new Operator()];
    pan = 0xc0;
    pitch = 0;
    algorithm = 0;
    feedback = 0;
    private previous = 0;
    private older = 0;

    sample(lfo: number, amplitude: number, special?: Uint16Array): number {
        const pm = 1 + lfo * vibrato[this.pan & 7];
        const am = amplitude * tremolo[(this.pan >>> 4) & 3];
        const ops = this.ops;
        const p = this.pitch;
        const first = ops[0].output(special?.[0] ?? p, (this.previous + this.older) * this.feedback, pm, am);
        this.older = this.previous;
        this.previous = first;
        const alg = this.algorithm;
        const second = ops[1].output(special?.[1] ?? p, alg === 1 || alg === 2 || alg === 7 ? 0 : first, pm, am);
        const third = ops[2].output(special?.[2] ?? p,
            alg === 1 ? first + second : alg < 3 ? second : alg === 5 ? first : 0, pm, am);
        const fourth = ops[3].output(p,
            alg === 2 ? first + third : alg === 3 ? second + third : alg < 5 ? third : alg === 5 ? first : 0, pm, am);
        const mix = fourth + (alg >= 4 ? second : 0) + (alg >= 5 ? third : 0) + (alg === 7 ? first : 0);
        return Math.max(-1, Math.min(1, mix));
    }

    syncState(s: State): void {
        this.pan = s.number(this.pan);
        this.pitch = s.number(this.pitch);
        this.algorithm = s.number(this.algorithm);
        this.feedback = s.number(this.feedback);
        this.previous = s.number(this.previous);
        this.older = s.number(this.older);
        for (const operator of this.ops) operator.syncState(s);
    }
}

export class YM2612 {
    private readonly channels = Array.from({ length: 6 }, () => new Channel());
    private readonly special = new Uint16Array(3);
    private readonly address = [0, 0];
    private high = 0;
    private specialHigh = 0;
    private timerA = 0;
    private timerB = 0;
    private nextA = Infinity;
    private nextB = Infinity;
    private mode = 0;
    private flags = 0;
    private busyUntil = 0;
    private lfo = 0;
    private lfoCounter = 0;
    private dac = 0;
    private dacOn = false;
    left = 0;
    right = 0;

    status(tick: number): number { return this.flags | (tick < this.busyUntil ? 128 : 0); }

    timers(tick: number): void {
        if (tick >= this.nextA) {
            const period = (1024 - this.timerA) * FM_TICKS;
            this.nextA += (1 + Math.floor((tick - this.nextA) / period)) * period;
            if (this.mode & 4) this.flags |= 1;
        }
        if (tick >= this.nextB) {
            const period = (256 - this.timerB) * 16 * FM_TICKS;
            this.nextB += (1 + Math.floor((tick - this.nextB) / period)) * period;
            if (this.mode & 8) this.flags |= 2;
        }
    }

    private control(value: number, tick: number): void {
        this.flags &= ~((value >>> 4) & 3);
        if (!(value & 1)) this.nextA = Infinity;
        else if (!(this.mode & 1)) this.nextA = tick + (1024 - this.timerA) * FM_TICKS;
        if (!(value & 2)) this.nextB = Infinity;
        else if (!(this.mode & 2)) this.nextB = tick + (256 - this.timerB) * 16 * FM_TICKS;
        this.mode = value;
    }

    /** Returns true for a DAC sample write, including a write while the DAC is disabled. */
    write(port: number, value: number, tick: number): boolean {
        const bank = port >>> 1;
        if (!(port & 1)) {
            this.address[bank] = value;
            return false;
        }
        this.busyUntil = tick + 32 * 6 * 7;
        const reg = this.address[bank];
        if (reg < 0x30) {
            if (bank) return false;
            switch (reg) {
                case 0x22:
                    this.lfo = value;
                    if (!(value & 8)) this.lfoCounter = 0;
                    break;
                case 0x24: this.timerA = (value << 2) | (this.timerA & 3); break;
                case 0x25: this.timerA = (this.timerA & ~3) | (value & 3); break;
                case 0x26: this.timerB = value; break;
                case 0x27: this.control(value, tick); break;
                case 0x28: {
                    if ((value & 3) === 3) break;
                    const channel = this.channels[(value & 3) + (value & 4 ? 3 : 0)];
                    for (let i = 0; i < 4; i++) channel.ops[i].key(!!(value & (16 << i)));
                    break;
                }
                case 0x2a: this.dac = (value - 128) / 128; return true;
                case 0x2b: this.dacOn = !!(value & 128); break;
            }
            return false;
        }
        const index = reg & 3;
        if (index === 3) return false;
        const ch = this.channels[index + bank * 3];
        if (reg < 0xa0) ch.ops[slotOrder[(reg >>> 2) & 3]].set(reg >>> 4, value);
        else switch (reg & 0xfc) {
            case 0xa4: this.high = value & 63; break;
            case 0xa0: ch.pitch = (this.high << 8) | value; break;
            case 0xac: if (!bank) this.specialHigh = value & 63; break;
            case 0xa8: if (!bank) this.special[specialOrder[index]] = (this.specialHigh << 8) | value; break;
            case 0xb0:
                ch.algorithm = value & 7;
                ch.feedback = value & 56 ? 2 ** (((value >>> 3) & 7) - 8) : 0;
                break;
            case 0xb4: ch.pan = value; break;
        }
        return false;
    }

    sample(): void {
        let pm = 0, am = 0;
        if (this.lfo & 8) {
            const phase = Math.floor(this.lfoCounter++ / lfoSteps[this.lfo & 7]) & 127;
            am = Math.abs(phase - 64) / 64;
            pm = Math.abs(((phase + 32) & 127) - 64) / 32 - 1;
        }
        this.left = this.right = 0;
        for (let i = 0; i < 6; i++) {
            const channel = this.channels[i];
            const fm = channel.sample(pm, am, i === 2 && (this.mode & 192) ? this.special : undefined);
            const sample = i === 5 && this.dacOn ? this.dac : fm;
            if (channel.pan & 128) this.left += sample;
            if (channel.pan & 64) this.right += sample;
        }
    }

    syncState(s: State): void {
        s.block(this.special);
        this.address[0] = s.number(this.address[0]);
        this.address[1] = s.number(this.address[1]);
        this.high = s.number(this.high);
        this.specialHigh = s.number(this.specialHigh);
        this.timerA = s.number(this.timerA);
        this.timerB = s.number(this.timerB);
        this.mode = s.number(this.mode);
        this.flags = s.number(this.flags);
        this.busyUntil = s.number(this.busyUntil);
        this.lfo = s.number(this.lfo);
        this.lfoCounter = s.number(this.lfoCounter);
        this.dac = s.number(this.dac);
        this.dacOn = s.flag(this.dacOn);
        this.left = s.number(this.left);
        this.right = s.number(this.right);
        this.nextA = s.optional(this.nextA === Infinity ? undefined : this.nextA) ?? Infinity;
        this.nextB = s.optional(this.nextB === Infinity ? undefined : this.nextB) ?? Infinity;
        for (const channel of this.channels) channel.syncState(s);
    }
}
