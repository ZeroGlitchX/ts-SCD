/** Emulates the console version register, controller handshakes and serial port latches. */
import type { State } from "./state.js";
import { NTSC, type Timing } from "./region.js";

export type Button = "up" | "down" | "left" | "right" | "a" | "b" | "c" | "start" | "x" | "y" | "z" | "mode";
export type Pad = Partial<Record<Button, boolean>>;

/** Parallel ports. Data bit 7 is latched, bits 6..0 have individual directions. */
export class IO {
    private readonly pads: (Pad | null)[] = [{}, null, null];
    private readonly data = new Uint8Array(3);
    private readonly direction = new Uint8Array(3);

    // Three idle serial ports. Preserve TX and control latches with no peer attached.
    private readonly serial = new Uint8Array(9);

    private readonly extended = [false, false];
    private readonly pulses = [0, 0];
    private readonly expires = [0, 0];

    private readonly timeout: number;
    constructor(private readonly timing: Timing = NTSC, private readonly expansionPresent = false) {
        // The pad resets after about 1.5 ms without a rising TH edge.
        this.timeout = Math.ceil(timing.masterHz * 0.0015);
    }

    setSixButton(port: 1 | 2, enabled: boolean): void {
        const index = port - 1;
        if (this.extended[index] !== enabled) {
            this.extended[index] = enabled;
            this.pulses[index] = 0;
        }
    }

    reset(): void {
        this.pulses.fill(0);
        this.serial.fill(0);
        this.data.fill(0);
        this.direction.fill(0);
    }

    setPad(port: 1 | 2, state: Pad | null): void {
        if (!state) this.pulses[port - 1] = 0;
        this.pads[port - 1] = state && { ...state };
    }

    read(reg: number, tick = 0): number {
        // Bit 7 selects export hardware. The expansion detect line is active low.
        if (!reg) return (this.timing.territory === "JP" ? 0 : 0x80) |
            (this.timing.standard === "PAL" ? 0x40 : 0) | (this.expansionPresent ? 0 : 0x20);
        if (reg >= 7) return this.serial[reg - 7];
        if (reg >= 4) return this.direction[reg - 4];
        const index = reg - 1;
        const pad = this.pads[index];
        const output = this.direction[index] | 0x80;
        const latch = this.data[index];
        const high = !(output & 64) || !!(latch & 64);
        let low = 0;
        if (pad) {
            const phase = this.extended[index] && tick < this.expires[index] ? this.pulses[index] : 0;
            // All inputs are active low. The third low and fourth low identify the pad.
            if (phase === 3 && high) {
                low = (pad.z ? 1 : 0) | (pad.y ? 2 : 0) | (pad.x ? 4 : 0) | (pad.mode ? 8 : 0);
            } else if (!high && phase >= 2 && phase <= 3) {
                low = phase === 2 ? 15 : 0;
            } else {
                low = (pad.up ? 1 : 0) | (pad.down ? 2 : 0) | (high ?
                    (pad.left ? 4 : 0) | (pad.right ? 8 : 0) : 12);
            }
            low |= high ?
                (pad.b ? 16 : 0) | (pad.c ? 32 : 0) :
                (pad.a ? 16 : 0) | (pad.start ? 32 : 0);
        }
        return (latch & output) | (~low & ~output & 0x7f);
    }

    write(reg: number, value: number, tick = 0): void {
        if (reg >= 7) {
            const index = reg - 7;
            if (index % 3 === 0) this.serial[index] = value;
            if (index % 3 === 2) this.serial[index] = value & 0xf8;
        } else if (reg >= 4) this.direction[reg - 4] = value;
        else if (reg) {
            const index = reg - 1;
            if (this.extended[index] && this.pads[index] && (this.direction[index] & 64) &&
                !(this.data[index] & 64) && (value & 64)) {
                const count = tick >= this.expires[index] ? 0 : this.pulses[index];
                this.pulses[index] = Math.min(count + 1, 4);
                this.expires[index] = tick + this.timeout;
            }
            this.data[index] = value;
        }
    }

    syncState(s: State): void {
        s.block(this.data);
        s.block(this.direction);
        s.block(this.serial);
        const keys: Button[] = ["up", "down", "left", "right", "a", "b", "c", "start", "x", "y", "z", "mode"];
        for (let i = 0; i < 3; i++) {
            const pad = this.pads[i];
            if (s.flag(!!pad)) {
                const held: Pad = {};
                for (const key of keys) if (s.flag(!!pad?.[key])) held[key] = true;
                if (s.loading) this.pads[i] = held;
            } else if (s.loading) this.pads[i] = null;
            if (i === 2) break;
            this.extended[i] = s.flag(this.extended[i]);
            this.pulses[i] = s.int(this.pulses[i]);
            this.expires[i] = s.int(this.expires[i]);
        }
    }
}
