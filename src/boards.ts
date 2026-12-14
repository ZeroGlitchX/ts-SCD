/** Selects cartridge hardware and maps banked ROM, parallel save RAM and the empty lock-on slot. */
import type { State } from "./state.js";
import { ROM_WINDOW, type CartridgeInfo } from "./cartridge.js";
import { Svp } from "./svp.js";
import { acclaimBoard } from "./eeprom.js";

/** The main CPU, DMA reader and Z80 bank window share one cartridge decoder. */
export interface CartridgeBoard {
    readonly battery?: Uint8Array;
    syncState?(s: State): void;
    reset?(): void;
    sync?(tick: number): void;
    delayDMA?(address: number): boolean;
    acknowledgeRead?(address: number): void;
    readsMemory(address: number): boolean;
    read(address: number): number;
    write(address: number, value: number, word: boolean): boolean;
}

const controlPort = (address: number, word: boolean) => address === (word ? 0xa130f0 : 0xa130f1);

// Eight 512 KiB slots. Slot zero always contains the vectors and startup code.
class Ssf2Board implements CartridgeBoard {
    private readonly pages = new Uint8Array(8);

    constructor(private readonly rom: Uint8Array) { this.reset(); }

    reset(): void {
        for (let i = 0; i < this.pages.length; i++) this.pages[i] = i;
    }

    readsMemory(address: number): boolean {
        return address >= 0x80000 && address < ROM_WINDOW;
    }

    read(address: number): number {
        const offset = (this.pages[address >>> 19] << 19) | (address & 0x7ffff);
        return this.rom[offset] ?? 0xff;
    }

    write(address: number, value: number, word: boolean): boolean {
        if ((address & 0xfffff0) !== 0xa130f0 || (!word && !(address & 1))) return false;
        const slot = (address >>> 1) & 7;
        if (slot) this.pages[slot] = value & 15;
        return true;
    }

    syncState(s: State): void {
        s.block(this.pages);
        if (this.pages[0] || this.pages.some(page => page > 15)) throw new Error("Invalid ROM mapping");
    }
}

// The top connector of an unpaired lock-on cartridge occupies the upper 2 MiB.
// With no second cartridge inserted it must not mirror the lower ROM.
class EmptyLockOn implements CartridgeBoard {
    readsMemory(address: number) { return address >= 0x200000 && address < ROM_WINDOW; }
    read() { return 0xff; }
    write(address: number, _value: number, word: boolean) {
        return controlPort(address, word) || this.readsMemory(address);
    }
}

class ParallelRam implements CartridgeBoard {
    private readonly bytes: Uint8Array;
    private control: number;

    constructor(private readonly base: number, private readonly limit: number,
        private readonly lane: 0 | 1 | undefined, romSize: number) {
        this.bytes = new Uint8Array((limit - base) >> (lane === undefined ? 0 : 1)).fill(0xff);
        this.control = base >= romSize ? 1 : 0;
    }

    readsMemory(address: number): boolean {
        return !!(this.control & 1) && address >= this.base && address < this.limit;
    }

    private index(address: number): number {
        if (this.lane === undefined) return address - this.base;
        if ((address & 1) !== this.lane) return -1;
        return (address - this.base) >>> 1;
    }

    read(address: number): number {
        return this.bytes[this.index(address)] ?? 0xff;
    }

    write(address: number, value: number, word: boolean): boolean {
        if (controlPort(address, word)) {
            this.control = value & 3; // D0 selects RAM, D1 inhibits writes.
            return true;
        }
        if (address < this.base || address >= this.limit) return false;
        if (this.control === 1) {
            const i = this.index(address);
            if (i >= 0) this.bytes[i] = word ? value >>> 8 : value;
            if (word) {
                const j = this.index(address + 1);
                if (j >= 0) this.bytes[j] = value;
            }
        }
        return true;
    }

    get battery() { return this.bytes; }

    syncState(s: State): void {
        this.control = s.int(this.control, 3);
        s.block(this.bytes);
    }
}

export function cartridgeBoard({ header, sizeBytes, mapper }: CartridgeInfo, rom: Uint8Array): CartridgeBoard | undefined {
    if (mapper === "svp") return new Svp(rom);
    if (mapper === "ssf2") return new Ssf2Board(rom);
    if (!header) return undefined;
    const serial = acclaimBoard(header.product);
    if (serial) return serial;
    if (/\bMK-1563\b/.test(header.product) && sizeBytes === 0x200000) return new EmptyLockOn();

    const ram = header.extraMemory;
    if (!ram) return undefined;
    const { start, end } = ram;
    if (start < 0x200000 || end >= ROM_WINDOW || start > end || end - start >= 0x10000) return undefined;

    // Ignore the battery flag. Only accept a parallel RAM type and matching address pins.
    let lane: 0 | 1 | undefined;
    switch (ram.type | 0x4000) {
        case 0xe020: break; // both lanes
        case 0xf020: lane = 0; break;
        case 0xf820: lane = 1; break;
        default: return undefined;
    }
    if ((start & 1) !== (lane ?? 0) || (end & 1) !== (lane ?? 1)) return undefined;
    return new ParallelRam(start & ~1, (end | 1) + 1, lane, sizeBytes);
}
