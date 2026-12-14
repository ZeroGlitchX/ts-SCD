/** Executes Motorola 68000 instructions, including prefetch, interrupts, traps and bus cycles. */
import type { State } from "./state.js";
import { hex } from "./bus.js";
import { divsClocks, divuClocks, popcount } from "./m68kTiming.js";

export interface CpuBus {
    read8(address: number): number;
    read16(address: number, kind?: "vector" | "fetch" | "read"): number;
    write8(address: number, value: number): void;
    write16(address: number, value: number): void;
    resetDevices?(): void;
    acknowledge?(level: number): void;
}

/** A device may signal BERR explicitly. Ordinary host errors remain diagnostics. */
export class BusError extends Error {
    constructor(readonly address: number, readonly access: "read" | "write" | "fetch") {
        super(`Bus error at ${hex(address, 6)}`);
    }
}

export interface Instruction {
    type: "instruction";
    pc: number;
    opcode: number;
    nextPC: number;
    clocks: number;
    elapsed: number;
    vector?: number;
}

const C = 1, V = 2, Z = 4, N = 8, X = 16, S = 0x2000, T = 0x8000;
const byte = (n: number) => (n << 24) >> 24;
const word = (n: number) => (n << 16) >> 16;
const mask = (size: number) => size === 1 ? 0xff : size === 2 ? 0xffff : 0xffffffff;
const sign = (size: number) => 1 << (size * 8 - 1);
const truncate = (v: number, size: number) => (v & mask(size)) >>> 0;
const alterable = (m: number, r: number) => m !== 1 && (m < 7 || r < 2);
const control = (m: number, r: number) => m === 2 || m === 5 || m === 6 || (m === 7 && r < 4);
const delta = (reg: number, size: number) => size === 1 && reg === 7 ? 2 : size;

interface Operand { mode: number; reg: number; size: number; address: number }
interface AccessError { address: number; status: number; ir: number }

class Trap {
    constructor(readonly vector: number, readonly pc: number, readonly access?: AccessError) {}
}

/** Original MC68000. PC points at the first of two prefetched words between instructions. */
export class M68k {
    readonly d = new Uint32Array(8);
    readonly a = new Uint32Array(8);
    readonly prefetch = new Uint16Array(2);
    pc = 0;
    sr = 0x2700;
    clocks = 0;
    stopped = false;
    fault: Error | null = null;
    private otherSP = 0;
    private start = 0;
    private op = 0;
    private fetched = false;
    private irq = 0;
    private level7 = false;
    private tracePending = false;

    constructor(private readonly bus: CpuBus, private readonly trace?: (event: Instruction) => void) {}

    get usp() { return this.sr & S ? this.otherSP : this.a[7]; }
    get ssp() { return this.sr & S ? this.a[7] : this.otherSP; }
    set usp(v: number) { if (this.sr & S) this.otherSP = v >>> 0; else this.a[7] = v; }
    set ssp(v: number) { if (this.sr & S) this.a[7] = v; else this.otherSP = v >>> 0; }

    private status(value: number): void {
        if ((this.sr ^ value) & S) [this.a[7], this.otherSP] = [this.otherSP, this.a[7]];
        this.sr = value & 0xa71f;
    }

    reset(epoch = 0): void {
        this.fault = null;
        this.irq = 0;
        this.level7 = this.tracePending = this.stopped = false;
        this.status(0x2700);
        this.clocks = epoch - 24; // Six reset transfers end at the execution epoch.
        this.a[7] = this.vector(0);
        this.pc = this.vector(1);
        this.prefetch[0] = this.fetch(this.pc);
        this.prefetch[1] = this.fetch(this.pc + 2);
    }

    setIRQ(level: number): void {
        if (!Number.isInteger(level) || level < 0 || level > 7) throw new RangeError("Invalid IRQ level");
        if (level === 7 && this.irq !== 7) this.level7 = true;
        this.irq = level;
    }

    private vector(n: number): number {
        this.clocks += 4;
        const high = this.bus.read16(n * 4, "vector");
        this.clocks += 4;
        return high * 65536 + this.bus.read16(n * 4 + 2, "vector");
    }

    private exception(trap: Trap, level = 0): void {
        const saved = this.sr;
        this.status((saved | S) & ~T);
        this.tracePending = this.stopped = false;
        if (level) {
            this.sr = (this.sr & ~0x700) | (level << 8);
            this.bus.acknowledge?.(level);
        }
        this.clocks += trap.access ? 10 : level ? 16 : trap.vector === 7 ? 2 : 6;
        this.a[7] -= 6;
        const sp = this.a[7];
        this.store(sp + 4, 2, trap.pc);
        this.store(sp, 2, saved);
        this.store(sp + 2, 2, trap.pc >>> 16);
        if (trap.access) {
            const { ir, address, status } = trap.access;
            this.a[7] -= 8;
            this.store(sp - 2, 2, ir);
            this.store(sp - 4, 2, address);
            this.store(sp - 8, 2, status);
            this.store(sp - 6, 2, address >>> 16);
        }
        this.jump(this.vector(trap.vector));
    }

    step(): number {
        if (this.fault) throw this.fault;
        const before = this.clocks;
        this.start = this.pc;
        this.op = this.prefetch[0];
        this.fetched = false;
        let vector: number | undefined;
        try {
            if (this.tracePending) {
                vector = 9;
                this.exception(new Trap(vector, this.pc));
            } else if (this.level7 || (this.irq < 7 && this.irq > ((this.sr >>> 8) & 7))) {
                const level = this.level7 ? 7 : this.irq;
                this.level7 = false;
                vector = 24 + level;
                this.exception(new Trap(vector, this.pc), level);
            } else if (this.stopped) {
                this.clocks += 4;
                return 4;
            } else {
                this.tracePending = !!(this.sr & T);
                this.pc = (this.pc + 2) >>> 0;
                try {
                    this.execute(this.op);
                    if (!this.fetched && !this.stopped) this.advance();
                } catch (cause) {
                    const trap = cause instanceof BusError ?
                        this.accessTrap(2, cause.address, cause.access === "write", cause.access === "fetch", this.pc) : cause;
                    if (!(trap instanceof Trap)) throw trap;
                    vector = trap.vector;
                    this.exception(trap);
                }
            }
        } catch (cause) {
            const message = cause instanceof Error ? cause.message : "Double fault during exception entry";
            this.fault = new Error(`68000 at ${hex(this.start, 6)}, opcode ${hex(this.op, 4)}, clock ${before}: ${message}`, { cause });
            throw this.fault;
        }
        const clocks = this.clocks - before;
        this.trace?.({ type: "instruction", pc: this.start, opcode: this.op, nextPC: this.pc,
            clocks, elapsed: this.clocks, ...(vector === undefined ? {} : { vector }) });
        return clocks;
    }

    private illegal(): never { throw new Trap(4, this.start); }
    private privileged(): void { if (!(this.sr & S)) throw new Trap(8, this.start); }

    private alignment(address: number, write: boolean, program = false, pc = this.pc): void {
        if (address & 1) throw this.accessTrap(3, address, write, program, pc);
    }

    private accessTrap(vector: number, address: number, write: boolean, program: boolean, pc: number): Trap {
        const ir = this.prefetch[0];
        const fc = (this.sr & S ? 4 : 0) | (program ? 2 : 1);
        const status = (ir & 0xffe0) | (write ? 0 : 16) | fc;
        return new Trap(vector, pc, { ir, status, address: address >>> 0 });
    }

    private fetch(address: number, pc = this.pc): number {
        this.clocks += 4;
        this.alignment(address, false, true, pc);
        return this.bus.read16(address, "fetch");
    }

    private advance(): void {
        this.prefetch[0] = this.prefetch[1];
        this.prefetch[1] = this.fetch(this.pc + 2);
        this.fetched = true;
    }

    private extension(): number {
        const value = this.prefetch[1];
        this.pc = (this.pc + 2) >>> 0;
        this.prefetch[1] = this.fetch(this.pc);
        return value;
    }

    private jump(target: number, pc = this.pc): void {
        this.prefetch[0] = this.fetch(target, pc);
        this.pc = target >>> 0;
        this.prefetch[1] = this.fetch(target + 2);
        this.fetched = true;
    }

    private load(address: number, size: number, pc = this.pc, program = false, lowFirst = false): number {
        this.clocks += 4;
        if (size === 1) return this.bus.read8(address);
        this.alignment(lowFirst ? address + 2 : address, false, program, pc);
        if (lowFirst) {
            const low = this.bus.read16(address + 2);
            this.clocks += 4;
            return this.bus.read16(address) * 65536 + low;
        }
        const high = this.bus.read16(address);
        if (size === 2) return high;
        this.clocks += 4;
        return high * 65536 + this.bus.read16(address + 2);
    }

    private store(address: number, size: number, value: number, reverse = false, pc = this.pc): void {
        this.clocks += 4;
        if (size === 1) return this.bus.write8(address, value & 0xff);
        if (size === 4 && reverse) {
            this.alignment(address + 2, true, false, pc);
            this.bus.write16(address + 2, value & 0xffff);
            this.clocks += 4;
            this.bus.write16(address, value >>> 16);
            return;
        }
        this.alignment(address, true, false, pc);
        if (size === 4) {
            this.bus.write16(address, value >>> 16);
            this.clocks += 4;
            address += 2;
        }
        this.bus.write16(address, value & 0xffff);
    }

    private push(value: number): void {
        this.a[7] -= 4;
        this.store(this.a[7], 4, value);
    }

    private pop(size: number): number {
        const value = this.load(this.a[7], size);
        this.a[7] += size;
        return value;
    }

    private index(base: number, ext: number): number {
        const value = (ext & 0x8000 ? this.a : this.d)[(ext >>> 12) & 7];
        return (base + byte(ext) + (ext & 0x800 ? value : word(value))) >>> 0;
    }

    // Decode once for read-modify-write.
    private ea(mode: number, reg: number, size: number, predecrementCost = 2): Operand {
        let address = this.a[reg];
        switch (mode) {
            case 4:
                this.clocks += predecrementCost;
                address -= delta(reg, size);
                break;
            case 5: address += word(this.extension()); break;
            case 6:
                this.clocks += 2;
                address = this.index(address, this.extension());
                break;
            case 7:
                switch (reg) {
                    case 0: address = word(this.extension()); break;
                    case 1: address = this.extension() * 65536 + this.extension(); break;
                    case 2: address = this.pc + word(this.extension()); break;
                    case 3:
                        this.clocks += 2;
                        address = this.index(this.pc, this.extension());
                        break;
                    case 4:
                        address = size === 4 ? this.extension() * 65536 + this.extension() : this.extension();
                        break;
                    default: this.illegal();
                }
        }
        return { mode, reg, size, address: address >>> 0 };
    }

    private update(e: Operand): void {
        if (e.mode === 3) this.a[e.reg] = e.address + delta(e.reg, e.size);
        if (e.mode === 4) this.a[e.reg] = e.address;
    }

    private read(e: Operand, pair?: "source" | "destination"): number {
        if (e.mode < 2) return truncate((e.mode ? this.a : this.d)[e.reg], e.size);
        if (e.mode === 7 && e.reg === 4) return truncate(e.address, e.size);
        // The saved PC reflects the address-generation phase when a transfer faults.
        const relative = e.mode === 7 && (e.reg === 2 || e.reg === 3);
        const offset = pair || (e.mode === 4 && e.size === 2) ? 2 :
            relative || e.mode === 5 || e.mode === 6 ? -2 : 0;
        if (pair && e.mode === 3) {
            if (pair === "source") this.a[e.reg] += Math.min(2, delta(e.reg, e.size));
        } else if (pair ? e.size === 2 : e.mode === 4 || e.size === 2) this.update(e);
        const value = this.load(e.address, e.size, this.pc + offset, relative, !!pair && e.mode === 4 && e.size === 4);
        this.update(e);
        return value;
    }

    private put(reg: number, size: number, value: number): void {
        this.d[reg] = (this.d[reg] & ~mask(size)) | (value & mask(size));
    }

    private write(e: Operand, value: number, move = false): void {
        if (e.mode === 0) return this.put(e.reg, e.size, value);
        if (e.mode === 1) { this.a[e.reg] = value; return; }
        if (!move || e.mode === 4) this.advance();
        this.store(e.address, e.size, value, e.mode === 4 || !move);
        this.update(e);
    }

    private nz(value: number, size: number): number {
        value = truncate(value, size);
        this.sr = (this.sr & ~15) | (value === 0 ? Z : value & sign(size) ? N : 0);
        return value;
    }

    private arithmetic(dst: number, src: number, size: number, sub: boolean, extend = false, cmp = false): number {
        dst = truncate(dst, size);
        src = truncate(src, size);
        const old = this.sr;
        const operand = src + (extend && (old & X) ? 1 : 0);
        const raw = sub ? dst - operand : dst + operand;
        const result = this.nz(raw, size);
        if (extend && !(old & Z)) this.sr &= ~Z;
        if (((dst ^ result) & (sub ? dst ^ src : ~(dst ^ src))) & sign(size)) this.sr |= V;
        if (raw < 0 || raw > mask(size)) this.sr |= C;
        if (!cmp) this.sr = (this.sr & ~X) | ((this.sr & C) << 4);
        return result;
    }

    private condition(code: number): boolean {
        const c = !!(this.sr & C), v = !!(this.sr & V), z = !!(this.sr & Z), n = !!(this.sr & N);
        let test: boolean;
        switch (code >> 1) {
            case 0: test = true; break;
            case 1: test = !(c || z); break;
            case 2: test = !c; break;
            case 3: test = !z; break;
            case 4: test = !v; break;
            case 5: test = !n; break;
            case 6: test = n === v; break;
            default: test = !z && n === v;
        }
        return code & 1 ? !test : test;
    }

    private execute(op: number): void {
        const m = (op >>> 3) & 7, r = op & 7, n = (op >>> 9) & 7;
        const size = 1 << ((op >>> 6) & 3);
        const group = op >>> 12;
        switch (group) {
            case 0: return this.immediate(op, m, r, n, size);
            case 1: case 2: case 3: return this.move(op, m, r, n, group);
            case 4: return this.misc(op, m, r, n, size);
            case 5: return this.quick(op, m, r, n, size);
            case 6: {
                const cc = (op >>> 8) & 15;
                const short = op & 255;
                if (cc !== 1 && !this.condition(cc)) {
                    this.clocks += 4;
                    if (!short) this.extension();
                    return;
                }
                const target = this.pc + (short ? byte(op) : word(this.prefetch[1]));
                this.clocks += 2;
                if (cc === 1) this.push(this.pc + (short ? 0 : 2));
                this.jump(target, cc === 1 ? target : this.pc);
                return;
            }
            case 7:
                if (op & 0x100) this.illegal();
                this.d[n] = this.nz(byte(op), 4);
                return;
            case 10: case 15: throw new Trap(group === 10 ? 10 : 11, this.start);
            case 14: return this.shift(op, m, r, n, size);
            default: return this.binary(op, m, r, n, size);
        }
    }

    private move(op: number, m: number, r: number, n: number, group: number): void {
        const width = group === 2 ? 4 : group === 3 ? 2 : 1;
        const dest = (op >>> 6) & 7;
        if ((width === 1 && (m === 1 || dest === 1)) || (dest === 7 && n > 1)) this.illegal();
        const value = this.read(this.ea(m, r, width));
        if (dest === 1) {
            this.a[n] = width === 2 ? word(value) : value;
        } else {
            const direct = m < 2 || (m === 7 && r === 4);
            const absolute = dest === 7 && n === 1;
            const savedPC = this.pc + (absolute && direct ? 4 : 2);
            // Memory to absolute long defers the last extension fetch until after the write.
            if (absolute && !direct) {
                const address = this.extension() * 65536 + this.prefetch[1];
                this.nz(value, width === 4 && (address & 1) ? 2 : width);
                this.store(address, width, value, false, savedPC);
                this.extension();
                return;
            }
            const target = this.ea(dest, n, width, 0);
            if (dest >= 2 && width > 1 && (target.address & 1)) {
                // A fault on the first half of MOVE.L may precede the final CCR update.
                if (width === 2 || dest >= 4) {
                    const pending = direct && width === 4 && (dest === 5 || dest === 6) ? this.sr & (C | V) : 0;
                    this.nz(value, width);
                    this.sr |= pending;
                } else if (!direct) this.nz(value, 2);
                if (dest === 4) {
                    if (width === 2) { this.update(target); this.advance(); }
                    else this.fetch(this.pc + 2);
                }
                return this.store(target.address, width, value, dest === 4, savedPC);
            }
            this.write(target, this.nz(value, width), true);
        }
    }

    private immediate(op: number, m: number, r: number, n: number, size: number): void {
        if ((op & 0xf138) === 0x0108) { // MOVEP, alternating byte lanes
            const base = this.a[r] + word(this.extension());
            const count = op & 64 ? 4 : 2;
            let value = 0;
            for (let i = 0; i < count; i++) {
                if (op & 128) this.store(base + i * 2, 1, this.d[n] >>> (8 * (count - i - 1)));
                else value = value * 256 + this.load(base + i * 2, 1);
            }
            if (!(op & 128)) this.put(n, count, value);
            return;
        }
        if ((op & 0x100) || n === 4) {
            const kind = (op >>> 6) & 3;
            const dynamic = op & 0x100;
            if (m === 1 || (kind && !alterable(m, r)) || (!dynamic && m === 7 && r === 4)) this.illegal();
            const index = (dynamic ? this.d[n] : this.extension()) & (m === 0 ? 31 : 7);
            const bit = 1 << index;
            const dest = this.ea(m, r, m === 0 ? 4 : 1);
            const value = this.read(dest);
            this.sr = (this.sr & ~Z) | (value & bit ? 0 : Z);
            if (m === 0) this.clocks += 2 + (kind === 2 ? 2 : 0) + (kind && index > 15 ? 2 : 0);
            if (m === 7 && r === 4) this.clocks += 2;
            if (kind) this.write(dest, kind === 1 ? value ^ bit : kind === 2 ? value & ~bit : value | bit);
            return;
        }
        if (m === 7 && r === 4 && (n === 0 || n === 1 || n === 5) && size <= 2) {
            if (size === 2) this.privileged();
            const data = this.extension();
            const value = n === 0 ? this.sr | data : n === 1 ? this.sr & data : this.sr ^ data;
            this.clocks += 8;
            this.status(size === 1 ? (this.sr & 0xff00) | (value & 0xff) : value);
            this.prefetch[1] = this.fetch(this.pc);
            return;
        }
        if (!alterable(m, r) || n === 7 || size === 8) this.illegal();
        const src = this.read(this.ea(7, 4, size));
        const dest = this.ea(m, r, size);
        const value = this.read(dest);
        if (size === 4 && m === 0) this.clocks += n === 6 ? 2 : 4;
        if (n === 6) {
            this.arithmetic(value, src, size, true, false, true);
            return;
        }
        const result = n === 2 || n === 3 ? this.arithmetic(value, src, size, n === 2) :
            this.nz(n === 0 ? value | src : n === 1 ? value & src : value ^ src, size);
        this.write(dest, result);
    }

    private quick(op: number, m: number, r: number, n: number, size: number): void {
        if (size === 8) {
            const test = this.condition((op >>> 8) & 15);
            if (m === 1) { // DBcc
                const target = this.pc + word(this.prefetch[1]);
                if (!test) {
                    this.clocks += 2;
                    if (target & 1) this.fetch(target, this.pc + 2);
                    this.put(r, 2, this.d[r] - 1);
                    if ((this.d[r] & 0xffff) !== 0xffff) {
                        this.jump(target);
                        return;
                    }
                }
                this.clocks += 4;
                this.extension();
                return;
            }
            if (!alterable(m, r)) this.illegal();
            const dest = this.ea(m, r, 1);
            this.read(dest);
            if (test && m === 0) this.clocks += 2;
            this.write(dest, test ? 255 : 0);
            return;
        }
        const sub = !!(op & 0x100);
        if (m === 1) {
            if (size === 1) this.illegal();
            this.a[r] += (sub ? -1 : 1) * (n || 8);
            this.clocks += 4;
            return;
        }
        if (!alterable(m, r)) this.illegal();
        const dest = this.ea(m, r, size);
        const value = this.read(dest);
        if (!m && size === 4) this.clocks += 4;
        this.write(dest, this.arithmetic(value, n || 8, size, sub));
    }

    private misc(op: number, m: number, r: number, n: number, size: number): void {
        if ((op & 0xff00) === 0x4e00) return this.system(op, m, r);
        if ((op & 0xf1c0) === 0x41c0) { // LEA
            if (!control(m, r)) this.illegal();
            this.a[n] = this.ea(m, r, 4).address;
            if (m === 6 || (m === 7 && r === 3)) this.clocks += 2;
            return;
        }
        if ((op & 0xf1c0) === 0x4180) { // CHK
            if (m === 1) this.illegal();
            const limit = word(this.read(this.ea(m, r, 2)));
            const value = word(this.d[n]);
            this.nz(value, 2);
            if (value < 0 || value > limit) {
                this.clocks += value < 0 && word(limit - value) >= 0 ? 6 : 4;
                throw new Trap(6, this.pc);
            }
            this.clocks += 6;
            return;
        }
        if (op & 0x100) this.illegal();
        if ((op & 0xffc0) === 0x4840) {
            if (!m) { // SWAP
                this.d[r] = this.nz((this.d[r] << 16) | (this.d[r] >>> 16), 4);
            } else {
                if (!control(m, r)) this.illegal();
                const address = this.ea(m, r, 4).address;
                if (m === 6 || (m === 7 && r === 3)) this.clocks += 2;
                if (m !== 7 || r > 1) this.advance();
                this.push(address);
            }
            return;
        }
        if ((op & 0xffb8) === 0x4880) {
            if (op & 64) this.d[r] = this.nz(word(this.d[r]), 4);
            else this.put(r, 2, this.nz(byte(this.d[r]), 2));
            return;
        }
        if ((op & 0xfb80) === 0x4880) return this.movem(op, m, r);
        if (size === 8 && n <= 3) {
            if (n === 0) { // MOVE from SR
                if (!alterable(m, r)) this.illegal();
                const dest = this.ea(m, r, 2);
                if (!m) this.clocks += 2;
                else this.read(dest);
                this.write(dest, this.sr);
            } else {
                if (n === 1 || m === 1) this.illegal();
                if (n === 3) this.privileged();
                const value = this.read(this.ea(m, r, 2));
                this.clocks += 4;
                this.status(n === 3 ? value : (this.sr & 0xff00) | (value & 0xff));
                this.prefetch[1] = this.fetch(this.pc);
            }
            return;
        }
        if (!alterable(m, r) || n > 5) this.illegal();
        if (size === 8) { // TAS
            if (n !== 5) this.illegal();
            const dest = this.ea(m, r, 1);
            const value = this.nz(this.read(dest), 1);
            if (m) this.clocks += 2;
            if (m) this.store(dest.address, 1, value | 128);
            else this.put(r, 1, value | 128);
            return;
        }
        const dest = this.ea(m, r, size);
        const value = this.read(dest);
        if (n === 5) { this.nz(value, size); return; } // TST
        if (n === 4) {
            if (size !== 1) this.illegal();
            if (m === 0) this.clocks += 2;
            this.write(dest, this.bcd(0, value, true));
            return;
        }
        if (size === 4 && !m) this.clocks += 2;
        const result = n === 1 ? this.nz(0, size) : n === 3 ? this.nz(~value, size) :
            this.arithmetic(0, value, size, true, n === 0);
        this.write(dest, result);
    }

    private movem(op: number, m: number, r: number): void {
        const fromMemory = !!(op & 0x400);
        const size = op & 64 ? 4 : 2;
        if (fromMemory ? !control(m, r) && m !== 3 : !(m === 4 || (control(m, r) && alterable(m, r)))) this.illegal();
        const list = this.extension();
        let address = m === 4 ? this.a[r] : this.ea(m, r, size).address;
        for (let i = 0; i < 16; i++) {
            if (!(list & (1 << i))) continue;
            const index = m === 4 ? 15 - i : i;
            const regs = index < 8 ? this.d : this.a;
            if (fromMemory) {
                const value = this.load(address, size, this.pc + 2, m === 7 && r >= 2);
                regs[index & 7] = size === 2 ? word(value) : value;
            } else {
                if (m === 4) address -= size;
                this.store(address, size, regs[index & 7], m === 4, this.pc + 2);
            }
            if (m !== 4) address += size;
        }
        if (fromMemory) this.load(address, 2); // final discarded read
        if (m === 3 || m === 4) this.a[r] = address;
    }

    private system(op: number, m: number, r: number): void {
        if (op & 0x80) { // JMP / JSR consume their last extension without speculative fall-through
            if (!control(m, r)) this.illegal();
            let target = this.a[r];
            if (m === 7 && r === 1) target = this.extension() * 65536 + this.prefetch[1];
            else if (m === 7 && r === 0) target = word(this.prefetch[1]);
            else if (m !== 2) {
                const base = m === 7 ? this.pc : target;
                target = m === 6 || (m === 7 && r === 3) ?
                    this.index(base, this.prefetch[1]) : base + word(this.prefetch[1]);
            }
            if (m !== 2 && !(m === 7 && r === 1)) this.clocks += m === 6 || (m === 7 && r === 3) ? 6 : 2;
            const ret = this.pc + (m === 2 ? 0 : 2);
            this.prefetch[0] = this.fetch(target, op & 64 ? this.start + 2 : ret);
            if (!(op & 64)) this.push(ret);
            this.pc = target >>> 0;
            this.prefetch[1] = this.fetch(target + 2);
            this.fetched = true;
            return;
        }
        if ((op & 0xfff0) === 0x4e40) throw new Trap(32 + (op & 15), this.pc);
        switch (op & 0xfff8) {
            case 0x4e50: { // LINK
                const displacement = word(this.extension());
                this.push(this.a[r]);
                this.a[r] = this.a[7];
                this.a[7] += displacement;
                return;
            }
            case 0x4e58: { // UNLK
                const address = this.a[r];
                const value = this.load(address, 4, this.pc + 2);
                this.a[7] = address + 4;
                this.a[r] = value;
                return;
            }
            case 0x4e60: this.privileged(); this.usp = this.a[r]; return;
            case 0x4e68: this.privileged(); this.a[r] = this.usp; return;
        }
        switch (op) {
            case 0x4e70: this.privileged(); this.bus.resetDevices?.(); this.clocks += 128; return;
            case 0x4e71: return;
            case 0x4e72:
                this.privileged();
                this.status(this.prefetch[1]);
                this.pc = (this.pc + 2) >>> 0;
                this.clocks += 4;
                this.stopped = true;
                return;
            case 0x4e73: case 0x4e77: { // RTE / RTR
                if (op === 0x4e73) this.privileged();
                const sr = this.pop(2);
                const pc = this.pop(4);
                this.status(op === 0x4e73 ? sr : (this.sr & 0xff00) | (sr & 0xff));
                this.jump(pc);
                return;
            }
            case 0x4e75: this.jump(this.pop(4)); return;
            case 0x4e76:
                this.advance();
                if (this.sr & V) throw new Trap(7, this.pc);
                return;
            default: this.illegal();
        }
    }

    private bcd(dst: number, src: number, sub: boolean): number {
        const extend = this.sr & X ? 1 : 0;
        const raw = sub ? dst - src - extend : dst + src + extend;
        const low = sub ? (dst & 15) - (src & 15) - extend : (dst & 15) + (src & 15) + extend;
        let value = raw;
        if (sub && low < 0) value -= 6;
        if (!sub && low > 9) value += 6;
        const carry = sub ? value < 0 : value > 0x9f;
        if (sub ? raw < 0 : carry) value += sub ? -0x60 : 0x60;
        const overflow = sub ? raw & ~value : ~raw & value;
        this.sr = (this.sr & ~31) | (carry ? X | C : 0) | (value & 128 ? N : 0) |
            (overflow & 128 ? V : 0) | ((value & 255) ? 0 : this.sr & Z);
        return value;
    }

    private binary(op: number, m: number, r: number, n: number, size: number): void {
        const group = op >>> 12;
        const reverse = !!(op & 256);
        const fast = m < 2 || (m === 7 && r === 4);
        if (size === 8) {
            if (group === 8 || group === 12) {
                if (m === 1) this.illegal();
                const operand = this.read(this.ea(m, r, 2));
                if (group === 8) this.divide(n, operand, reverse);
                else {
                    const product = reverse ? word(this.d[n]) * word(operand) : (this.d[n] & 65535) * operand;
                    this.clocks += 34 + 2 * popcount(reverse ? (operand ^ (operand << 1)) & 65535 : operand);
                    this.d[n] = this.nz(product, 4);
                }
            } else {
                const operand = this.read(this.ea(m, r, reverse ? 4 : 2));
                const value = reverse ? operand : word(operand);
                if (group === 11) {
                    this.arithmetic(this.a[n], value, 4, true, false, true);
                    this.clocks += 2;
                } else {
                    this.a[n] += group === 9 ? -value : value;
                    this.clocks += reverse && !fast ? 2 : 4;
                }
            }
            return;
        }

        if (group === 12 && reverse && (op & 0xf1f8) >= 0xc140 && (m === 0 || m === 1)) {
            const pair = op & 0xf1f8;
            if (pair !== 0xc140 && pair !== 0xc148 && pair !== 0xc188) this.illegal();
            const left = pair === 0xc148 ? this.a : this.d;
            const right = pair === 0xc140 ? this.d : this.a;
            [left[n], right[r]] = [right[r], left[n]];
            this.clocks += 2;
            return;
        }
        if (reverse && m < 2 && group !== 11 && (size === 1 || group === 9 || group === 13)) {
            // ABCD / SBCD / ADDX / SUBX
            const decimal = group === 8 || group === 12;
            const sub = group === 8 || group === 9;
            const src = this.read(this.ea(m * 4, r, size), "source");
            const dest = this.ea(m * 4, n, size, 0);
            const value = this.read(dest, "destination");
            if (!m) this.clocks += decimal ? 2 : size === 4 ? 4 : 0;
            const result = decimal ? this.bcd(value, src, sub) : this.arithmetic(value, src, size, sub, true);
            if (m && size === 4) {
                this.store(dest.address + 2, 2, result);
                this.advance();
                this.store(dest.address, 2, result >>> 16);
            } else this.write(dest, result);
            return;
        }
        if (group === 11 && reverse && m === 1) { // CMPM
            const source = this.read(this.ea(3, r, size), "source");
            this.arithmetic(this.read(this.ea(3, n, size), "destination"), source, size, true, false, true);
            return;
        }
        if (reverse && (!alterable(m, r) || (m === 0 && group !== 11))) this.illegal();
        if (m === 1 && (size === 1 || group === 8 || group === 12)) this.illegal();
        const ea = this.ea(m, r, size);
        const operand = this.read(ea);
        const reg = this.d[n];
        if (group === 11 && !reverse) {
            if (size === 4) this.clocks += 2;
            this.arithmetic(reg, operand, size, true, false, true);
            return;
        }
        const dest = reverse ? ea : this.ea(0, n, size);
        if (size === 4 && !dest.mode) this.clocks += fast ? 4 : 2;
        const result = group === 9 || group === 13 ?
            this.arithmetic(reverse ? operand : reg, reverse ? reg : operand, size, group === 9) :
            this.nz(group === 8 ? operand | reg : group === 11 ? operand ^ reg : operand & reg, size);
        this.write(dest, result);
    }

    private divide(n: number, operand: number, signed: boolean): void {
        const divisor = signed ? word(operand) : operand;
        const dividend = signed ? this.d[n] | 0 : this.d[n];
        this.sr &= ~15;
        if (!divisor) {
            this.clocks += 4;
            throw new Trap(5, this.pc);
        }
        const quotient = Math.trunc(dividend / divisor);
        this.clocks += (signed ? divsClocks(dividend, divisor, quotient) : divuClocks(dividend, divisor)) - 4;
        if (signed ? quotient < -32768 || quotient > 32767 : quotient > 65535) {
            this.sr |= V | N;
        } else {
            this.d[n] = ((dividend % divisor) << 16) | this.nz(quotient, 2);
        }
    }

    private shift(op: number, m: number, r: number, n: number, size: number): void {
        const memory = size === 8;
        if (memory && (m < 2 || !alterable(m, r) || n > 3)) this.illegal();
        const left = op & 256;
        const kind = memory ? n : (op >>> 3) & 3;
        const count = memory ? 1 : op & 32 ? this.d[n] & 63 : n || 8;
        if (!memory) this.clocks += (size === 4 ? 4 : 2) + 2 * count;
        else size = 2;
        const dest = this.ea(memory ? m : 0, r, size);
        let value = this.read(dest);
        const top = sign(size);
        let x = this.sr & X ? 1 : 0;
        let carry = kind === 2 ? x : 0;
        let overflow = false;
        for (let i = 0; i < count; i++) {
            carry = left ? (value & top ? 1 : 0) : value & 1;
            const insert = kind === 3 ? carry : kind === 2 ? x : kind === 0 && !left && (value & top) ? 1 : 0;
            if (left) {
                const previous = value;
                value = truncate((value << 1) | insert, size);
                if (kind === 0 && ((previous ^ value) & top)) overflow = true;
            } else {
                value = (value >>> 1) | (insert ? top : 0);
            }
            if (kind !== 3) x = carry;
        }
        this.sr = (this.sr & ~X) | (x << 4);
        this.nz(value, size);
        this.sr |= carry | (overflow ? V : 0);
        this.write(dest, value);
    }

    /** Save or restore the instruction boundary when an external bus withholds DTACK. */
    copyRegisters(cpu: M68k): void {
        this.d.set(cpu.d);
        this.a.set(cpu.a);
        this.prefetch.set(cpu.prefetch);
        this.pc = cpu.pc;
        this.sr = cpu.sr;
        this.clocks = cpu.clocks;
        this.otherSP = cpu.otherSP;
        this.irq = cpu.irq;
        this.level7 = cpu.level7;
        this.stopped = cpu.stopped;
        this.tracePending = cpu.tracePending;
        this.fault = cpu.fault;
    }

    syncState(s: State): void {
        s.block(this.d);
        s.block(this.a);
        s.block(this.prefetch);
        this.pc = s.int(this.pc);
        this.sr = s.int(this.sr);
        this.clocks = s.int(this.clocks);
        this.stopped = s.flag(this.stopped);
        this.otherSP = s.int(this.otherSP);
        this.start = s.number(this.start);
        this.op = s.number(this.op);
        this.fetched = s.flag(this.fetched);
        this.irq = s.int(this.irq, 7);
        this.level7 = s.flag(this.level7);
        this.tracePending = s.flag(this.tracePending);
    }
}
