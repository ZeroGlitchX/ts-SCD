/** Maps the CD boot ROM and the main CPU windows into the expansion hardware. */
import type { State } from "../state.js";
import type { Instruction } from "../m68k.js";
import type { Disc } from "./disc.js";
import type { BootMemory, ReadMaster, WriteMaster } from "../memory.js";
import { NTSC, type Timing } from "../region.js";
import { Gate, load, store, type CdEvent, type Width } from "./gate.js";
import { SubBus } from "./subBus.js";

const floating = (width: Width) => width === 8 ? 0xff : 0xffff;

export class CdBootMemory implements BootMemory {
    private readonly rom: DataView;
    private readonly gate: Gate;
    readonly sub: SubBus;

    constructor(rom: Uint8Array, readonly timing: Timing = NTSC, trace?: (event: CdEvent) => void,
        private readonly holdSub = false, subTrace?: (event: Instruction) => void, readonly model: 1 | 2 = 1) {
        this.gate = new Gate(trace, model === 1);
        this.sub = new SubBus(this.gate, timing.masterHz, subTrace);
        this.rom = new DataView(rom.buffer, rom.byteOffset, rom.byteLength);
    }

    delayDMA(address: number) { return address >= 0x200000 && address < 0x400000; }
    sync(tick: number) { if (!this.holdSub) this.sub.sync(tick); }
    audioReady() { return this.gate.audioReady(); }
    mixAudio(samples: Float32Array, first: number, rate: number) {
        this.gate.mixAudio(samples, first, rate);
    }
    insert(disc: Disc) {
        const region = disc.header.region;
        if (region && region !== this.timing.territory) {
            throw new Error(`Disc region ${region} does not match the ${this.timing.territory} BIOS. Load a matching BIOS.`);
        }
        this.gate.insert(disc);
    }
    get reading() { return this.gate.reading; }
    get media() { return this.gate.media; }
    get trayOpen() { return this.gate.trayOpen; }
    setTray(open: boolean) { this.gate.setTray(open); }
    get bank() { return this.gate.bank; }
    get subReset() { return this.gate.reset; }
    get busGranted() { return this.gate.mainProgram; }

    peek(address: number, width: Width): number | undefined {
        const g = this.gate;
        if (address < 0x200000) {
            const offset = address & 0x1ffff;
            if (address & 0x20000) {
                return g.mainProgram ? load(g.program, g.bank * 0x20000 + offset, width) : floating(width);
            }
            // The gate array drives $FFFF:vector on the bus. Leave the firmware bytes untouched.
            if ((offset & ~3) === 0x70) {
                const word = offset & 2 ? g.hint : 0xffff;
                return width === 16 ? word : (offset & 1 ? word & 255 : word >>> 8);
            }
            return load(this.rom, offset, width);
        }
        if (address < 0x400000) return g.words.main(address, width);
        if (address < 0x800000) return floating(width); // Empty cartridge slot during CD boot.
        if ((address >>> 8) === 0xa120 && (address & 0x3f) < 0x30) return g.read(address & 0x3f, width);
        return undefined;
    }

    read(address: number, width: Width, master: ReadMaster, tick: number) {
        if (master === "z80") this.sync(tick);
        if (width === 16 && (address & 0xffff3f) === 0xa12008) return this.gate.host(false);
        return this.peek(address, width);
    }

    write(address: number, width: Width, value: number, master: WriteMaster, tick: number): boolean {
        if (master === "z80") this.sync(tick);
        const g = this.gate;
        if (address < 0x200000) {
            if ((address & 0x20000) && g.mainProgram) {
                store(g.program, g.bank * 0x20000 + (address & 0x1ffff), width, value);
            }
        } else if (address < 0x400000) {
            g.words.main(address, width, value);
        } else if (address < 0x800000) {
            return true; // No cartridge installed.
        } else if ((address >>> 8) === 0xa120 && (address & 0x3f) < 0x30) {
            g.write(address & 0x3f, width, value, false, this.sub.boundary);
        } else return false;
        return true;
    }

    syncState(s: State): void {
        this.gate.syncState(s);
        this.sub.syncState(s);
    }
}
