/** Connects the expansion 68000 to its local memory, clock, interrupts and shared Word RAM bus. */
import type { State } from "../state.js";
import { hex } from "../bus.js";
import { M68k, type CpuBus, type Instruction } from "../m68k.js";
import { Gate, load, store, SUB_HZ, type Width } from "./gate.js";

const WAIT = new Error("Word RAM transfer pending");

// A fresh internal RAM has 125 available 64-byte blocks. This is the empty
// directory footer written by the US BIOS Format command.
function blankBackup() {
    const memory = new Uint8Array(8192);
    const footer = memory.subarray(-64);
    footer.fill(0x5f, 0, 11);
    footer[15] = 64;
    for (let offset = 17; offset < 24; offset += 2) footer[offset] = memory.length / 64 - 3;
    footer.set(Array.from("SEGA_CD_ROM", c => c.charCodeAt(0)), 32);
    footer[44] = 1;
    footer.set(Array.from("RAM_CARTRIDGE___", c => c.charCodeAt(0)), 48);
    return memory;
}

export class SubBus implements CpuBus {
    readonly cpu: M68k;
    private readonly checkpoint = new M68k(this);
    readonly backup = blankBackup();
    private last = 0;
    private fraction = 0;
    private ready = 0;
    private running = false;
    private blocked = 0;
    private readonly previous: number[] = [];
    private cursor = 0;

    constructor(private readonly gate: Gate, private readonly masterHz: number, trace?: (event: Instruction) => void) {
        this.cpu = new M68k(this, trace);
    }

    get boundary() { return this.waiting ? this.clock : Math.max(this.ready, this.clock); }
    get clock() { return this.gate.clock; }
    get waiting() { return !!this.blocked; }

    /** Carry the exact clock fraction across transfers. A halted CPU cannot accumulate execution credit. */
    sync(tick: number) {
        if (tick <= this.last) return;
        const scaled = (tick - this.last) * SUB_HZ + this.fraction;
        this.last = tick;
        const clocks = Math.floor(scaled / this.masterHz);
        this.fraction = scaled - clocks * this.masterHz;
        const g = this.gate;
        const end = g.clock + clocks;
        if (g.mainProgram) {
            if (g.reset) {
                this.blocked = 0;
                this.previous.length = 0;
            }
            this.ready = Math.max(g.clock, this.ready) + clocks;
            g.advance(end);
            return;
        }
        if (g.needReset) {
            this.blocked = 0;
            this.previous.length = 0;
            this.cpu.reset();
            this.ready = g.clock + 24;
            g.needReset = false;
        }
        while (this.ready < end) {
            g.advance(Math.max(this.ready, g.clock));
            if (g.mainProgram) {
                this.ready = end;
                break;
            }
            if (this.blocked) {
                if (g.words.subBlocked) break;
                g.log("resume", "sub", this.blocked, this.cpu.pc);
                this.blocked = 0;
                this.ready = g.clock;
            } else {
                this.cpu.setIRQ(g.irq);
                if (this.cpu.stopped && g.irq <= ((this.cpu.sr >>> 8) & 7)) {
                    this.ready = Math.min(end, g.nextEvent);
                    continue;
                }
                if (g.words.subBlocked) this.checkpoint.copyRegisters(this.cpu);
            }
            this.cursor = 0;
            this.running = true;
            try {
                this.ready += this.cpu.step();
                this.previous.length = 0;
            } catch (error) {
                if (!(error instanceof Error) || error.cause !== WAIT) {
                    throw new Error("Sub " + (error instanceof Error ? error.message : String(error)) +
                        " · sub clock " + g.clock, { cause: error });
                }
                this.cpu.copyRegisters(this.checkpoint);
                break;
            } finally { this.running = false; }
        }
        g.advance(end);
    }

    acknowledge(level: number) { this.gate.acknowledge(level); }
    read8(address: number) { return this.access(address, 8); }
    read16(address: number) { return this.access(address, 16); }
    write8(address: number, value: number) { this.access(address, 8, value); }
    write16(address: number, value: number) { this.access(address, 16, value); }

    private access(address: number, width: Width, value?: number): number {
        address &= 0xffffff;
        if (width === 16 && (address & 1)) throw new Error("Odd sub-CPU word at " + hex(address, 6));
        const g = this.gate;
        if (g.mainProgram) return width === 8 ? 255 : 65535;
        // On retry, earlier transfers in the same instruction have already happened.
        if (this.running && this.cursor < this.previous.length) return this.previous[this.cursor++];
        const local = address & 0xfffff;
        if (this.running && g.words.subBlocked && local >= 0x80000 && local < 0xc0000) {
            this.blocked = address;
            g.log("stall", "sub", address, this.checkpoint.pc);
            throw WAIT;
        }
        const result = this.transfer(local, width, value);
        if (this.running && g.words.subBlocked) this.previous[this.cursor++] = result;
        return result;
    }

    private transfer(address: number, width: Width, value?: number): number {
        const g = this.gate;
        if (address < 0x80000) {
            if (value === undefined) return load(g.program, address, width);
            if (address >= g.protection * 512) store(g.program, address, width, value);
        } else if (address < 0xe0000) {
            return g.words.sub(address, width, value);
        } else if (address < 0xf0000) {
            const index = (address >>> 1) & 0x1fff;
            if (value === undefined) return width === 16 ? 0xff00 | this.backup[index] : address & 1 ? this.backup[index] : 255;
            if (width === 16 || (address & 1)) this.backup[index] = value;
        } else if (address < 0xf8000) {
            if (width === 8 && !(address & 1)) return 255;
            const port = (address >>> 1) & 0x1fff;
            if (value === undefined) return g.pcm.read(port, g.clock);
            g.pcm.write(port, value, g.clock);
        } else {
            const offset = address & 0x1ff;
            if (value === undefined) return g.read(offset, width, true);
            g.write(offset, width, value, true);
        }
        return 0;
    }

    syncState(s: State): void {
        this.cpu.syncState(s);
        s.block(this.backup);
        this.last = s.int(this.last);
        this.fraction = s.int(this.fraction, this.masterHz - 1);
        this.ready = s.int(this.ready);
        this.blocked = s.int(this.blocked, 0xffffff);
        // A stalled instruction retries from the saved CPU boundary. Keep the
        // earlier bus reads so it cannot acknowledge the same device twice.
        const count = s.int(this.previous.length, 128);
        for (let i = 0; i < count; i++) this.previous[i] = s.int(this.previous[i] ?? 0, 65535);
        if (s.loading && this.blocked) this.checkpoint.copyRegisters(this.cpu);
    }
}
