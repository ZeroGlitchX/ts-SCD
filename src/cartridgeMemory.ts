/** Decodes cartridge ROM, mapper registers and board overlays for all three bus masters. */
import { cartridgeBoard } from "./boards.js";
import { hex } from "./bus.js";
import { ROM_WINDOW, type CartridgeInfo } from "./cartridge.js";
import type { BootMemory, ReadKind, ReadMaster, WriteMaster } from "./memory.js";
import type { State } from "./state.js";

export class CartridgeMemory implements BootMemory {
    private readonly rom: Uint8Array;
    private readonly board;

    constructor(info: CartridgeInfo, rom: Uint8Array) {
        // Only the mapper can see physical pages beyond the CPU window.
        this.board = cartridgeBoard(info, rom);
        this.rom = rom.subarray(0, ROM_WINDOW);
    }

    get battery() { return this.board?.battery; }

    private byte(address: number, mirror: boolean): number | undefined {
        if (this.board?.readsMemory(address)) return this.board.read(address);
        if (address < this.rom.length) return this.rom[address];
        // Preserve the CPU's power-of-two mirrors. DMA and Z80 reads outside the chip float.
        if (mirror && address < ROM_WINDOW && !(this.rom.length & (this.rom.length - 1))) {
            return this.rom[address & (this.rom.length - 1)];
        }
        return undefined;
    }

    private mapped(address: number, width: 8 | 16, mirror: boolean): number | undefined {
        const first = this.byte(address, mirror);
        if (first === undefined || width === 8) return first;
        const second = this.byte(address + 1, mirror);
        return second === undefined ? undefined : (first << 8) | second;
    }

    peek(address: number, width: 8 | 16): number | undefined {
        return this.mapped(address, width, true);
    }

    read(address: number, width: 8 | 16, master: ReadMaster, _tick: number, kind: ReadKind): number | undefined {
        // A branch at the last ROM word may discard a speculative fetch past the chip.
        if (master === "m68k" && kind === "fetch" && address === this.rom.length) return 0xffff;
        const value = this.mapped(address, width, master === "m68k");
        if (value !== undefined && master === "m68k") this.board?.acknowledgeRead?.(address);
        return value;
    }

    write(address: number, width: 8 | 16, value: number, master: WriteMaster, _tick: number): boolean {
        if (this.board?.write(address, value, width === 16)) return true;
        if (address >= this.rom.length) return false;
        // ROM accepts a CPU bus cycle but never changes. Diagnose direct host edits.
        if (master === "host") throw new Error(`Write to read-only ROM at ${hex(address, 6)}`);
        return true;
    }

    sync(tick: number): void { this.board?.sync?.(tick); }
    delayDMA(address: number): boolean { return this.board?.delayDMA?.(address) ?? false; }
    reset(): void { this.board?.reset?.(); }
    syncState(state: State): void { this.board?.syncState?.(state); }
}
