/** Decodes Mode 1 sectors into CDC buffer RAM and clocks host or DMA transfers out of it. */
import type { State } from "../state.js";
const DECODE = 0x20, COMPLETE = 0x40, TRANSFER = 0x0a;
const bcd = (value: number) => (Math.floor(value / 10) << 4) | value % 10;
type Write = (destination: number, address: number, word: number) => boolean;

export class Cdc {
    private readonly ring = new Uint8Array(16384);
    private readonly header = new Uint8Array(4);
    private flags = 0xff;
    private enable = 0;
    private ctrl = 0;
    private format = 0;
    private invalid = 128;
    private count = 0;
    private source = 0;
    private block = 0;
    private writeAddress = 0;
    private active = false;
    private irq = false;
    deadline = Infinity;

    constructor(private readonly regs: DataView, private readonly raise: () => void) {}

    reset() {
        this.active = this.irq = false;
        this.deadline = Infinity;
        this.flags = 255;
        this.enable = this.ctrl = this.format = 0;
        this.invalid = 128;
        this.count = this.source = this.block = this.writeAddress = 0;
        this.header.set([0, 0, 0, 1]);
        this.regs.setUint8(5, 0);
        this.regs.setUint8(4, this.mode & 7);
        this.regs.setUint16(8, 0xffff);
        this.ring.fill(0);
    }

    private get mode() { return this.regs.getUint8(4); }

    private interrupt() {
        const line = !!(~this.flags & this.enable & (DECODE | COMPLETE));
        if (line && !this.irq) this.raise();
        this.irq = line;
    }

    decode(lba: number, payload?: Uint8Array) {
        if (!(this.ctrl & 128)) return;
        const time = lba + 150;
        if (payload || lba < 0) this.header.set([bcd(Math.floor(time / 4500)), bcd(Math.floor(time / 75) % 60), bcd(time % 75), 1]);
        else this.header.fill(0);
        if (this.ctrl & 4) {
            this.block = (this.block + 2352) & 65535;
            this.writeAddress = (this.writeAddress + 2352) & 65535;
            for (let i = 0; i < 4; i++) this.ring[(this.block + i) & 16383] = this.header[i];
            for (let i = 0; i < 2048; i++) this.ring[(this.block + 4 + i) & 16383] = payload?.[i] ?? 0;
        }
        this.invalid = 0;
        this.flags |= DECODE;
        this.interrupt();
        this.flags &= ~DECODE;
        this.interrupt();
    }

    port(clock: number, input?: number): number {
        const index = this.regs.getUint8(5) & 15;
        if (index) this.regs.setUint8(5, (index + 1) & 15);
        if (input === undefined) {
            switch (index) {
                case 1: return this.flags;
                case 2: return this.count & 255;
                case 3: return this.count >>> 8;
                case 4: case 5: case 6: case 7: return this.format & 1 ? 0 : this.header[index - 4];
                case 8: return this.block & 255;
                case 9: return this.block >>> 8;
                case 10: return this.writeAddress & 255;
                case 11: return this.writeAddress >>> 8;
                case 12: return this.ctrl & 128;
                case 13: return 0;
                case 14: return this.format & (this.ctrl & 16 ? 8 : 12);
                case 15: {
                    const value = this.invalid;
                    this.invalid = 128;
                    this.flags |= DECODE;
                    this.interrupt();
                    return value;
                }
                default: return 255;
            }
        }
        const byte = input & 255;
        switch (index) {
            case 1:
                this.enable = byte;
                if (!(byte & 2)) {
                    this.active = false;
                    this.deadline = Infinity;
                    this.flags |= TRANSFER;
                    this.regs.setUint8(4, this.mode & ~64);
                }
                break;
            case 2: this.count = (this.count & 0xf00) | byte; break;
            case 3: this.count = (this.count & 255) | ((byte & 15) << 8); break;
            case 4: this.source = (this.source & 0xff00) | byte; break;
            case 5: this.source = (this.source & 255) | (byte << 8); break;
            case 6:
                if (this.enable & 2) {
                    this.active = true;
                    this.flags &= ~TRANSFER;
                    this.destination(this.mode, clock);
                }
                break;
            case 7: this.flags |= COMPLETE; break;
            case 8: this.writeAddress = (this.writeAddress & 0xff00) | byte; break;
            case 9: this.writeAddress = (this.writeAddress & 255) | (byte << 8); break;
            case 10:
                this.ctrl = byte;
                if (!(byte & 128)) this.flags |= DECODE;
                break;
            case 11: this.format = byte; break;
            case 12: this.block = (this.block & 0xff00) | byte; break;
            case 13: this.block = (this.block & 255) | (byte << 8); break;
            case 15: this.reset(); break;
        }
        this.interrupt();
        return 0;
    }

    destination(mode: number, clock: number) {
        mode &= 7;
        this.deadline = Infinity;
        this.regs.setUint8(4, mode);
        if (!this.active) return;
        if (mode === 2 || mode === 3) this.prefetch();
        else if (mode === 4 || mode === 5 || mode === 7) this.deadline = clock + 128;
    }

    private word() {
        const at = this.source & 0x3ffe;
        return (this.ring[at] << 8) | this.ring[at + 1];
    }

    private consume() {
        this.source = (this.source + 2) & 65535;
        this.count -= 2;
        if (this.count >= 0) return;
        this.active = false;
        this.count = 0xffff;
        this.flags = (this.flags | TRANSFER) & ~COMPLETE;
        this.regs.setUint8(4, this.mode | 128);
        this.interrupt();
    }

    private prefetch() {
        this.regs.setUint16(8, this.word());
        this.regs.setUint8(4, this.mode | 64);
        this.consume();
    }

    host(sub: boolean) {
        const word = this.regs.getUint16(8);
        if ((this.mode & 0x47) === (sub ? 0x43 : 0x42)) {
            if (this.active) this.prefetch();
            else this.regs.setUint8(4, this.mode & ~64);
        }
        return word;
    }

    // Four words per burst. A missing RAM grant retries without consuming the source.
    advance(write: Write) {
        const unit = this.regs.getUint16(10);
        const mode = this.mode;
        const unitBytes = mode === 4 ? 4 : 8;
        const address = unit * unitBytes;
        let bytes = 0;
        while (this.active && bytes < 8) {
            if (!write(mode, address + bytes, this.word())) break;
            this.consume();
            bytes += 2;
        }
        if (bytes) this.regs.setUint16(10, unit + Math.floor(bytes / unitBytes));
        this.deadline = this.active ? this.deadline + 128 : Infinity;
    }

    syncState(s: State): void {
        s.block(this.ring);
        s.block(this.header);
        this.flags = s.int(this.flags, 255);
        this.enable = s.int(this.enable, 255);
        this.ctrl = s.int(this.ctrl, 255);
        this.format = s.int(this.format, 255);
        this.invalid = s.int(this.invalid, 128);
        this.count = s.int(this.count, 65535);
        this.source = s.int(this.source, 65535);
        this.block = s.int(this.block, 65535);
        this.writeAddress = s.int(this.writeAddress, 65535);
        this.active = s.flag(this.active);
        this.irq = s.flag(this.irq);
        this.deadline = s.deadline(this.deadline);
        if (this.deadline !== Infinity && (!this.active || ![4, 5, 7].includes(this.mode))) {
            throw new Error("Invalid CDC transfer");
        }
    }
}
