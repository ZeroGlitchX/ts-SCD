/** Boots the Sega CD, manages battery and machine saves, and runs the isolated BIOS upload diagnostic. */
import type { Transfer } from "../arbiter.js";
import { hex, UnmappedAccess } from "../bus.js";
import { Machine, type Hooks } from "../machine.js";
import type { Instruction } from "../m68k.js";
import { parseBios } from "./bios.js";
import type { CdEvent } from "./gate.js";
import { State } from "../state.js";
import type { Disc } from "./disc.js";
import { CdBootMemory } from "./bootMemory.js";

interface CdHooks extends Hooks {
    cdTrace?: (event: CdEvent) => void;
    subTrace?: (event: Instruction) => void;
    holdSub?: boolean;
}

function assemble({ rom, info, timing }: ReturnType<typeof parseBios>, hooks: CdHooks, disc?: Disc, state?: State) {
    const memory = new CdBootMemory(rom, timing, hooks.cdTrace, hooks.holdSub, hooks.subTrace, info.model);
    if (disc) memory.insert(disc);
    const machine = new Machine({ source: "expansion", expansionPresent: true, timing, memory }, hooks, state);
    return { info, machine, memory };
}

export function bootBios(input: Uint8Array | ArrayBuffer, hooks: CdHooks = {}) {
    return assemble(parseBios(input), hooks);
}

/** A console owns its firmware and swaps the live pair of processors only after a complete restore. */
export class SegaCD {
    private readonly image: ReturnType<typeof parseBios>;
    private active: ReturnType<typeof assemble>;
    private startedWithDisc: boolean;

    constructor(input: Uint8Array | ArrayBuffer, private readonly hooks: CdHooks = {}, disc?: Disc) {
        this.image = parseBios(input);
        this.active = assemble(this.image, hooks, disc);
        this.startedWithDisc = !!disc;
    }

    get machine() { return this.active.machine; }
    get memory() { return this.active.memory; }
    get info() { return this.image.info; }
    get bootedWithDisc() { return this.startedWithDisc; }
    get batteryKey() { return `cd/${this.info.model}/${this.info.region}`; }
    get saveKey() { return `${this.batteryKey}/${this.info.sha256}/${this.memory.media?.id ?? "empty"}`; }

    saveBattery() {
        const state = new State("backup", this.batteryKey);
        state.block(this.memory.sub.backup);
        return state.finish();
    }

    loadBattery(bytes: Uint8Array) {
        if (!(bytes instanceof Uint8Array)) throw new Error("Invalid backup RAM");
        const state = new State("backup", this.batteryKey, bytes);
        const candidate = new Uint8Array(this.memory.sub.backup.length);
        state.block(candidate);
        state.finish();
        this.memory.sub.backup.set(candidate);
    }

    private snapshot(data?: Uint8Array) {
        const state = new State("cd", this.saveKey, data);
        state.expect(this.info.standard + "/" + this.machine.audio.sampleRate, "Different video region or audio sample rate");
        return state;
    }

    async saveState() {
        if (this.machine.cpu.fault || this.memory.sub.cpu.fault) throw new Error("Cannot save a stopped machine");
        const disc = this.memory.media;
        const state = this.snapshot();
        state.flag(this.startedWithDisc);
        // Capture the button-press instant, even on the first soundtrack scan.
        this.machine.syncState(state);
        if (disc) state.expect(await disc.audioId(), "Different disc audio");
        return state.finish();
    }

    async loadState(data: Uint8Array, { preserveBattery = false } = {}) {
        if (!(data instanceof Uint8Array)) throw new Error("Invalid CD save state");
        const active = this.active;
        const disc = active.memory.media;
        const state = this.snapshot(data);
        const startedWithDisc = state.flag(false);
        const candidate = assemble(this.image, this.hooks, disc, state);
        if (disc) state.expect(await disc.audioId(), "Different disc audio");
        state.finish();
        if (active !== this.active || active.memory.media !== disc) throw new Error("CD session changed");
        if (preserveBattery) candidate.memory.sub.backup.set(active.memory.sub.backup);
        this.startedWithDisc = startedWithDisc;
        this.active = candidate;
    }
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
