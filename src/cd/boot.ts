/** Boots the two-CPU Sega CD or isolates the main processor for the original upload diagnostic. */
import type { Transfer } from "../arbiter.js";
import { hex, UnmappedAccess } from "../bus.js";
import { Machine, type Hooks } from "../machine.js";
import type { Instruction } from "../m68k.js";
import { NTSC } from "../region.js";
import { parseBios } from "./bios.js";
import type { CdEvent } from "./gate.js";
import { CdBootMemory } from "./bootMemory.js";

export function bootBios(input: Uint8Array | ArrayBuffer, hooks: Hooks & {
    cdTrace?: (event: CdEvent) => void;
    subTrace?: (event: Instruction) => void;
    holdSub?: boolean;
} = {}) {
    const { rom, info } = parseBios(input);
    const memory = new CdBootMemory(rom, NTSC, hooks.cdTrace, hooks.holdSub, hooks.subTrace);
    const machine = new Machine({ source: "expansion", expansionPresent: true, timing: NTSC, memory }, hooks);
    return { info, machine, memory };
}

const MAX_INSTRUCTIONS = 2_000_000;
const POLL_READS = 32;

type Cycle = Pick<Transfer, "owner" | "access" | "address" | "width" | "tick" | "value"> & { pc: number };
interface BankTrace {
    bank: number;
    bytesWritten: number;
    writes: number;
    firstTick?: number;
    lastTick?: number;
    firstNonzero?: Cycle;
}

export function describeAccess(cycle: Omit<Cycle, "value">): string {
    return `${cycle.owner} PC ${hex(cycle.pc, 6)} · ${cycle.width}-bit ${cycle.access} ${hex(cycle.address, 6)} · tick ${cycle.tick}`;
}

/** Observation only. The poll detector never changes the register value or the CPU clock. */
export class BiosDiagnostic {
    readonly boot;
    readonly reset: Transfer[] = [];
    readonly firstInstructions: Instruction[] = [];
    readonly gateWrites: Cycle[] = [];
    readonly banks: BankTrace[] = Array.from({ length: 4 }, (_, bank) => ({ bank, writes: 0, bytesWritten: 0 }));
    private pc = 0;
    private executed = 0;
    private poll?: Cycle;
    private repeats = 0;
    private wait?: Cycle;

    constructor(input: Uint8Array | ArrayBuffer) {
        this.boot = bootBios(input, {
            holdSub: true, // Preserve the M2 upload diagnostic independently of live CD boot.
            trace: event => {
                if (event.type === "instruction" && this.firstInstructions.length < 8) this.firstInstructions.push(event);
            },
            transferTrace: event => this.observe(event)
        });
    }

    private observe(event: Transfer): void {
        if (this.reset.length < 6) {
            this.reset.push(event); // Four vector words and two prefetches during construction.
            return;
        }
        const { address, access, owner, tick, width, value } = event;
        if (owner !== "m68k" || access === "fetch") return;
        const pc = this.pc;
        if (access === "write" && address < 0x200000 && (address & 0x20000) && this.boot.memory.busGranted) {
            const bank = this.banks[this.boot.memory.bank];
            bank.bytesWritten += width / 8;
            bank.writes++;
            bank.firstTick ??= tick;
            bank.lastTick = tick;
            if (value) bank.firstNonzero ??= { pc, address, access, owner, tick, width, value };
        }
        if ((address >>> 8) !== 0xa120) return;
        if (access === "write") {
            this.poll = undefined;
            if (this.gateWrites.length < 32) this.gateWrites.push({ pc, address, access, owner, tick, width, value });
            return;
        }
        if (access !== "read") return;
        const last = this.poll;
        if (last && last.pc === pc && last.address === address && last.width === width && last.value === value) {
            if (++this.repeats === POLL_READS) this.wait = last;
        } else {
            this.poll = { pc, address, access, owner, tick, width, value };
            this.repeats = 1;
        }
    }

    /** Yield between slices in a browser. Keep pathological inputs bounded in either host. */
    advance(instructions = MAX_INSTRUCTIONS) {
        if (!Number.isSafeInteger(instructions) || instructions < 1) throw new RangeError("Invalid BIOS step budget");
        const { machine, info } = this.boot;
        const limit = Math.min(MAX_INSTRUCTIONS, this.executed + instructions);
        while (!this.wait && this.executed < limit) {
            this.pc = machine.cpu.pc & 0xffffff;
            if (machine.cpu.stopped) {
                throw new Error("BIOS stopped before a gate-array wait at PC " + hex(this.pc, 6) +
                    " · tick " + machine.masterTicks);
            }
            try { machine.step(); }
            catch (error) {
                const fault = error instanceof Error && error.cause;
                if (!(fault instanceof UnmappedAccess)) throw error;
                const { address, access, width, tick } = fault;
                throw new Error("Unmapped BIOS access · " +
                    describeAccess({ owner: "m68k", pc: this.pc, address, access, width, tick }), { cause: error });
            }
            if (++this.executed % 16384 === 0) machine.audio.drain();
        }
        if (!this.wait) {
            if (this.executed >= MAX_INSTRUCTIONS) throw new Error("BIOS instruction limit reached at PC " +
                hex(machine.cpu.pc & 0xffffff, 6) + " · tick " + machine.masterTicks);
            return undefined;
        }
        return { info, reset: this.reset, firstInstructions: this.firstInstructions, banks: this.banks,
            gateWrites: this.gateWrites, wait: this.wait, instructions: this.executed, ticks: machine.masterTicks };
    }
}
