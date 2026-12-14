/** Executes Z80 sound CPU instructions as resumable bus cycles. */
import { S, Z, H, XY, PV, N, C, sz, parity, addFlags, subFlags, blockXY, blockIOFlags } from "./z80Flags.js";

export interface Z80Bus {
    read(address: number, kind: "fetch" | "read"): number;
    write(address: number, value: number): void;
    input(port: number): number;
    output(port: number, value: number): void;
    acknowledge?(kind: "irq" | "nmi"): number;
}

export interface Z80Cycle {
    kind: "fetch" | "read" | "write" | "input" | "output" | "irq" | "nmi";
    address: number;
    states: number;
    value?: number;
}

type Sequence<T> = Generator<Z80Cycle, T, number>;
type Index = "ix" | "iy" | null;
const signed = (byte: number) => (byte << 24) >> 24;
const CONDITIONS = [Z, C, PV, S];

export class Z80 {
    readonly state = {
        pc: 0, sp: 0, a: 0, f: 0, b: 0, c: 0, d: 0, e: 0, h: 0, l: 0,
        afAlt: 0, bcAlt: 0, deAlt: 0, hlAlt: 0, ix: 0, iy: 0, i: 0, r: 0,
        im: 0, iff1: false, iff2: false, eiDelay: false, halted: false,
        // WZ is the internal address latch. Q tracks flag writes, P tracks LD A,I/R.
        wz: 0, q: 0, p: false, irq: false, nmiPending: false
    };
    tStates = 0;
    private index: Index = null;
    private previousQ = 0;

    constructor(private readonly bus: Z80Bus) {}

    private get bc() { return (this.state.b << 8) | this.state.c; }
    private set bc(n: number) { this.state.b = (n >>> 8) & 255; this.state.c = n & 255; }
    private get de() { return (this.state.d << 8) | this.state.e; }
    private set de(n: number) { this.state.d = (n >>> 8) & 255; this.state.e = n & 255; }
    private get hl() { return (this.state.h << 8) | this.state.l; }
    private set hl(n: number) { this.state.h = (n >>> 8) & 255; this.state.l = n & 255; }
    private get af() { return (this.state.a << 8) | this.state.f; }
    private set af(n: number) { this.state.a = n >>> 8; this.state.f = n & 255; }

    // DD/FD substitute IX/IY for HL only in instructions that use the index prefix.
    private get pairHL() { return this.index ? this.state[this.index] : this.hl; }
    private set pairHL(n: number) {
        if (this.index) this.state[this.index] = n & 0xffff;
        else this.hl = n;
    }

    private pair(code: number): number {
        switch (code) {
            case 0: return this.bc;
            case 1: return this.de;
            case 2: return this.pairHL;
            default: return this.state.sp;
        }
    }

    private setPair(code: number, value: number): void {
        switch (code) {
            case 0: this.bc = value; break;
            case 1: this.de = value; break;
            case 2: this.pairHL = value; break;
            case 3: this.state.sp = value & 0xffff; break;
        }
    }

    // Code 6 denotes memory. Its displacement, if any, is consumed by the caller.
    private reg(code: number, index = this.index): number {
        const s = this.state;
        switch (code) {
            case 0: return s.b;
            case 1: return s.c;
            case 2: return s.d;
            case 3: return s.e;
            case 4: return index ? s[index] >>> 8 : s.h;
            case 5: return index ? s[index] & 255 : s.l;
            case 7: return s.a;
            default: throw new Error("Invalid Z80 register");
        }
    }

    private setReg(code: number, value: number, index = this.index): void {
        const s = this.state;
        switch (code) {
            case 0: s.b = value; break;
            case 1: s.c = value; break;
            case 2: s.d = value; break;
            case 3: s.e = value; break;
            case 4:
                if (index) s[index] = (value << 8) | (s[index] & 255);
                else s.h = value;
                break;
            case 5:
                if (index) s[index] = (s[index] & 0xff00) | value;
                else s.l = value;
                break;
            case 7: s.a = value; break;
            default: throw new Error("Invalid Z80 register");
        }
    }

    private flags(value: number): void {
        this.state.q = this.state.f = value;
    }

    // A bus callback observes the first T-state of its cycle. Internal cycles
    // are charged at the point they occur, before any subsequent bus access.
    private refresh(): void {
        const r = this.state.r;
        this.state.r = (r & 0x80) | ((r + 1) & 0x7f);
    }

    private *fetch(): Sequence<number> {
        const value = yield { kind: "fetch", address: this.state.pc, states: 4 };
        this.tStates += 4;
        this.refresh();
        this.state.pc = (this.state.pc + 1) & 0xffff;
        return value;
    }

    private *read(address: number): Sequence<number> {
        const value = yield { kind: "read", address: address & 0xffff, states: 3 };
        this.tStates += 3;
        return value;
    }

    private *write(address: number, value: number): Sequence<void> {
        yield { kind: "write", address: address & 0xffff, value: value & 255, states: 3 };
        this.tStates += 3;
    }

    private *input(port: number): Sequence<number> {
        const value = yield { kind: "input", address: port, states: 4 };
        this.tStates += 4;
        return value;
    }

    private *output(port: number, value: number): Sequence<void> {
        yield { kind: "output", address: port, value, states: 4 };
        this.tStates += 4;
    }

    private *nextByte(): Sequence<number> {
        const value = yield* this.read(this.state.pc);
        this.state.pc = (this.state.pc + 1) & 0xffff;
        return value;
    }

    private *nextWord(): Sequence<number> {
        const low = yield* this.nextByte();
        return low | ((yield* this.nextByte()) << 8);
    }

    private *readWord(address: number): Sequence<number> {
        return (yield* this.read(address)) | ((yield* this.read(address + 1)) << 8);
    }

    private *writeWord(address: number, value: number): Sequence<void> {
        yield* this.write(address, value);
        yield* this.write(address + 1, value >>> 8);
    }

    private *indirect(delay = 5): Sequence<number> {
        if (!this.index) return this.hl;
        this.state.wz = (this.pairHL + signed(yield* this.nextByte())) & 0xffff;
        this.tStates += delay;
        return this.state.wz;
    }

    private *push(value: number): Sequence<void> {
        const s = this.state;
        s.sp = (s.sp - 1) & 0xffff;
        yield* this.write(s.sp, value >>> 8);
        s.sp = (s.sp - 1) & 0xffff;
        yield* this.write(s.sp, value);
    }

    private *pop(): Sequence<number> {
        const value = yield* this.readWord(this.state.sp);
        this.state.sp = (this.state.sp + 2) & 0xffff;
        return value;
    }

    private jump(address: number): void {
        this.state.pc = this.state.wz = address & 0xffff;
    }

    private condition(code: number): boolean {
        return Boolean(this.state.f & CONDITIONS[code >> 1]) === Boolean(code & 1);
    }

    setIRQ(asserted: boolean): void { this.state.irq = asserted; }
    requestNMI(): void { this.state.nmiPending = true; }

    /** One instruction, one block iteration, one interrupt entry or one halted M1. */
    step(): number {
        const sequence = this.instruction();
        let current = sequence.next();
        while (!current.done) {
            const { kind, address, value } = current.value;
            let data = 0;
            switch (kind) {
                case "read": case "fetch": data = this.bus.read(address, kind); break;
                case "write": this.bus.write(address, value!); break;
                case "input": data = this.bus.input(address); break;
                case "output": this.bus.output(address, value!); break;
                case "nmi": case "irq": data = this.bus.acknowledge?.(kind) ?? 0xff; break;
            }
            current = sequence.next(data);
        }
        return current.value;
    }

    /** Suspend before each machine cycle. The caller supplies data at transfer completion. */
    *instruction(): Sequence<number> {
        const start = this.tStates;
        const s = this.state;
        const irq = s.irq && s.iff1 && !s.eiDelay;
        const nmi = s.nmiPending;
        this.previousQ = s.q;
        s.q = 0;
        s.eiDelay = false;
        if (s.p && (irq || nmi)) s.f &= ~PV;
        s.p = false;
        if (nmi || irq) {
            yield* this.interrupt(nmi);
        } else if (s.halted) {
            yield { kind: "fetch", address: s.pc, states: 4 };
            this.refresh();
            this.tStates += 4;
        } else {
            yield* this.decode(yield* this.fetch());
        }
        return this.tStates - start;
    }

    private *interrupt(nmi: boolean): Sequence<void> {
        const s = this.state;
        s.halted = false;
        s.iff1 = false;
        if (nmi) s.nmiPending = false;
        else s.iff2 = false;
        const vector = yield { kind: nmi ? "nmi" : "irq", address: s.pc, states: nmi ? 5 : s.im === 0 ? 6 : 7 };
        this.refresh();
        if (!nmi && s.im === 0) {
            // The device supplies the opcode instead of a normal M1 fetch.
            this.tStates += 6;
            yield* this.decode(vector);
            return;
        }
        this.tStates += nmi ? 5 : 7;
        yield* this.push(s.pc);
        if (nmi) this.jump(0x66);
        else if (s.im === 1) this.jump(0x38);
        else this.jump(yield* this.readWord((s.i << 8) | vector));
    }

    private *decode(op: number): Sequence<void> {
        this.index = null;
        // Last prefix wins. An entire address space of prefixes cannot retire.
        for (let count = 0; op === 0xdd || op === 0xfd; count++) {
            if (count === 0x10000) throw new Error("Z80 prefix stream spans the address space");
            this.index = op === 0xdd ? "ix" : "iy";
            this.previousQ = 0;
            op = yield* this.fetch();
        }
        if (op === 0xed) {
            this.index = null;
            yield* this.extended(yield* this.fetch());
        } else if (op === 0xcb) {
            if (this.index) {
                const address = yield* this.indirect(0);
                const operation = yield* this.nextByte(); // final indexed opcode is not M1
                this.tStates += 2;
                yield* this.bits(operation, address);
            } else {
                yield* this.bits(yield* this.fetch(), this.hl);
            }
        } else {
            yield* this.base(op);
        }
    }

    // Decode the standard x/y/z opcode fields. y splits into pair p and bit q.
    private *base(op: number): Sequence<void> {
        const s = this.state;
        const x = op >>> 6, y = (op >>> 3) & 7, z = op & 7;
        const p = y >>> 1, q = y & 1;
        if (x === 1) {
            if (op === 0x76) s.halted = true;
            // Indexed memory forms use real H/L on the register side.
            else if (z === 6) this.setReg(y, yield* this.read(yield* this.indirect()), null);
            else if (y === 6) yield* this.write(yield* this.indirect(), this.reg(z, null));
            else this.setReg(y, this.reg(z));
            return;
        }
        if (x === 2) {
            this.alu(y, z === 6 ? (yield* this.read(yield* this.indirect())) : this.reg(z));
            return;
        }
        if (x === 3) {
            yield* this.control(y, z, p, q);
            return;
        }
        switch (z) {
            case 0:
                if (y === 0) return; // NOP
                if (y === 1) {
                    [this.af, s.afAlt] = [s.afAlt, this.af];
                    return;
                }
                if (y === 2) { // DJNZ
                    this.tStates++;
                    s.b = (s.b - 1) & 255;
                }
                const delta = signed(yield* this.nextByte());
                if (y === 2 ? s.b !== 0 : y === 3 || this.condition(y - 4)) {
                    this.tStates += 5;
                    this.jump(s.pc + delta);
                }
                break;
            case 1:
                if (q) this.add16(this.pair(p), false, false);
                else this.setPair(p, yield* this.nextWord());
                break;
            case 2:
                yield* this.loadIndirect(p, q !== 0);
                break;
            case 3:
                this.setPair(p, this.pair(p) + (q ? -1 : 1));
                this.tStates += 2;
                break;
            case 4:
            case 5: {
                const address = y === 6 ? (yield* this.indirect()) : 0;
                const value = y === 6 ? (yield* this.read(address)) : this.reg(y);
                const result = (value + (z === 4 ? 1 : -1)) & 255;
                const flags = z === 4 ? addFlags(value, 1, value + 1) : subFlags(value, 1, value - 1);
                this.flags((flags & ~C) | (s.f & C));
                if (y === 6) {
                    this.tStates++;
                    yield* this.write(address, result);
                } else this.setReg(y, result);
                break;
            }
            case 6:
                if (y === 6) {
                    const address = yield* this.indirect(0);
                    const value = yield* this.nextByte();
                    if (this.index) this.tStates += 2;
                    yield* this.write(address, value);
                } else this.setReg(y, yield* this.nextByte());
                break;
            case 7:
                this.accumulator(y);
                break;
        }
    }

    private *loadIndirect(pair: number, load: boolean): Sequence<void> {
        const s = this.state;
        const address = pair < 2 ? this.pair(pair) : yield* this.nextWord();
        s.wz = (address + 1) & 0xffff;
        if (pair === 2) {
            if (load) this.pairHL = yield* this.readWord(address);
            else yield* this.writeWord(address, this.pairHL);
        } else if (load) s.a = yield* this.read(address);
        else {
            yield* this.write(address, s.a);
            s.wz = (s.a << 8) | (s.wz & 255);
        }
    }

    private *control(y: number, z: number, p: number, q: number): Sequence<void> {
        const s = this.state;
        switch (z) {
            case 0: // conditional RET
                this.tStates++;
                if (this.condition(y)) this.jump(yield* this.pop());
                break;
            case 1:
                if (!q) {
                    if (p === 3) this.af = yield* this.pop();
                    else this.setPair(p, yield* this.pop());
                } else if (p === 0) this.jump(yield* this.pop());
                else if (p === 1) { // EXX
                    [this.bc, s.bcAlt] = [s.bcAlt, this.bc];
                    [this.de, s.deAlt] = [s.deAlt, this.de];
                    [this.hl, s.hlAlt] = [s.hlAlt, this.hl];
                } else if (p === 2) s.pc = this.pairHL;
                else {
                    s.sp = this.pairHL;
                    this.tStates += 2;
                }
                break;
            case 2:
                s.wz = yield* this.nextWord();
                if (this.condition(y)) s.pc = s.wz;
                break;
            case 3:
                switch (y) {
                    case 0: this.jump(yield* this.nextWord()); break;
                    case 2: {
                        const port = (s.a << 8) | (yield* this.nextByte());
                        yield* this.output(port, s.a);
                        s.wz = (s.a << 8) | ((port + 1) & 255);
                        break;
                    }
                    case 3: {
                        const port = (s.a << 8) | (yield* this.nextByte());
                        s.a = yield* this.input(port);
                        s.wz = (port + 1) & 0xffff;
                        break;
                    }
                    case 4: { // EX (SP),HL/IX/IY writes high byte first
                        const value = yield* this.readWord(s.sp);
                        this.tStates++;
                        yield* this.write(s.sp + 1, this.pairHL >>> 8);
                        yield* this.write(s.sp, this.pairHL);
                        this.tStates += 2;
                        this.pairHL = s.wz = value;
                        break;
                    }
                    case 5: [this.de, this.hl] = [this.hl, this.de]; break;
                    case 6: s.iff1 = s.iff2 = false; break;
                    case 7: s.iff1 = s.iff2 = s.eiDelay = true; break;
                }
                break;
            case 4: // CALL cc,nn
            case 5:
                if (z === 5 && !q) {
                    this.tStates++;
                    yield* this.push(p === 3 ? this.af : this.pair(p));
                } else {
                    s.wz = yield* this.nextWord();
                    if (z === 5 || this.condition(y)) {
                        this.tStates++;
                        yield* this.push(s.pc);
                        s.pc = s.wz;
                    }
                }
                break;
            case 6: this.alu(y, yield* this.nextByte()); break;
            case 7: // RST
                this.tStates++;
                yield* this.push(s.pc);
                this.jump(y * 8);
                break;
        }
    }

    private alu(operation: number, value: number): void {
        const { a, f } = this.state;
        const carry = f & C;
        let result: number;
        if (operation < 2) { // ADD, ADC
            result = a + value + (operation === 1 ? carry : 0);
            this.flags(addFlags(a, value, result));
        } else if (operation <= 3 || operation === 7) { // SUB, SBC, CP
            result = a - value - (operation === 3 ? carry : 0);
            const flags = subFlags(a, value, result);
            if (operation === 7) {
                this.flags((flags & ~XY) | (value & XY));
                return;
            }
            this.flags(flags);
        } else {
            result = operation === 4 ? a & value : operation === 5 ? a ^ value : a | value;
            this.flags(sz(result) | parity(result) | (operation === 4 ? H : 0));
        }
        this.state.a = result & 255;
    }

    private add16(value: number, withCarry: boolean, subtract: boolean): void {
        const a = this.pairHL;
        const carry = withCarry ? this.state.f & C : 0;
        const result = subtract ? a - value - carry : a + value + carry;
        const high = (result >>> 8) & 255;
        let flags = (high & XY) | (((a ^ value ^ result) >>> 8) & H)
            | (result & 0x10000 ? C : 0);
        if (withCarry) {
            const overflow = (subtract ? a ^ value : ~(a ^ value)) & (a ^ result) & 0x8000;
            flags |= (high & S) | ((result & 0xffff) ? 0 : Z) | (overflow ? PV : 0) | (subtract ? N : 0);
        } else flags |= this.state.f & (S | Z | PV);
        this.flags(flags);
        this.state.wz = (a + 1) & 0xffff;
        this.pairHL = result;
        this.tStates += 7;
    }

    private accumulator(operation: number): void {
        const s = this.state;
        const { a, f } = s;
        const preserved = f & (S | Z | PV);
        if (operation < 4) {
            s.a = this.rotate(operation, a);
            this.flags(preserved | (s.a & XY) | (s.f & C));
        } else if (operation === 4) { // DAA
            const low = (a & 15) > 9 || (f & H);
            const high = a > 0x99 || (f & C);
            const correction = (low ? 6 : 0) | (high ? 0x60 : 0);
            s.a = (a + (f & N ? -correction : correction)) & 255;
            this.flags(sz(s.a) | parity(s.a) | ((a ^ s.a) & H) | (f & N) | (high ? C : 0));
        } else if (operation === 5) { // CPL
            s.a ^= 255;
            this.flags(preserved | (f & C) | H | N | (s.a & XY));
        } else { // SCF, CCF
            const xy = (a | (this.previousQ ? 0 : f)) & XY;
            this.flags(preserved | xy | (operation === 7 && (f & C) ? H : C));
        }
    }

    private rotate(operation: number, value: number): number {
        const oldCarry = this.state.f & C;
        const carry = operation & 1 ? value & 1 : value >>> 7;
        let result: number;
        switch (operation) {
            case 0: result = (value << 1) | carry; break;        // RLC
            case 1: result = (value >>> 1) | (carry << 7); break;
            case 2: result = (value << 1) | oldCarry; break;     // RL
            case 3: result = (value >>> 1) | (oldCarry << 7); break;
            case 4: result = value << 1; break;                  // SLA
            case 5: result = (value >>> 1) | (value & S); break; // SRA
            case 6: result = (value << 1) | 1; break;            // SLL
            default: result = value >>> 1;                       // SRL
        }
        result &= 255;
        this.flags(sz(result) | parity(result) | carry);
        return result;
    }

    private *bits(op: number, address: number): Sequence<void> {
        const x = op >>> 6, y = (op >>> 3) & 7, z = op & 7;
        const memory = this.index !== null || z === 6;
        const value = memory ? (yield* this.read(address)) : this.reg(z);
        if (memory) this.tStates++;
        if (x === 1) { // BIT takes X/Y from WZ high on memory forms.
            const xy = (memory ? this.state.wz >>> 8 : value) & XY;
            const test = value & (1 << y);
            this.flags((this.state.f & C) | H | xy | (test ? test & S : Z | PV));
            return;
        }
        const result = x === 0 ? this.rotate(y, value)
            : x === 2 ? value & ~(1 << y) : value | (1 << y);
        if (memory) yield* this.write(address, result);
        if (z !== 6) this.setReg(z, result, null);
    }

    private *extended(op: number): Sequence<void> {
        const s = this.state;
        const y = (op >>> 3) & 7, z = op & 7;
        const pair = y >>> 1;
        if ((op & 0xe4) === 0xa0) {
            yield* this.block(z, op & 8 ? -1 : 1, Boolean(op & 16));
            return;
        }
        if ((op & 0xc0) !== 0x40) return; // unassigned ED encodings are two-byte NOPs
        switch (z) {
            case 0: {
                s.wz = (this.bc + 1) & 0xffff;
                const value = yield* this.input(this.bc);
                if (y !== 6) this.setReg(y, value);
                this.flags(sz(value) | parity(value) | (s.f & C));
                break;
            }
            case 1:
                s.wz = (this.bc + 1) & 0xffff;
                yield* this.output(this.bc, y === 6 ? 0 : this.reg(y));
                break;
            case 2: this.add16(this.pair(pair), true, !(y & 1)); break;
            case 3: {
                const address = yield* this.nextWord();
                s.wz = (address + 1) & 0xffff;
                if (y & 1) this.setPair(pair, yield* this.readWord(address));
                else yield* this.writeWord(address, this.pair(pair));
                break;
            }
            case 4: // NEG and aliases
                this.flags(subFlags(0, s.a, -s.a));
                s.a = -s.a & 255;
                break;
            case 5: // RETN/RETI
                this.jump(yield* this.pop());
                s.iff1 = s.iff2;
                break;
            case 6: s.im = [0, 0, 1, 2][y & 3]; break;
            case 7:
                if (y < 4) {
                    this.tStates++;
                    if (y === 0) s.i = s.a;
                    else if (y === 1) s.r = s.a;
                    else {
                        s.a = y === 2 ? s.i : s.r;
                        s.p = true;
                        this.flags(sz(s.a) | (s.iff2 ? PV : 0) | (s.f & C));
                    }
                } else if (y < 6) { // RRD/RLD
                    const value = yield* this.read(this.hl);
                    this.tStates += 4;
                    yield* this.write(this.hl, y === 4 ? (s.a << 4) | (value >>> 4) : (value << 4) | (s.a & 15));
                    s.a = (s.a & 0xf0) | (y === 4 ? value & 15 : value >>> 4);
                    s.wz = (this.hl + 1) & 0xffff;
                    this.flags(sz(s.a) | parity(s.a) | (s.f & C));
                }
                break;
        }
    }

    // Each repetition returns through the instruction boundary so interrupts
    // can intervene and both opcode bytes are fetched again on the next step.
    private *block(operation: number, direction: number, repeat: boolean): Sequence<void> {
        const s = this.state;
        let flags: number;
        if (operation < 2) {
            const value = yield* this.read(this.hl);
            this.hl += direction;
            this.bc--;
            if (operation === 0) { // LDI/LDD
                yield* this.write(this.de, value);
                this.de += direction;
                this.tStates += 2;
                flags = (s.f & (S | Z | C)) | blockXY(s.a + value);
            } else { // CPI/CPD
                this.tStates += 5;
                s.wz = (s.wz + direction) & 0xffff;
                const difference = (s.a - value) & 255;
                const half = (s.a ^ value ^ difference) & H;
                flags = (s.f & C) | (sz(difference) & (S | Z)) | N | half
                    | blockXY(difference - (half ? 1 : 0));
                if (!difference) repeat = false;
            }
            if (this.bc) flags |= PV;
            else repeat = false;
        } else {
            this.tStates++;
            let data: number, total: number;
            if (operation === 2) { // INI/IND use BC before decrementing B
                s.wz = (this.bc + direction) & 0xffff;
                data = yield* this.input(this.bc);
                yield* this.write(this.hl, data);
                this.hl += direction;
                s.b = (s.b - 1) & 255;
                total = data + ((s.c + direction) & 255);
            } else { // OUTI/OUTD use BC after decrementing B
                data = yield* this.read(this.hl);
                this.hl += direction;
                s.b = (s.b - 1) & 255;
                yield* this.output(this.bc, data);
                s.wz = (this.bc + direction) & 0xffff;
                total = data + s.l;
            }
            if (!s.b) repeat = false;
            flags = blockIOFlags(s.b, data, total, repeat);
        }
        if (repeat) {
            this.tStates += 5;
            s.pc = (s.pc - 2) & 0xffff;
            s.wz = (s.pc + 1) & 0xffff;
            flags = (flags & ~XY) | ((s.pc >>> 8) & XY);
        }
        this.flags(flags);
    }
}
