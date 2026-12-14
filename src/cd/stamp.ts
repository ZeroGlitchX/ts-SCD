/** Renders trace-vector lines into column-major tiles in 2M Word RAM for the firmware display. */
import type { WordRam } from "./wordRam.js";

export class StampEngine {
    deadline = Infinity;
    private vector = 0;
    private output = 0;
    private cost = 0;

    constructor(private readonly ram: WordRam, private readonly regs: DataView) {}

    start(base: number, clock: number) {
        this.vector = (base << 2) & 0x3fff8;
        const offset = this.regs.getUint8(0x61) & 63;
        const width = this.regs.getUint16(0x62) & 511;
        this.output = ((this.regs.getUint16(0x5e) << 3) & 0x7ffc0) + offset;
        // Four vector reads, two samples per dot and one packed write per four dots.
        this.cost = 3 * (4 + 2 * width + Math.ceil((width + (offset & 3)) / 4));
        this.deadline = clock + this.cost;
        this.regs.setUint8(0x58, 128);
    }

    private sample(x: number, y: number, flags: number, map: number): number {
        const extent = flags & 4 ? 4096 : 256;
        if (!(flags & 1) && (x >= extent || y >= extent)) return 0;
        x &= extent - 1;
        y &= extent - 1;
        const size = flags & 2 ? 32 : 16;
        const stride = extent / size;
        const entry = Math.floor(y / size) * stride + Math.floor(x / size);
        const tile = this.ram.word(map + entry * 2);
        const stamp = tile & (size === 32 ? 0x7fc : 0x7ff);
        if (!stamp) return 0;
        const mask = size - 1;
        let u = x & mask, v = y & mask;
        if (tile & 0x8000) u ^= mask;
        if (tile & 0x4000) { u ^= mask; v ^= mask; }
        if (tile & 0x2000) [u, v] = [mask - v, u];
        const cell = (u >>> 3) * (size / 8) + (v >>> 3);
        return this.ram.dot(stamp * 256 + cell * 64 + (v & 7) * 8 + (u & 7));
    }

    advance(): boolean {
        this.deadline += this.cost;
        if (this.ram.subBlocked || this.ram.split) return false;
        const remaining = this.regs.getUint8(0x65);
        if (remaining) {
            const flags = this.regs.getUint8(0x59);
            const side = (flags & 4 ? 4096 : 256) / (flags & 2 ? 32 : 16);
            const map = (this.regs.getUint16(0x5a) << 2) & -(2 * side * side);
            const height = (this.regs.getUint8(0x5d) & 31) + 1;
            const width = this.regs.getUint16(0x62) & 511;
            // Start coordinates have three fractional bits, signed increments have eleven.
            let x = this.ram.word(this.vector) << 8;
            let y = this.ram.word(this.vector + 2) << 8;
            const dx = this.ram.word(this.vector + 4) << 16 >> 16;
            const dy = this.ram.word(this.vector + 6) << 16 >> 16;
            let dest = this.output;
            for (let i = 0; i < width; i++, x += dx, y += dy) {
                this.ram.draw(dest, this.sample((x & 0xffffff) >>> 11, (y & 0xffffff) >>> 11, flags, map));
                dest += (dest & 7) === 7 ? height * 64 - 7 : 1;
            }
            this.output += 8;
            this.vector += 8;
            this.regs.setUint8(0x65, remaining - 1);
        }
        if (remaining > 1) return false;
        this.regs.setUint8(0x58, 0);
        this.deadline = Infinity;
        return true;
    }
}
