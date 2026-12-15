/** Routes 68000 memory accesses and synchronizes the boot device, video, audio and controller devices. */
import type { State } from "./state.js";
import { externalAddress, type BootMemory, type ReadKind } from "./memory.js";
import { Arbiter, M68K_TICK, MAIN_TRANSFER } from "./arbiter.js";
import type { M68k } from "./m68k.js";
import { Vdp, videoPort } from "./vdp.js";
import { Mixer, psgPort } from "./mixer.js";
import type { Hardware, Hooks } from "./machine.js";
import { IO } from "./io.js";
import { SoundBus } from "./soundBus.js";

const ADDRESS_MASK = 0xffffff;
const RAM_BASE = 0xe00000;

export interface BusAccess {
    type: "bus";
    access: "vector" | "fetch" | "read" | "write";
    width: 8 | 16;
    address: number;
    value: number;
}

export function hex(value: number, digits: number): string {
    return "$" + value.toString(16).toUpperCase().padStart(digits, "0");
}

/** Preserve the failed transfer for diagnostics without recording it as a successful cycle. */
export class UnmappedAccess extends Error {
    constructor(readonly access: ReadKind | "write", readonly address: number, readonly width: 8 | 16,
        readonly tick: number) {
        super(`Unmapped ${access === "write" ? "write" : "read"} at ${hex(address, 6)}`);
    }
}

function aligned(address: number) {
    if (address & 1) throw new Error(`Address error at ${hex(address, 6)} (odd word access)`);
}

/** 24-bit external address bus. Debug peeks do not advance time. */
export class MainBus {
    private readonly ram = new Uint8Array(0x10000);

    readonly io: IO;
    readonly audio: Mixer;
    readonly sound: SoundBus;
    readonly vdp: Vdp;

    readonly arbiter: Arbiter;
    private active?: M68k;
    private waitTicks = 0;

    private readonly memory: BootMemory;
    private readonly trace?: Hooks["trace"];

    constructor({ memory, timing, expansionPresent }: Hardware,
        { trace, soundTrace, transferTrace, videoTrace, sampleRate = 48000 }: Hooks,
        private readonly now: () => number, irq: (level: number) => void) {
        this.memory = memory;
        this.trace = trace;
        this.io = new IO(timing, expansionPresent);
        this.audio = new Mixer(sampleRate, timing, memory.mixAudio?.bind(memory));
        this.arbiter = new Arbiter(transferTrace);
        this.vdp = new Vdp({
            trace: videoTrace, irq, zIRQ: on => this.sound.cpu.setIRQ(on),
            delayDMA: memory.delayDMA?.bind(memory),
            memory: (address, tick) => {
                memory.sync?.(tick);
                if (address >= RAM_BASE) return this.peek16(address);
                return externalAddress(address) ? memory.read(address, 16, "vdp", tick, "read") ?? 0xffff : 0xffff;
            },
            available: tick => this.arbiter.available(tick),
            reserve: (tick, ticks) => this.arbiter.scheduleDMA(tick, ticks)
        }, timing);
        this.sound = new SoundBus(memory, this.ram, soundTrace, this.arbiter, this.vdp, this.audio);
    }

    /** Host accesses outside an executing CPU never consume bus time. */
    runCPU(cpu: M68k, reset = false, epoch = 0): number {
        this.active = cpu;
        try {
            if (!reset) return cpu.step();
            cpu.reset(epoch);
            return 0;
        } finally {
            this.active = undefined;
        }
    }

    resetDevices(): void {
        this.memory.reset?.();
        this.io.reset();
        this.sound.reset(true, this.now());
        this.sound.request(false, this.now());
    }

    acknowledge(level: number): void { this.vdp.acknowledge(level); }

    syncDevices(tick: number): void {
        this.sound.sync(tick);
        this.vdp.sync(tick);
        this.memory.sync?.(tick);
    }

    private sync(address: number, write = false): void {
        if (this.active) {
            const start = this.now() - MAIN_TRANSFER;
            this.syncDevices(start);
            const latency = (address >>> 16) === 0xa0 && this.sound.hasBus ? M68K_TICK : 0;
            this.waitTicks = this.arbiter.main(start, latency);
            this.active.clocks += this.waitTicks / M68K_TICK;
        }
        this.syncDevices(this.now());
        if ((address & 0xffe000) === 0xa04000 && !write) this.audio.sync(this.now());
        if (this.active && videoPort(address)) {
            let next;
            while ((next = this.vdp.retry(address, write))) {
                const ticks = Math.ceil((next - this.now()) / M68K_TICK) * M68K_TICK;
                this.vdp.stall(ticks);
                this.waitTicks += ticks;
                this.active.clocks += ticks / M68K_TICK;
                this.arbiter.extendMain(this.now());
                this.syncDevices(this.now());
            }
        }
    }

    private record(access: BusAccess["access"], width: 8 | 16, address: number, value: number): void {
        if (this.active && this.arbiter.trace) {
            const tick = this.now();
            this.arbiter.trace({ owner: "m68k", access, width, address, value,
                start: tick - MAIN_TRANSFER - this.waitTicks, tick, waitTicks: this.waitTicks });
        }
        this.trace?.({ type: "bus", access, width, address, value });
    }

    private systemByte(address: number, width: 8 | 16, kind: ReadKind = "read"): number {
        if (address >= RAM_BASE) return this.ram[address & 0xffff];
        if ((address >>> 16) === 0xa0) return this.sound.mainRead(address & 0xffff);
        if (address >= 0xa10000 && address <= 0xa1001f) return this.io.read((address & 31) >>> 1, this.now());
        if ((address & 0xfffffe) === 0xa11100) {
            // BUSACK only drives D8. During CPU transfers use the prefetched
            // instruction word for floating bits. Direct host checks see the line alone.
            const floating = this.active?.prefetch[1] ?? 0;
            if (address & 1) return floating & 255;
            return ((floating >>> 8) & 0xfe) | (this.sound.hasBus ? 0 : 1);
        }
        throw new UnmappedAccess(kind, address, width, this.now());
    }

    private value(address: number, width: 8 | 16, kind?: ReadKind): number {
        if (videoPort(address)) {
            const word = kind ? this.vdp.read(address) : this.vdp.peek(address);
            return width === 16 ? word : (word >>> (address & 1 ? 0 : 8)) & 255;
        }
        if (externalAddress(address)) {
            const mapped = kind ? this.memory.read(address, width, "m68k", this.now(), kind)
                : this.memory.peek(address, width);
            if (mapped !== undefined) return mapped;
        }
        const first = this.systemByte(address, width, kind);
        if (width === 8) return first;
        if ((address >>> 16) === 0xa0) return first * 257;
        return (first << 8) | this.systemByte(address + 1, width, kind);
    }

    peek8(address: number): number {
        return this.value(address & ADDRESS_MASK, 8);
    }

    peek16(address: number): number {
        address &= ADDRESS_MASK;
        aligned(address);
        return this.value(address, 16);
    }

    read8(address: number): number {
        address &= ADDRESS_MASK;
        this.sync(address);
        const value = this.value(address, 8, "read");
        this.record("read", 8, address, value);
        return value;
    }

    read16(address: number, access: ReadKind = "read"): number {
        address &= ADDRESS_MASK;
        this.sync(address);
        aligned(address);
        const value = this.value(address, 16, access);
        this.record(access, 16, address, value);
        return value;
    }

    read32(address: number, access: ReadKind = "read"): number {
        return this.read16(address, access) * 0x10000 + this.read16(address + 2, access);
    }

    private deviceWrite(address: number, value: number, word: boolean): void {
        if (externalAddress(address) &&
            this.memory.write(address, word ? 16 : 8, value, this.active ? "m68k" : "host", this.now())) return;
        if (psgPort(address)) {
            if (word || (address & 1)) this.audio.writePSG(value & 255, this.now());
            return;
        }
        if (videoPort(address)) return this.vdp.write(address, word ? value : value * 257);
        const high = word ? value >>> 8 : value;
        if ((address >>> 16) === 0xa0) this.sound.mainWrite(address & 0xffff, high, this.now());
        else if (address >= 0xa10000 && address <= 0xa1001f) {
            if (word || (address & 1)) this.io.write((address & 31) >>> 1, value & 255, this.now());
        } else if (address === 0xa11100) this.sound.request(!!(high & 1), this.now());
        else if (address === 0xa11200) this.sound.reset(!(high & 1), this.now());
        else if (address !== 0xa11101 && address !== 0xa11201) {
            throw new UnmappedAccess("write", address, word ? 16 : 8, this.now());
        }
    }

    write8(address: number, value: number): void {
        address &= ADDRESS_MASK;
        value &= 0xff;
        this.sync(address, true);
        if (address >= RAM_BASE) this.ram[address & 0xffff] = value;
        else this.deviceWrite(address, value, false);
        this.record("write", 8, address, value);
    }

    write16(address: number, value: number): void {
        address &= ADDRESS_MASK;
        aligned(address);
        this.sync(address, true);
        value &= 0xffff;
        if (address >= RAM_BASE) {
            const offset = address & 0xffff;
            this.ram[offset] = value >>> 8;
            this.ram[offset + 1] = value & 0xff;
        } else this.deviceWrite(address, value, true);
        this.record("write", 16, address, value);
    }

    syncState(s: State): void {
        s.block(this.ram);
        this.io.syncState(s);
        this.vdp.syncState(s);
        this.audio.syncState(s);
        this.sound.syncState(s);
        this.arbiter.syncState(s);
        this.memory.syncState?.(s);
    }
}
