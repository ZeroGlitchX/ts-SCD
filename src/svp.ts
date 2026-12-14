/** Connects the Sega Virtua Processor to shared RAM, host messages and programmable memory ports. */
import type { State } from "./state.js";
import type { CartridgeBoard } from "./boards.js";
import { Ssp1601, type SspPorts } from "./ssp1601.js";
import { LINE_TICKS } from "./videoTiming.js";

// Approximate effective throughput, including external memory wait states.
const CYCLES_PER_LINE = 800;
const strides = [0, 1, 2, 4, 8, 16, 32, 128];

/** Sega Virtua Processor. The host addresses bytes and the DSP addresses words. */
export class Svp implements CartridgeBoard, SspPorts {
    private readonly dram = new Uint16Array(0x10000);
    private readonly program = new Uint16Array(0x10000);
    private readonly dsp = new Ssp1601(this.program, this);
    private readonly rom: DataView;
    private message = 0;
    private flags = 0;
    private readonly inputs = new Uint32Array(5);
    private readonly outputs = new Uint32Array(5);
    private control = 0;
    private phase: "address" | "mode" | "bind" = "address";

    constructor(bytes: Uint8Array) {
        this.rom = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
        // Boot directly into cartridge code. The bottom 1K words are writable instruction RAM.
        for (let i = 0x400; i < this.program.length; i++) this.program[i] = this.rom.getUint16(i * 2);
    }

    reset(): void {
        this.dsp.reset();
        this.inputs.fill(0);
        this.outputs.fill(0);
        this.message = this.flags = this.control = 0;
        this.phase = "address";
    }

    sync(tick: number): void {
        this.dsp.runUntil(Math.floor(tick * CYCLES_PER_LINE / LINE_TICKS));
    }

    delayDMA(address: number): boolean { return address < 0x400000; }

    readsMemory(address: number): boolean {
        return (address >= 0x300000 && address < 0x320000) ||
            (address >= 0x390000 && address < 0x3b0000) ||
            (address >= 0xa15000 && address < 0xa15006);
    }

    read(address: number): number {
        let word: number;
        if (address >= 0xa15000) word = address < 0xa15004 ? this.message : this.flags;
        else {
            let index = (address >>> 1) & 0xffff;
            // Two additional read windows transpose cell and row bits within the first 64 KiB.
            if ((address >>> 16) === 0x39) index = (index & 0x7001) | ((index & 0x3e) << 6) | ((index & 0xfc0) >>> 5);
            if ((address >>> 16) === 0x3a) index = (index & 0x7801) | ((index & 0x1e) << 6) | ((index & 0x7e0) >>> 4);
            word = this.dram[index];
        }
        return address & 1 ? word & 255 : word >>> 8;
    }

    acknowledgeRead(address: number): void {
        if ((address & 0xfffffe) === 0xa15004) this.flags &= ~1;
    }

    write(address: number, value: number, word: boolean): boolean {
        if (address >= 0x300000 && address < 0x320000) {
            const i = (address >>> 1) & 0xffff;
            if (word) this.dram[i] = value;
            else if (address & 1) this.dram[i] = (this.dram[i] & 0xff00) | value;
            else this.dram[i] = (this.dram[i] & 255) | (value << 8);
            return true;
        }
        if (word && (address === 0xa15000 || address === 0xa15002)) {
            this.message = value;
            this.flags |= 2;
            return true;
        }
        // Startup writes these two control ports. Their timing effects remain unmodeled.
        return word && (address === 0xa15006 || address === 0xa15008);
    }

    // PMC takes an address and mode. The next port access binds a read or write cursor.
    private configure(data?: number): number {
        const address = this.control & 0xffff;
        if (this.phase === "mode") {
            this.phase = "bind";
            if (data !== undefined) this.control = (data << 16) | address;
            return ((address << 4) & 0xffff) | ((address >>> 4) & 15);
        }
        this.phase = "mode";
        if (data !== undefined) this.control = (this.control & 0xffff0000) | data;
        return address;
    }

    access(port: number, status: number, data?: number): number {
        if (port === 6) return this.configure(data);
        const binding = this.phase === "bind";
        this.phase = "address";
        if (port === 7) return 0;
        const cursor = data === undefined ? this.inputs : this.outputs;
        if (binding) {
            cursor[port] = this.control;
            return 0;
        }
        if (port !== 4 && !(status & 0x60)) {
            if (port === 0) {
                const flags = this.flags;
                this.flags = data ?? (flags & ~2);
                return flags;
            }
            if (port === 3) {
                if (data !== undefined) {
                    this.message = data;
                    this.flags |= 1;
                }
                return this.message;
            }
            return 0;
        }
        return this.transfer(cursor, port, data);
    }

    private transfer(cursor: Uint32Array, port: number, data?: number): number {
        const descriptor = cursor[port];
        const mode = descriptor >>> 16;
        const offset = descriptor & 0xffff;
        const region = mode & 0x3ff;
        let increment = strides[(mode >>> 11) & 7];
        if (mode & 0x8000) increment = -increment;
        if (mode & 0x4000) increment = (offset & 1) ? 31 : 1;
        cursor[port] = descriptor + increment;
        this.control = cursor[port];

        if (region < 16 && data === undefined) return this.rom.getUint16((descriptor & 0xfffff) * 2);
        if (region === 0x1c) {
            if (data !== undefined) this.program[offset & 0x3ff] = data;
            return this.program[offset & 0x3ff];
        }
        if (region !== 0x18) return 0;
        const old = this.dram[offset];
        if (data !== undefined) {
            // In overwrite mode each transparent pixel preserves its destination nibble.
            if (mode & 0x400) {
                for (let mask = 0xf; mask <= 0xf000; mask <<= 4) {
                    if (!(data & mask)) data |= old & mask;
                }
            }
            this.dram[offset] = data;
        }
        return old;
    }

    syncState(s: State): void {
        s.block(this.dram);
        this.dsp.syncState(s);
        this.message = s.number(this.message);
        this.flags = s.number(this.flags);
        s.block(this.inputs);
        s.block(this.outputs);
        this.control = s.number(this.control);
        this.phase = s.choice(this.phase, ["address", "mode", "bind"]);
        s.block(this.program.subarray(0, 0x400)); // Writable IRAM only
    }
}
