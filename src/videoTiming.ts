/** Calculates video counters, blanking intervals and memory access slots for each display width. */
import { NTSC, type Timing } from "./region.js";

export const LINE_TICKS = 3420;
export const FRAME_LINES = NTSC.lines;
export const FRAME_TICKS = LINE_TICKS * FRAME_LINES;
export const HEIGHT = 224;
export type Width = 256 | 320;

// Master ticks relative to the horizontal interrupt. See docs/TECHNICAL.md for
// timing references and the approximation used for blanked display slots.
const active32 = [230, 510, 810, 970, 1130, 1450, 1610, 1770, 2090, 2250, 2410, 2730, 2890, 3050, 3350, 3370];
const active40 = [352, 820, 948, 1076, 1332, 1460, 1588, 1844, 1972, 2100, 2356, 2484, 2612, 2868, 2996, 3124, 3364, 3380];

export function slotAfter(tick: number, wide: boolean, blank: boolean, colorDMA = false): number {
    const offset = tick % LINE_TICKS;
    const start = tick - offset;
    if (blank) {
        const count = wide ? (colorDMA ? 198 : 204) : (colorDMA ? 161 : 166);
        const next = Math.floor(offset * count / LINE_TICKS) + 1;
        return start + Math.ceil(next * LINE_TICKS / count);
    }
    const slots = wide ? active40 : active32;
    for (const t of slots) if (t > offset) return start + t;
    return Infinity;
}

export function hBlank(offset: number, wide: boolean): boolean {
    return wide ? offset >= 228 && offset < 872 : offset >= 280 && offset < 860;
}

// During H40 sync the dot clock stretches. Each entry marks the start of
// one H-counter value from E4 to F7. Outside that interval it advances every 16 ticks.
const sync40 = [280, 288, 304, 321, 341, 361, 381, 399, 419, 439, 459, 478, 497, 517, 537, 557, 575, 595, 615, 635];

export function counter(tick: number, wide: boolean, interlace = 0, timing: Timing = NTSC, visible = HEIGHT): number {
    const line = Math.floor(tick / LINE_TICKS) % timing.lines;
    const last = timing.standard === "PAL" ? (visible === 240 ? 0x10a : 0x102) : 0xea;
    let v = line <= last ? line : line - timing.lines;
    if (interlace & 2) {
        if (interlace === 6) v <<= 1;
        // Interlace exposes V8 on V0. Field parity is a separate status bit.
        v = (v & ~1) | ((v >>> 8) & 1);
    }
    const t = tick % LINE_TICKS;
    let h: number;
    if (!wide) {
        h = t < 300 ? 0x85 + Math.floor(t / 20) : (0xe9 + Math.floor((t - 300) / 20)) & 255;
    } else if (t < 280) h = 0xa5 + Math.floor(t / 16);
    else if (t < 652) {
        let i = 0;
        while (t >= sync40[i + 1]) i++;
        h = 0xe4 + i;
    } else h = (0xf8 + Math.floor((t - 652) / 16)) & 255;
    return ((v & 255) << 8) | h;
}
