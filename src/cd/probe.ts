/** Generates a headerless expansion program to exercise reset and all three memory masters. */
import { Machine } from "../machine.js";
import type { BootMemory, ReadKind, ReadMaster, WriteMaster } from "../memory.js";
import { NTSC, PAL, type Timing } from "../region.js";

interface Cycle {
    master: ReadMaster | WriteMaster;
    access: ReadKind | "write";
    tick: number;
    address: number;
    width: 8 | 16;
    value: number;
}

/** Test hardware only. No Sega firmware, cartridge header or disc data. */
export class ProbeMemory implements BootMemory {
    private readonly data = new DataView(new ArrayBuffer(0x10000));
    readonly cycles: Cycle[] = [];

    constructor() {
        this.data.setUint32(0, 0x00fffe00);
        this.data.setUint32(4, 0x40);
        this.data.setUint16(0x8122, 0x5ca7);
        let pc = 0x40;
        const emit = (...words: number[]) => {
            for (const word of words) {
                this.data.setUint16(pc, word);
                pc += 2;
            }
        };
        emit(0x3039, 0, 0x8122);         // MOVE.W ($8122).L,D0
        emit(0x33c0, 0, 0x8124);         // MOVE.W D0,($8124).L
        emit(0x1239, 0x00a1, 0x0001);    // MOVE.B ($A10001).L,D1
        // One word of memory DMA from $8122 to VRAM zero.
        for (const word of [0x8114, 0x8f02, 0x9301, 0x9400, 0x9591, 0x9640, 0x9700]) {
            emit(0x33fc, word, 0xc0, 4);
        }
        emit(0x23fc, 0x4000, 0x0080, 0xc0, 4);
        emit(0x4e72, 0x2700);            // STOP
    }

    peek(address: number, width: 8 | 16): number | undefined {
        if (address >= this.data.byteLength) return undefined;
        return width === 8 ? this.data.getUint8(address) : this.data.getUint16(address);
    }

    read(address: number, width: 8 | 16, master: ReadMaster, tick: number, access: ReadKind) {
        const value = this.peek(address, width);
        if (value !== undefined) this.cycles.push({ master, access, tick, address, width, value });
        return value;
    }

    write(address: number, width: 8 | 16, value: number, master: WriteMaster, tick: number): boolean {
        if (address < 0x8124 || address >= 0x8128) return false;
        this.cycles.push({ master, access: "write", tick, address, width, value });
        if (width === 8) this.data.setUint8(address, value);
        else this.data.setUint16(address, value);
        return true;
    }
}

export function startProbe(timing: Timing) {
    const memory = new ProbeMemory();
    const machine = new Machine({ source: "expansion", expansionPresent: true, timing, memory });
    // Select bank 1 through the serial latch, then copy the low byte via the Z80 window.
    const sound = machine.bus.sound;
    for (let bit = 0; bit < 9; bit++) sound.write(0x6000, bit === 0 ? 1 : 0);
    const program = [0x3a, 0x23, 0x81, 0x32, 0x27, 0x81, 0x76];
    program.forEach((value, index) => sound.write(index, value));
    sound.reset(false, 0);
    return { machine, memory };
}

export function checkExpansion() {
    return [NTSC, PAL].map(timing => {
        const { machine, memory } = startProbe(timing);
        machine.runTicks(12000);
        const { bus, cpu, vdp } = machine;
        const result = {
            region: timing.standard,
            version: cpu.d[1],
            m68k: bus.peek16(0x8124),
            z80: bus.peek8(0x8127),
            dma: (vdp.vram[0] << 8) | vdp.vram[1],
            vectors: memory.cycles.filter(c => c.access === "vector").length
        };
        if (!cpu.stopped || !bus.sound.cpu.state.halted || result.vectors !== 4 ||
            result.version !== (timing === NTSC ? 0x80 : 0xc0) ||
            result.m68k !== 0x5ca7 || result.z80 !== 0xa7 || result.dma !== 0x5ca7) {
            throw new Error("Expansion probe failed " + JSON.stringify(result));
        }
        return result;
    });
}
