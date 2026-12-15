/** Shares a single Word RAM store between the 2M window and both 1M banks, including cell and dot access. */
import type { State } from "../state.js";
type Width = 8 | 16;

// The five column-major cell regions contain strips 256, 128, 64, 32 and 32 lines high.
function cellOffset(address: number): number {
    const base = address < 0x10000 ? 0 : address < 0x18000 ? 0x10000 :
        address < 0x1c000 ? 0x18000 : address < 0x1e000 ? 0x1c000 : 0x1e000;
    const height = base === 0 ? 256 : base === 0x10000 ? 128 : base === 0x18000 ? 64 : 32;
    const line = (address - base) >>> 2;
    return base + (line % height) * 256 + Math.floor(line / height) * 4 + (address & 3);
}

// The two physical banks alternate every word in the 2M address space.
function physical(offset: number, bank: number): number {
    return ((offset & 0x1fffe) << 1) | (bank << 1) | (offset & 1);
}

export class WordRam {
    private readonly data = new DataView(new ArrayBuffer(0x40000));
    private mode = 1;
    private assignedToSub = false;

    get mainMode() { return this.mode & 7; }
    get subMode() { return this.mode; }
    get split() { return !!(this.mode & 4); }
    get subBlocked() { return !this.split && !!(this.mode & 1); }

    mainSelect(value: number): void {
        if (value & 2) {
            this.assignedToSub = true;
            if (!this.split) this.mode = (this.mode & 0x18) | 2;
        } else if (this.split) {
            this.mode |= 2; // DMNA written low requests a swap. RET completes it.
        }
    }

    subSelect(value: number): void {
        const old = this.mode;
        if (value & 4) {
            const swap = (value ^ old) & 5;
            this.mode = (value & 0x1d) | (swap ? 0 : old & 2);
        } else {
            if (value & 1) this.assignedToSub = false;
            this.mode = (value & 0x18) | (this.assignedToSub ? 2 : 1);
        }
    }

    private linear(offset: number, width: Width, value?: number) {
        if (value === undefined) return width === 8 ? this.data.getUint8(offset) : this.data.getUint16(offset);
        if (width === 8) this.data.setUint8(offset, value);
        else this.data.setUint16(offset, value);
        return 0;
    }

    main(address: number, width: Width, value?: number): number {
        if (this.split) {
            const offset = address & 0x1ffff;
            return this.linear(physical(address & 0x20000 ? cellOffset(offset) : offset, this.mode & 1), width, value);
        }
        if (!this.subBlocked) return width === 8 ? 0xff : 0xffff;
        return this.linear(address & 0x3ffff, width, value);
    }

    sub(address: number, width: Width, value?: number): number {
        if (this.subBlocked) return width === 8 ? 0xff : 0xffff;
        if (!this.split) return this.linear(address & 0x3ffff, width, value);
        const bank = 1 - (this.mode & 1);
        if (address >= 0xc0000) return this.linear(physical(address, bank), width, value);
        const index = physical(address >>> 1, bank);
        const pixels = this.data.getUint8(index);
        const left = pixels >>> 4, right = pixels & 15;
        if (value === undefined) return width === 16 ? (left << 8) | right : address & 1 ? right : left;
        const high = width === 16 ? value >>> 8 : address & 1 ? left : value;
        const low = width === 16 || (address & 1) ? value : right;
        this.data.setUint8(index, this.pixel(left, high & 15) * 16 + this.pixel(right, low & 15));
        return 0;
    }

    /** Stamp coordinates address four-bit dots in the unsplit physical store. */
    word(address: number) { return this.data.getUint16(address & 0x3fffe); }
    dot(index: number) {
        return (this.data.getUint8((index >>> 1) & 0x3ffff) >>> (index & 1 ? 0 : 4)) & 15;
    }
    draw(index: number, color: number) {
        const offset = (index >>> 1) & 0x3ffff;
        const shift = index & 1 ? 0 : 4;
        const next = this.pixel(this.dot(index), color);
        this.data.setUint8(offset, (this.data.getUint8(offset) & ~(15 << shift)) | (next << shift));
    }

    private pixel(old: number, next: number): number {
        switch (this.mode >>> 3) {
            case 0: return next;
            case 1: return old || next;
            case 2: return next || old;
            default: return old;
        }
    }

    syncState(s: State): void {
        s.block(this.data);
        this.mode = s.int(this.mode, 31);
        this.assignedToSub = s.flag(this.assignedToSub);
    }
}
