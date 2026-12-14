/** Emulates video ports, scanline timing, interrupts, the write FIFO and DMA transfers. */
import type { State } from "./state.js";
import { NTSC, type Timing } from "./region.js";
import { Mode5 } from "./mode5.js";
import { counter, HEIGHT, hBlank, LINE_TICKS, slotAfter, type Width } from "./videoTiming.js";

export function videoPort(address: number): boolean {
    return (address & 0xe700e0) === 0xc00000 && (address & 31) < 16;
}

export interface VideoFrame {
    number: number;
    tick: number;
    width: Width;
    height: number;
    pixels: Uint8Array;
}

export interface VideoEvent {
    tick: number;
    line: number;
    event: "frame" | "irq" | "z80" | "memory" | "fill" | "copy" | "complete" | "stall";
    value: number;
}

interface Hooks {
    irq?(level: number): void;
    zIRQ?(on: boolean): void;
    memory?(address: number, tick: number): number;
    delayDMA?(address: number): boolean;
    available?(tick: number): number;
    reserve?(tick: number, ticks: number): void;
    trace?(event: VideoEvent): void;
}

interface Write { code: number; address: number; value: number; slots: number }
interface DMA {
    kind: "memory" | "fill" | "copy";
    code: number;
    address: number;
    source: number;
    remaining: number;
    increment: number;
    start: number;
    slots: number;
    seed?: number;
    delayed: boolean;
    buffered?: number;
}

const wordSlots = (code: number) => code === 1 || code === 0 ? 2 : 1;

/** Mode 5 video. All public times are master ticks. */
export class Vdp {
    readonly vram = new Uint8Array(65536);
    readonly cram = new Uint16Array(64);
    readonly vsram = new Uint16Array(40);
    readonly registers = new Uint8Array(24);
    private readonly renderer = new Mode5(this.vram, this.cram, this.vsram, this.registers);
    private readonly fifo: Write[] = [];
    private dma?: DMA;
    private commandPending = false;
    private addressHigh = 0;
    private code = 0;
    private address = 0;
    private readSlots = 0;
    private buffer = 0;
    private hvLatch?: number;
    private time = 0;
    private flags = 0;
    private hCounter = 0;
    private horizontal = false;
    private vertical = false;
    private level = 0;
    private lineWide = false;
    private width: Width = 256;
    private visible = HEIGHT;
    private interlace = 0;
    private field = 0;
    private pixels = new Uint8Array(0);
    frame?: VideoFrame;

    constructor(private readonly hooks: Hooks = {}, private readonly timing: Timing = NTSC) {}

    private lineAt(tick: number) { return Math.floor(tick / LINE_TICKS) % this.timing.lines; }
    private beam() { return counter(this.time, this.wide, this.interlace, this.timing, this.visible); }

    get tick() { return this.time; }
    get line() { return this.lineAt(this.time); }
    get wide() { return !!(this.registers[12] & 1); }
    get enabled() { return (this.registers[1] & 0x44) === 0x44; }
    private get height() { return this.interlace === 6 ? this.visible * 2 : this.visible; }
    get busy() { return this.dma !== undefined; }
    get remaining() { return this.dma?.remaining ?? 0; }
    get fifoDepth() { return this.fifo.length; }
    get interrupt() { return this.level; }
    get cursor() { return this.address; }

    private log(event: VideoEvent["event"], value: number): void {
        this.hooks.trace?.({ tick: this.time, line: this.line, event, value });
    }

    private updateIRQ(): void {
        const level = this.vertical && (this.registers[1] & 32) ? 6 :
            this.horizontal && (this.registers[0] & 16) ? 4 : 0;
        if (level !== this.level) {
            this.level = level;
            this.hooks.irq?.(level);
            this.log("irq", level);
        }
    }

    acknowledge(level: number): void {
        if (level === 6) this.vertical = false;
        if (level === 4) this.horizontal = false;
        this.updateIRQ();
    }

    private lineStart(): void {
        const y = this.line;
        if (y === this.visible) {
            this.frame = { number: (this.frame?.number ?? 0) + 1, tick: this.time,
                width: this.width, height: this.height, pixels: this.pixels };
            this.log("frame", this.width);
        }
        if (y === this.visible + 1) {
            this.hooks.zIRQ?.(false);
            this.log("z80", 0);
        }
        // The last blank line already reloaded R10. Line zero counts too.
        if (y > this.visible) this.hCounter = this.registers[10];
        else if (this.hCounter-- === 0) {
            this.hCounter = this.registers[10];
            this.horizontal = true;
            this.updateIRQ();
        }
    }

    private draw(): void {
        if (!this.line) {
            this.width = this.wide ? 320 : 256;
            this.visible = this.timing.standard === "PAL" && (this.registers[1] & 8) ? 240 : HEIGHT;
            const mode = this.registers[12] & 6;
            this.field = (mode & 2) && mode === this.interlace ? this.field ^ 1 : 0;
            this.interlace = mode;
            this.pixels = new Uint8Array(this.width * this.height * 4);
        }
        if (this.interlace === 6) {
            // Deinterlace at the current scroll position to avoid combing in motion.
            // Only the active field may change sprite collision and overflow status.
            this.renderer.render(this.pixels, this.width, this.line, this.enabled, this.field ^ 1);
            this.flags |= this.renderer.render(this.pixels, this.width, this.line, this.enabled, this.field);
        } else {
            this.flags |= this.renderer.render(this.pixels, this.width, this.line, this.enabled);
        }
    }

    // A service slot is byte-wide for VRAM and word-wide for the other memories.
    private nextSlot(from: number, colorDMA = false): number {
        const blank = !this.enabled || this.lineAt(from) >= this.visible;
        const slot = slotAfter(from, this.wide, blank, colorDMA);
        if (slot !== Infinity) return slot;
        const boundary = from - from % LINE_TICKS + LINE_TICKS;
        return slotAfter(boundary, this.wide, this.lineAt(boundary) >= this.visible, colorDMA);
    }

    private get filling() { return this.dma?.kind === "fill" && this.dma.seed === undefined; }

    private serviceTime(): number {
        if (this.fifo.length) return this.nextSlot(this.time);
        if (this.dma && !this.filling) {
            return this.nextSlot(Math.max(this.time, this.dma.start), this.dma.kind === "memory" && this.dma.code !== 1);
        }
        return this.readSlots ? this.nextSlot(this.time) : Infinity;
    }

    sync(tick: number): void {
        while (this.time < tick) {
            // Latch the scanline phase so a width change cannot skip or repeat an event.
            if (this.time % LINE_TICKS === 0) this.lineWide = this.wide;
            const start = this.time - this.time % LINE_TICKS;
            const boundary = start + LINE_TICKS;
            const draw = start + (this.lineWide ? 872 : 860);
            const vint = start + (this.lineWide ? 788 : 770);
            const slot = this.serviceTime();
            let next = Math.min(tick, boundary, slot);
            if (this.line < this.visible && draw > this.time) next = Math.min(next, draw);
            if (this.line === this.visible && vint > this.time) next = Math.min(next, vint);
            this.time = next;
            if (next === slot) this.service();
            if (next === boundary) this.lineStart();
            if (next === draw && this.line < this.visible) this.draw();
            if (next === vint && this.line === this.visible) {
                this.vertical = true;
                this.updateIRQ();
                this.hooks.zIRQ?.(true);
                this.log("z80", 1);
            }
        }
    }

    /** Return the next time to retry a blocked CPU port transfer. */
    retry(port: number, write: boolean): number {
        if ((port & 0x1c) !== 0) return 0;
        if (write ? this.fifo.length === 4 : this.readSlots > 0) return this.serviceTime();
        return 0;
    }

    stall(ticks: number): void { this.log("stall", ticks); }

    private status(): number {
        return 0x3400 | (this.timing.standard === "PAL" ? 1 : 0) |
            (this.fifo.length === 0 ? 512 : this.fifo.length === 4 ? 256 : 0) |
            (this.vertical ? 128 : 0) | (this.field << 4) | this.flags |
            (!this.enabled || this.line >= this.visible ? 8 : 0) |
            (hBlank(this.time % LINE_TICKS, this.wide) ? 4 : 0) | (this.busy ? 2 : 0);
    }

    peek(port: number): number {
        switch (port & 0x1c) {
            case 0: return this.buffer;
            case 4: return this.status();
            case 8: case 12: return this.hvLatch ?? this.beam();
            default: return 0xffff;
        }
    }

    read(port: number): number {
        const result = this.peek(port);
        switch (port & 0x1c) {
            case 0:
                this.commandPending = false;
                if (this.readSlots) throw new Error("VDP read buffer pending");
                if (this.readMode()) {
                    this.increment();
                    this.readSlots = wordSlots(this.code);
                }
                break;
            case 4:
                this.commandPending = false;
                this.flags = 0;
                break;
        }
        return result;
    }

    write(port: number, value: number): void {
        value &= 0xffff;
        switch (port & 0x1c) {
            case 0: {
                if (this.fifo.length === 4) throw new Error("VDP FIFO full");
                this.commandPending = false;
                this.readSlots = 0;
                this.fifo.push({ address: this.address, code: this.code, value, slots: wordSlots(this.code) });
                this.increment();
                if (this.dma && this.filling) {
                    this.dma.address = this.address;
                    this.dma.seed = value >>> 8;
                    this.log("fill", this.dma.remaining);
                }
                break;
            }
            case 4: this.control(value); break;
        }
    }

    private increment(): void { this.address = (this.address + this.registers[15]) & 0xffff; }
    private readMode(): boolean { return this.code === 0 || this.code === 4 || this.code === 8; }

    private control(value: number): void {
        if (!this.commandPending) {
            this.readSlots = 0;
            // The first word takes effect immediately. A data access can end
            // the command here, reusing A15:A14 and CD4:CD2 from the last pair.
            this.address = this.addressHigh | (value & 0x3fff);
            this.code = (this.code & 0x1c) | (value >>> 14);
            if ((value & 0xc000) !== 0x8000) {
                this.commandPending = true;
                return;
            }
            const index = (value >>> 8) & 31;
            if (index >= 24 || (index > 10 && !(this.registers[1] & 4))) return;
            const old = this.registers[index];
            this.registers[index] = value;
            if (index === 0 && ((old ^ value) & 2)) this.hvLatch = value & 2 ? this.beam() : undefined;
            if (index === 10 && (!this.time || this.line >= this.visible)) this.hCounter = value & 255;
            if (index <= 1) this.updateIRQ();
            return;
        }
        this.commandPending = false;
        // Auto-increment can cross a 16 KiB boundary without changing the latch.
        this.addressHigh = (value & 3) << 14;
        this.address = this.addressHigh | (this.address & 0x3fff);
        this.code = (this.code & 3) | ((value >>> 2) & 0x1c);
        if ((value & 0x80) && (this.registers[1] & 16)) this.beginDMA();
        else if (this.readMode()) this.readSlots = wordSlots(this.code);
    }

    private service(): void {
        const first = this.fifo[0];
        if (first) {
            if (--first.slots === 0) {
                this.store(first.code, first.address, first.value);
                this.fifo.shift();
            }
        } else if (this.dma && !this.filling) this.transfer(this.dma);
        else if (this.readSlots && --this.readSlots === 0) {
            const a = this.address & 0xfffe;
            this.buffer = this.code === 8 ? this.cram[(a >>> 1) & 63] :
                this.code === 4 ? this.vsram[(a >>> 1) & 63] ?? this.vsram[0] :
                (this.vram[a] << 8) | this.vram[a + 1];
        }
    }

    private store(code: number, address: number, value: number): void {
        const index = (address >>> 1) & 63;
        if (code === 1) {
            this.vram[address] = value >>> 8;
            this.vram[address ^ 1] = value;
        } else if (code === 3) this.cram[index] = value & 0xeee;
        else if (code === 5 && index < 40) this.vsram[index] = value & 0x7ff;
    }

    private beginDMA(): void {
        const r = this.registers;
        const kind = !(r[23] & 128) ? "memory" : r[23] & 64 ? "copy" : "fill";
        if (kind === "copy" ? !(this.code & 16) : kind === "fill" ? this.code !== 1 :
            this.code !== 1 && this.code !== 3 && this.code !== 5) return;
        const remaining = (r[19] | (r[20] << 8)) || 65536;
        const source = r[21] | (r[22] << 8) | ((r[23] & 127) << 16);
        const slots = kind === "copy" ? 2 : kind === "fill" ? 1 : wordSlots(this.code);
        let start = this.time;
        if (kind === "memory") {
            for (const pending of this.fifo) {
                for (let i = 0; i < pending.slots; i++) start = this.nextSlot(start);
            }
            start = this.hooks.available?.(start) ?? start;
            let end = start;
            for (let i = 0; i < slots * remaining; i++) end = this.nextSlot(end, this.code !== 1);
            this.hooks.reserve?.(start, end - start);
        }
        this.dma = { kind, code: this.code, address: this.address, source, remaining,
            increment: r[15], start, slots, delayed: kind === "memory" && !!this.hooks.delayDMA?.(source << 1) };
        if (kind !== "fill") this.log(kind, remaining);
    }

    private transfer(dma: DMA): void {
        if (--dma.slots) return;
        const { kind, address, code, source } = dma;
        if (kind === "memory") {
            const data = this.hooks.memory?.(source << 1, this.time) ?? 0xffff;
            // SVP cartridge and CD Word RAM data arrives one transfer late. Leave the first destination untouched.
            if (dma.delayed) {
                if (dma.buffered !== undefined) this.store(code, address, dma.buffered);
                dma.buffered = data;
            } else this.store(code, address, data);
            dma.slots = wordSlots(code);
        } else if (kind === "fill") {
            this.vram[address ^ 1] = dma.seed!;
            dma.slots = 1;
        } else {
            this.vram[address ^ 1] = this.vram[(source & 0xffff) ^ 1];
            dma.slots = 2;
        }
        // The low 16 source bits wrap independently of the cartridge bank.
        dma.source = (source & 0x7f0000) | ((source + 1) & 0xffff);
        dma.address = (address + dma.increment) & 0xffff;
        this.address = dma.address;
        const r = this.registers;
        r[21] = dma.source;
        r[22] = dma.source >>> 8;
        r[19] = --dma.remaining;
        r[20] = dma.remaining >>> 8;
        if (!dma.remaining) {
            this.dma = undefined;
            this.log("complete", this.address);
        }
    }

    syncState(s: State): void {
        s.block(this.vram);
        s.block(this.cram);
        s.block(this.vsram);
        s.block(this.registers);
        this.renderer.syncState(s);
        this.commandPending = s.flag(this.commandPending);
        this.addressHigh = s.number(this.addressHigh);
        this.code = s.number(this.code);
        this.address = s.number(this.address);
        this.readSlots = s.number(this.readSlots);
        this.buffer = s.number(this.buffer);
        this.hvLatch = s.optional(this.hvLatch);
        this.time = s.int(this.time);
        this.flags = s.number(this.flags);
        this.hCounter = s.number(this.hCounter);
        this.horizontal = s.flag(this.horizontal);
        this.vertical = s.flag(this.vertical);
        this.level = s.number(this.level);
        this.lineWide = s.flag(this.lineWide);
        this.field = s.int(this.field, 1);
        this.width = s.choice(this.width, [256, 320]);
        this.visible = s.choice(this.visible, [224, 240]);
        this.interlace = s.choice(this.interlace, [0, 2, 4, 6]);
        const count = s.int(this.fifo.length, 4);
        for (let i = 0; i < count; i++) {
            const entry = this.fifo[i];
            const word = { address: s.int(entry?.address ?? 0), code: s.int(entry?.code ?? 0),
                value: s.int(entry?.value ?? 0), slots: s.int(entry?.slots ?? 0, 2) };
            if (s.loading) this.fifo.push(word);
        }
        if (s.flag(!!this.dma)) {
            const d = this.dma;
            const transfer: DMA = {
                kind: s.choice(d?.kind ?? "memory", ["memory", "copy", "fill"]),
                code: s.int(d?.code ?? 0), address: s.int(d?.address ?? 0), source: s.int(d?.source ?? 0),
                remaining: s.int(d?.remaining ?? 0, 65536), increment: s.int(d?.increment ?? 0),
                start: s.int(d?.start ?? 0), slots: s.int(d?.slots ?? 0, 2), seed: s.optional(d?.seed),
                delayed: s.flag(!!d?.delayed), buffered: s.optional(d?.buffered)
            };
            if (!transfer.remaining || !transfer.slots) throw new Error("Invalid DMA progress");
            if (s.loading) this.dma = transfer;
        }
        // A partially rendered frame may coexist with the last completed frame during active video.
        if (s.flag(!!this.pixels.length)) {
            if (s.loading) this.pixels = new Uint8Array(this.width * this.height * 4);
            s.block(this.pixels);
        }
        if (s.flag(!!this.frame)) {
            const frame = this.frame;
            const number = s.int(frame?.number ?? 0);
            const tick = s.int(frame?.tick ?? 0);
            const width = s.choice(frame?.width ?? 256, [256, 320]);
            const height = s.choice(frame?.height ?? 224, [224, 240, 448, 480]);
            const shared = s.flag(frame?.pixels === this.pixels);
            const pixels = shared ? this.pixels : frame?.pixels ?? new Uint8Array(width * height * 4);
            if (pixels.length !== width * height * 4) throw new Error("Invalid saved frame size");
            if (!shared) s.block(pixels);
            if (s.loading) this.frame = { number, tick, width, height, pixels };
        }
    }
}
