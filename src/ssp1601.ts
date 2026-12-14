/** Interprets the cartridge DSP instructions used by the Sega Virtua Processor. */
import type { State } from "./state.js";
/** External register bus of the cartridge DSP. The accumulator low word shares port 7. */
export interface SspPorts {
    access(port: number, status: number, data?: number): number;
}

const ZERO = 0x2000;
const NEGATIVE = 0x8000;

/** Word-addressed SSP1601 execution for the SVP cartridge. */
export class Ssp1601 {
    private readonly ram = new Uint16Array(512);
    private readonly pointers = new Uint8Array(8);
    private readonly stack = new Uint16Array(6);
    private depth = 0;
    private x = 0;
    private y = 0;
    private acc = 0;
    private status = 0;
    private cycles = 0;
    private pc = 0x400;

    constructor(private readonly program: Uint16Array, private readonly ports: SspPorts) {}

    reset(): void {
        // External reset preserves RAM and the absolute cycle counter.
        this.pc = 0x400;
        this.depth = this.status = this.acc = this.x = this.y = 0;
        this.pointers.fill(0);
    }

    private fetch(): number {
        const word = this.program[this.pc];
        this.pc = (this.pc + 1) & 0xffff;
        return word;
    }

    private product(): number {
        return ((this.x << 16 >> 16) * (this.y << 16 >> 16)) << 1;
    }

    private read(reg: number): number {
        switch (reg) {
            case 0: return 0xffff;
            case 1: return this.x;
            case 2: return this.y;
            case 3: return this.acc >>> 16;
            case 4: return this.status;
            case 5:
                this.depth = (this.depth + 5) % 6;
                return this.stack[this.depth];
            case 6: return this.pc;
            case 7: return this.product() >>> 16;
            case 15:
                this.ports.access(7, this.status);
                return this.acc & 0xffff;
            default: return this.ports.access(reg - 8, this.status);
        }
    }

    private write(reg: number, word: number): void {
        switch (reg) {
            case 0: break;
            case 1: this.x = word; break;
            case 2: this.y = word; break;
            case 3: this.acc = (word << 16) | (this.acc & 0xffff); break;
            case 4: this.status = word; break;
            case 5:
                this.stack[this.depth] = word;
                this.depth = (this.depth + 1) % 6;
                break;
            case 6: this.pc = word; this.cycles++; break;
            case 7: break;
            case 15: this.acc = (this.acc & 0xffff0000) | word; break;
            default: this.ports.access(reg - 8, this.status, word);
        }
    }

    // R0–R3 select RAM0, R4–R7 select RAM1. R3 and R7 address the first four words directly.
    private index(bank: number, field: number): number {
        const lane = field & 3;
        const mode = (field >>> 2) & 3;
        if (lane === 3) return bank | mode;
        const reg = (bank >>> 6) | lane;
        const ptr = this.pointers[reg];
        if (mode) {
            const repeat = this.status & 7;
            const mask = mode === 1 || !repeat ? 255 : (1 << repeat) - 1;
            const next = ptr + (mode === 2 ? -1 : 1);
            this.pointers[reg] = (ptr & ~mask) | (next & mask);
        }
        return bank | ptr;
    }

    private operand(op: number, form: number): number {
        switch (form) {
            case 0: return this.read(op & 15);
            case 1: return this.ram[this.index(op & 256, op)];
            case 3: return this.ram[op & 511];
            case 4: this.cycles++; return this.fetch();
            case 5: {
                // Double indirection increments the program address stored in data RAM.
                const index = this.index(op & 256, op);
                this.cycles += 2;
                return this.program[this.ram[index]++];
            }
            case 9: return this.pointers[((op >>> 6) & 4) | (op & 3)];
            case 12: return op & 255;
            default: return this.unsupported(op);
        }
    }

    private flags(value: number): void {
        this.status = (this.status & 0x0fff) | (value === 0 ? ZERO : value < 0 ? NEGATIVE : 0);
    }

    private condition(op: number): boolean {
        const set = !!(op & 256);
        switch ((op >>> 4) & 15) {
            case 0: return true;
            case 5: return !!(this.status & ZERO) === set;
            case 7: return !!(this.status & NEGATIVE) === set;
            default: return this.unsupported(op);
        }
    }

    private unsupported(op: number): never {
        const at = (this.pc - 1) & 0xffff;
        throw new Error(`SSP1601 at $${at.toString(16)}: unsupported opcode $${op.toString(16)}`);
    }

    private execute(op: number): void {
        const group = op >>> 9;
        const reg = (op >>> 4) & 15;
        switch (group) {
            case 0x00:
                if (op === 0x37) this.acc = this.product();
                else if (op) this.write(reg, this.read(op & 15));
                return;
            case 0x01: case 0x04: case 0x05: case 0x09:
                this.write(reg, this.operand(op, group));
                return;
            case 0x02: case 0x06: {
                const word = group === 2 ? this.read(reg) : this.operand(op, 4);
                this.ram[this.index(op & 256, op)] = word;
                return;
            }
            case 0x03: this.write(3, this.ram[op & 511]); return;
            case 0x07: this.ram[op & 511] = this.acc >>> 16; return;
            case 0x0a: this.pointers[((op >>> 6) & 4) | (op & 3)] = this.read(reg); return;
            case 0x0c: case 0x0d: case 0x0e: case 0x0f:
                this.pointers[(op >>> 8) & 7] = op;
                return;
            case 0x24: case 0x26: {
                const target = this.fetch();
                this.cycles++;
                if (this.condition(op)) {
                    if (group === 0x24) this.write(5, this.pc);
                    this.pc = target;
                }
                return;
            }
            case 0x25:
                this.cycles += 2;
                this.write(reg, this.program[this.acc >>> 16]);
                return;
            case 0x48:
                if (!this.condition(op)) return;
                switch (op & 7) {
                    case 2: this.acc >>= 1; break;
                    case 3: this.acc <<= 1; break;
                    case 6: this.acc = -this.acc | 0; break;
                    case 7: this.acc = Math.abs(this.acc) | 0; break;
                    default: this.unsupported(op);
                }
                this.flags(this.acc);
                return;
            case 0x1b: case 0x4b: case 0x5b:
                // Multiply/accumulate consumes the old product before loading both new operands.
                this.acc = group === 0x5b ? 0 : (this.acc + (group === 0x4b ? 1 : -1) * this.product()) | 0;
                this.flags(this.acc);
                this.x = this.ram[this.index(0, op)];
                this.y = this.ram[this.index(256, op >>> 4)];
                return;
        }

        // The high three bits select the ALU operation. Only A and P supply full-width operands.
        const form = group & 15;
        const src = op & 15;
        let rhs: number;
        if (form === 0 && src === 7) rhs = this.product();
        else if (form === 0 && src === 3) rhs = this.acc;
        else rhs = this.operand(op, form) << 16;
        switch (op >>> 13) {
            case 1: this.acc = (this.acc - rhs) | 0; break;
            case 3: this.flags((this.acc - rhs) | 0); return;
            case 4: this.acc = (this.acc + rhs) | 0; break;
            case 5: this.acc &= rhs; break;
            case 6: this.acc |= rhs; break;
            case 7: this.acc ^= rhs; break;
            default: this.unsupported(op);
        }
        this.flags(this.acc);
    }

    runUntil(target: number): void {
        while (this.cycles < target) {
            this.cycles++;
            this.execute(this.fetch());
        }
    }

    syncState(s: State): void {
        s.block(this.ram);
        s.block(this.pointers);
        s.block(this.stack);
        this.depth = s.int(this.depth, 5);
        this.x = s.number(this.x);
        this.y = s.number(this.y);
        this.acc = s.number(this.acc);
        this.status = s.number(this.status);
        this.cycles = s.int(this.cycles);
        this.pc = s.int(this.pc, 65535);
    }
}
