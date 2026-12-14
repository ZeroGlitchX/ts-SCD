/** Loads Genesis cartridges and manages their mapper, battery data and atomic save state replacement. */
import { parseCartridge, type LoadOptions, type RomInput } from "./cartridge.js";
import { CartridgeMemory } from "./cartridgeMemory.js";
import { Machine, type Hooks } from "./machine.js";
import { selectTiming, type Region, type Timing } from "./region.js";
import { State } from "./state.js";

export type { Trace } from "./machine.js";

interface BootOptions extends LoadOptions {
    region?: Region;
}

function assemble(image: ReturnType<typeof parseCartridge>, timing: Timing, hooks: Hooks, state?: State) {
    const memory = new CartridgeMemory(image.info, image.rom);
    const core = new Machine({ source: "cartridge", expansionPresent: false, timing, memory }, hooks, state);
    return { image, memory, core };
}

function boot(input: RomInput, options: BootOptions, hooks: Hooks) {
    const image = parseCartridge(input, options);
    return assemble(image, selectTiming(image.info.header?.region, options.region), hooks);
}

/** Cartridge entry point. The host owns file I/O and any trace storage. */
export class Genesis {
    private machine: ReturnType<typeof boot>;
    private readonly hooks: Hooks;

    constructor(input: RomInput, options: BootOptions & Hooks = {}) {
        const { trace, soundTrace, transferTrace, videoTrace, sampleRate } = options;
        this.hooks = { trace, soundTrace, transferTrace, videoTrace, sampleRate };
        this.machine = boot(input, options, this.hooks);
    }

    get cartridge() { return this.machine.image.info; }
    get timing() { return this.machine.core.timing; }
    get cpu() { return this.machine.core.cpu; }
    get bus() { return this.machine.core.bus; }
    get audio() { return this.machine.core.audio; }
    get vdp() { return this.machine.core.vdp; }
    get masterTicks() { return this.machine.core.masterTicks; }

    step() { return this.machine.core.step(); }
    runFrame() { return this.machine.core.runFrame(); }
    runTicks(ticks: number) { this.machine.core.runTicks(ticks); }
    runMilliseconds(elapsed: number) { this.machine.core.runMilliseconds(elapsed); }
    scheduleDMA(start: number, ticks: number) { this.machine.core.scheduleDMA(start, ticks); }

    loadROM(input: RomInput, options: BootOptions = {}): void {
        // Install only after both header validation and reset-vector reads succeed.
        this.machine = boot(input, options, this.hooks);
    }

    get saveKey(): string {
        return this.cartridge.sha256 + "-" + this.cartridge.mapper;
    }

    /** Persistent cartridge data excludes port latches and pending EEPROM writes. */
    saveBattery(): Uint8Array | undefined {
        const bytes = this.machine.memory.battery;
        if (!bytes) return undefined;
        const state = new State("battery", this.saveKey);
        state.block(bytes);
        return state.finish();
    }

    loadBattery(data: Uint8Array): void {
        const bytes = this.machine.memory.battery;
        if (!bytes) throw new Error("No battery memory on this cartridge");
        if (!(data instanceof Uint8Array)) throw new Error("Invalid battery save");
        const state = new State("battery", this.saveKey, data);
        const candidate = new Uint8Array(bytes.length);
        state.block(candidate);
        state.finish();
        bytes.set(candidate);
    }

    private snapshot(source?: Uint8Array): State {
        const state = new State("state", this.saveKey, source);
        state.expect(this.timing.standard + "/" + this.audio.sampleRate, "Different video region or audio sample rate");
        return state;
    }

    saveState(): Uint8Array {
        if (this.cpu.fault) throw new Error("Cannot save a stopped machine");
        const state = this.snapshot();
        this.machine.core.syncState(state);
        return state.finish();
    }

    /** Validate on a separate machine. Preserve the active hooks and immutable cartridge image. */
    loadState(data: Uint8Array, { preserveBattery = false } = {}): void {
        if (!(data instanceof Uint8Array)) throw new Error("Invalid save state");
        const state = this.snapshot(data);
        const candidate = assemble(this.machine.image, this.timing, this.hooks, state);
        state.finish();
        const battery = this.machine.memory.battery;
        if (preserveBattery && battery) candidate.memory.battery!.set(battery);
        this.machine = candidate;
    }
}
