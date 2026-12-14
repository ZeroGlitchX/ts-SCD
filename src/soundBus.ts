/** Schedules Z80 bus cycles, sound RAM, banked reads and bus ownership changes. */
import type { State } from "./state.js";
import { externalAddress, type BootMemory } from "./memory.js";
import { Arbiter, M68K_TICK, Z80_TICK } from "./arbiter.js";
import { psgPort, type Mixer } from "./mixer.js";
import { videoPort, type Vdp } from "./vdp.js";
import { Z80, type Z80Bus, type Z80Cycle } from "./z80.js";

export interface SoundEvent {
    tick: number;
    action: "request" | "release" | "grant" | "wait" | "reset" | "start" | "bank";
    value?: number;
}

interface Flight {
    start: number;
    end: number;
    release?: number;
    mapped?: number;
}

const edge = (tick: number) => Math.ceil(tick / Z80_TICK) * Z80_TICK;

/** The Z80 can relinquish the bus between two machine cycles of one instruction. */
export class SoundBus implements Z80Bus {
    private readonly ram = new Uint8Array(8192);
    private processor = new Z80(this);
    private next = 0;
    private held = true;
    private requestAt: number | null = null;
    private grantAt: number | null = null;
    private bank = 0;
    private waiting = 0;
    fmWrites = 0;
    private sequence?: ReturnType<Z80["instruction"]>;
    private cycle?: Z80Cycle;
    private flight?: Flight;
    // A generator cannot be cloned. Recreate its position from the instruction's inputs.
    private origin?: { state: Z80["state"]; tStates: number; inputs: number[] };

    constructor(private readonly memory: BootMemory, private readonly work: Uint8Array,
        private readonly trace?: (event: SoundEvent) => void, private readonly arbiter = new Arbiter(),
        private readonly vdp?: Vdp, private readonly audio?: Mixer) {}

    get cpu() { return this.processor; }
    get hasBus() { return this.grantAt !== null; }
    get inReset() { return this.held; }
    get bankNumber() { return this.bank; }
    get waitStates() { return this.waiting; }

    private begin(): void {
        if (!this.sequence) {
            this.vdp?.sync(this.next);
            const { state, tStates } = this.processor;
            this.origin = { state: { ...state }, tStates, inputs: [] };
            this.sequence = this.processor.instruction();
            const first = this.sequence.next();
            if (first.done) throw new Error("Z80 instruction without a machine cycle");
            this.cycle = first.value;
        }
        const { kind, states, address } = this.cycle!;
        const start = this.next;
        const end = start + states * Z80_TICK;
        const shared = (kind === "fetch" || kind === "read" || kind === "write") && address >= 0x7f00;
        if (shared) {
            const mapped = address >= 0x8000 ? (this.bank << 15) | (address & 0x7fff) : 0xc00000 | (address & 0xff);
            const { wait, release } = this.arbiter.bank(start);
            this.flight = { start, end: end + wait, release, mapped };
        } else this.flight = { start, end };
    }

    private finish(flight: Flight): void {
        const { start, end, mapped } = flight;
        const { kind, address, value, states } = this.cycle!;
        const waitTicks = end - start - states * Z80_TICK;
        let data = 0xff;
        if (this.vdp && mapped !== undefined && videoPort(mapped)) {
            this.vdp.sync(end);
            const retry = this.vdp.retry(mapped, kind === "write");
            if (retry) {
                flight.end = edge(retry);
                flight.release = Math.ceil(flight.end / M68K_TICK) * M68K_TICK;
                this.arbiter.setBankEnd(flight.release);
                return;
            }
            if (kind === "write") this.vdp.write(mapped, value! * 257);
            else data = this.vdp.read(mapped) >>> (mapped & 1 ? 0 : 8) & 255;
        } else if (mapped !== undefined && psgPort(mapped) && kind === "write") {
            this.audio?.writePSG(value!, end);
        } else if (kind === "write") {
            if ((address & 0xe000) === 0x4000) this.fmWrites++;
            this.write(address, value!, end);
        } else if (kind === "read" || kind === "fetch") {
            if ((address & 0xe000) === 0x4000) this.audio?.sync(end);
            data = this.read(address, kind, end);
        } else if (kind === "input") data = this.input();
        else if (kind === "output") this.output();
        this.waiting += waitTicks / Z80_TICK;
        this.arbiter.trace?.({ owner: "z80", access: kind, width: 8, address, mapped,
            value: value ?? data, start, tick: end, waitTicks });

        const before = this.processor.tStates;
        this.origin!.inputs.push(data);
        const result = this.sequence!.next(data);
        const internal = this.processor.tStates - before - states;
        this.next = end + internal * Z80_TICK;
        this.flight = undefined;
        if (result.done) {
            this.sequence = undefined;
            this.cycle = undefined;
            this.origin = undefined;
        } else this.cycle = result.value;

        // BUSREQ is sampled on the rising edge of the last T-state of an M-cycle.
        if (this.requestAt !== null && this.requestAt <= end - Z80_TICK) this.grant(end, end - this.requestAt);
    }

    private grant(tick: number, value?: number): void {
        this.grantAt = tick;
        this.trace?.(value === undefined ? { tick, action: "grant" } : { tick, action: "grant", value });
    }

    sync(tick: number): void {
        while (!this.held && !this.hasBus) {
            if (!this.flight) {
                if (this.next >= tick) return;
                this.begin();
            }
            const flight = this.flight!;
            if (flight.end > tick) return;
            this.finish(flight);
        }
    }

    request(on: boolean, tick: number): void {
        this.sync(tick);
        if (on === (this.requestAt !== null)) return;
        this.requestAt = on ? tick : null;
        this.trace?.({ tick, action: on ? "request" : "release" });
        if (!on && this.grantAt !== null) {
            this.next = edge(tick) + Math.max(0, this.next - this.grantAt);
            this.grantAt = null;
        } else if (on && !this.held) {
            this.trace?.({ tick, action: "wait" });
        }
    }

    reset(held: boolean, tick: number): void {
        this.sync(tick);
        if (held === this.held) return;
        this.held = held;
        this.grantAt = null;
        this.next = edge(tick);
        this.trace?.({ tick, action: held ? "reset" : "start" });
        if (held) {
            this.audio?.resetFM(tick);
            this.processor = new Z80(this);
            this.sequence = undefined;
            this.origin = undefined;
            this.flight = undefined;
            this.cycle = undefined;
            this.waiting = 0;
            this.arbiter.setBankEnd(0);
        } else if (this.requestAt !== null) {
            // No in-flight cycle on release from reset.
            this.next = tick;
            this.grant(tick);
        }
    }

    mainRead(address: number): number {
        return this.hasBus && address < 0x8000 ? this.read(address) : 0xff;
    }

    mainWrite(address: number, value: number, tick: number): void {
        if (this.hasBus && address < 0x8000) this.write(address, value, tick);
    }

    read(address: number, kind: "read" | "fetch" = "read", tick = this.next): number {
        if ((address & 0xe000) === 0x4000 && this.audio) return this.audio.status();
        if (address < 0x4000) return this.ram[address & 0x1fff];
        if (address >= 0x8000) {
            const mapped = (this.bank << 15) | (address & 0x7fff);
            if (externalAddress(mapped)) return this.memory.read(mapped, 8, "z80", tick, kind) ?? 0xff;
        }
        return 0xff;
    }

    write(address: number, value: number, tick = this.next): void {
        if (address < 0x4000) this.ram[address & 0x1fff] = value;
        else if ((address & 0xe000) === 0x4000) this.audio?.writeFM(address & 3, value, tick);
        else if ((address & 0xff00) === 0x6000) {
            this.bank = (this.bank >>> 1) | ((value & 1) << 8);
            this.trace?.({ tick, action: "bank", value: this.bank });
        } else if (address >= 0x8000) {
            const mapped = (this.bank << 15) | (address & 0x7fff);
            if (mapped >= 0xe00000) this.work[mapped & 0xffff] = value;
            else if (externalAddress(mapped)) this.memory.write(mapped, 8, value, "z80", tick);
        }
    }

    input(): number { return 0xff; }
    output(): void {}

    /** Restore alongside the same main CPU and DMA timeline. */
    snapshot() {
        const origin = this.origin;
        return {
            ram: this.ram.slice(), state: { ...this.processor.state }, tStates: this.processor.tStates,
            next: this.next, held: this.held, requestAt: this.requestAt, grantAt: this.grantAt,
            bank: this.bank, fmWrites: this.fmWrites, waiting: this.waiting, flight: this.flight && { ...this.flight },
            origin: origin && { ...origin, state: { ...origin.state }, inputs: origin.inputs.slice() }
        };
    }

    restore(saved: ReturnType<SoundBus["snapshot"]>): void {
        this.ram.set(saved.ram);
        this.next = saved.next;
        this.held = saved.held;
        this.requestAt = saved.requestAt;
        this.grantAt = saved.grantAt;
        this.bank = saved.bank;
        this.fmWrites = saved.fmWrites;
        this.waiting = saved.waiting;
        this.flight = saved.flight && { ...saved.flight };
        this.arbiter.setBankEnd(this.flight?.release ?? 0);
        this.sequence = undefined;
        this.cycle = undefined;
        const origin = saved.origin;
        this.origin = origin && { ...origin, state: { ...origin.state }, inputs: origin.inputs.slice() };
        if (origin) {
            Object.assign(this.processor.state, origin.state);
            this.processor.tStates = origin.tStates;
            this.sequence = this.processor.instruction();
            let cycle = this.sequence.next();
            for (const input of origin.inputs) cycle = this.sequence.next(input);
            if (cycle.done) throw new Error("Invalid suspended Z80 instruction");
            this.cycle = cycle.value;
        }
        Object.assign(this.processor.state, saved.state);
        this.processor.tStates = saved.tStates;
    }

    syncState(s: State): void {
        const snap = this.snapshot();
        const registers = (values: Record<string, number | boolean>) => {
            for (const [key, value] of Object.entries(values)) {
                values[key] = typeof value === "boolean" ? s.flag(value) : s.number(value);
            }
        };
        s.block(snap.ram);
        registers(snap.state);
        snap.tStates = s.int(snap.tStates);
        snap.next = s.int(snap.next);
        snap.held = s.flag(snap.held);
        snap.requestAt = s.optional(snap.requestAt ?? undefined) ?? null;
        snap.grantAt = s.optional(snap.grantAt ?? undefined) ?? null;
        snap.bank = s.int(snap.bank, 511);
        snap.fmWrites = s.int(snap.fmWrites);
        snap.waiting = s.number(snap.waiting);
        if (s.flag(!!snap.flight)) {
            const f = snap.flight;
            snap.flight = { start: s.int(f?.start ?? 0), end: s.int(f?.end ?? 0),
                release: s.optional(f?.release), mapped: s.optional(f?.mapped) };
        }
        if (s.flag(!!snap.origin)) {
            const origin = snap.origin ?? { state: { ...snap.state }, tStates: 0, inputs: [] as number[] };
            registers(origin.state);
            origin.tStates = s.int(origin.tStates);
            const count = s.int(origin.inputs.length, 65536);
            for (let i = 0; i < count; i++) origin.inputs[i] = s.int(origin.inputs[i] ?? 0, 255);
            snap.origin = origin;
        }
        if (snap.flight && !snap.origin) throw new Error("Missing Z80 instruction");
        if (s.loading) this.restore(snap);
    }
}
