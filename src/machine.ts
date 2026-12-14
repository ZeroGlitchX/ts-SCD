/** Assembles and clocks the shared Genesis hardware independently of the selected boot device. */
import { M68K_TICK, type Transfer } from "./arbiter.js";
import { MainBus, type BusAccess } from "./bus.js";
import { M68k, type Instruction } from "./m68k.js";
import type { BootMemory } from "./memory.js";
import type { Timing } from "./region.js";
import type { SoundEvent } from "./soundBus.js";
import type { State } from "./state.js";
import type { VideoEvent, VideoFrame } from "./vdp.js";

export type Trace = (event: BusAccess | Instruction) => void;

export type Hardware = {
    readonly memory: BootMemory;
    readonly timing: Timing;
} & (
    | { readonly source: "cartridge"; readonly expansionPresent: boolean }
    | { readonly source: "expansion"; readonly expansionPresent: true }
);

export interface Hooks {
    sampleRate?: number;
    trace?: Trace;
    videoTrace?: (event: VideoEvent) => void;
    soundTrace?: (event: SoundEvent) => void;
    transferTrace?: (transfer: Transfer) => void;
}

/** A power cycle constructs fresh processors and peripherals. A restore skips the reset reads. */
export class Machine {
    readonly bus: MainBus;
    readonly cpu: M68k;
    private target = 0;
    private fraction = 0;

    constructor(readonly hardware: Hardware, hooks: Hooks = {}, state?: State) {
        if (hardware.source === "expansion" && !hardware.expansionPresent) {
            throw new Error("Expansion boot requires an attached device");
        }
        this.bus = new MainBus(hardware, hooks, () => this.masterTicks, level => this.cpu.setIRQ(level));
        this.cpu = new M68k(this.bus, hooks.trace);
        if (state) this.syncState(state);
        else this.bus.runCPU(this.cpu, true);
    }

    /** Reset the main CPU with the clock running so CD firmware can inspect the retained work RAM. */
    resetMain(): void {
        this.bus.runCPU(this.cpu, true, this.cpu.clocks + 24);
        this.bus.syncDevices(this.masterTicks);
        this.audio.sync(this.masterTicks);
        this.target = this.masterTicks;
        this.fraction = 0;
    }

    get timing() { return this.hardware.timing; }
    get audio() { return this.bus.audio; }
    get vdp() { return this.bus.vdp; }
    get masterTicks() { return this.cpu.clocks * M68K_TICK; }

    syncState(state: State): void {
        this.target = state.int(this.target);
        this.fraction = state.number(this.fraction);
        if (this.fraction < 0 || this.fraction >= 1) throw new Error("Invalid clock remainder");
        this.cpu.syncState(state);
        this.bus.syncState(state);
        if (state.loading && (this.target > this.masterTicks || this.masterTicks !== this.vdp.tick)) {
            throw new Error("Inconsistent save timing");
        }
    }

    /** Reserve a main-bus DMA window. The video device owns the transfer data. */
    scheduleDMA(start: number, ticks: number): void {
        if (start < this.masterTicks) throw new RangeError("DMA window starts in the past");
        this.bus.arbiter.scheduleDMA(start, ticks);
    }

    step(): number {
        const elapsed = this.advance();
        this.audio.sync(this.masterTicks);
        this.target = this.masterTicks;
        this.fraction = 0;
        return elapsed;
    }

    private advance(): number {
        const elapsed = this.bus.runCPU(this.cpu);
        this.bus.syncDevices(this.masterTicks);
        return elapsed;
    }

    /** Stop at the first instruction boundary after a complete active image. */
    runFrame(): VideoFrame {
        const previous = this.vdp.frame;
        do this.advance(); while (this.vdp.frame === previous);
        this.audio.sync(this.masterTicks);
        this.target = this.masterTicks;
        this.fraction = 0;
        return this.vdp.frame!;
    }

    /** Preserve fractional master ticks across browser refreshes and state restores. */
    runMilliseconds(elapsed: number): void {
        if (!Number.isFinite(elapsed) || elapsed < 0) throw new RangeError("Invalid elapsed time");
        const duration = this.fraction + elapsed * this.timing.masterHz / 1000;
        const ticks = Math.floor(duration);
        this.runTicks(ticks);
        this.fraction = duration - ticks;
    }

    /** Finish the current instruction and carry any overshoot into the next slice. */
    runTicks(ticks: number): void {
        if (!Number.isSafeInteger(ticks) || ticks < 0 || !Number.isSafeInteger(this.target + ticks)) {
            throw new RangeError("Expected a nonnegative integer tick budget");
        }
        this.target += ticks;
        while (this.masterTicks < this.target) this.advance();
        this.audio.sync(this.masterTicks);
    }
}
