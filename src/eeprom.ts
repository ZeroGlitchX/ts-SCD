/** Models Acclaim cartridge wiring and serial EEPROM commands for in-game saves. */
import type { State } from "./state.js";
// Acclaim serial cartridge boards. The RA header alone doesn't identify the wiring.
export function acclaimBoard(product = ""): AcclaimBoard | undefined {
    const serial = product.match(/\bT-\d+\b/)?.[0];
    if (serial === "T-081326" || serial === "T-81033") return new AcclaimBoard("16M");
    if (serial === "T-81406") return new AcclaimBoard("32M");
    return undefined;
}

export class AcclaimBoard {
    private readonly chip: SerialMemory;
    private romSelected: boolean;

    constructor(private readonly model: "16M" | "32M") {
        this.romSelected = model === "32M";
        this.chip = this.romSelected ? new SerialMemory(512, 16) : new SerialMemory(256, 4);
    }

    private mapped(address: number): boolean {
        return address >= 0x200000 && address < (this.model === "32M" ? 0x300000 : 0x400000);
    }

    readsMemory(address: number): boolean {
        return !this.romSelected && this.mapped(address);
    }

    read(address: number): number {
        return address & 1 ? this.chip.output << (this.model === "32M" ? 0 : 1) : 0;
    }

    write(address: number, value: number, word: boolean): boolean {
        if (!this.mapped(address)) return false;
        const bit = value & 1;
        if (this.model === "16M") this.chip.drive((value >> 1) & 1, bit);
        else if (word) this.romSelected = !!bit;
        else if (address & 1) this.chip.drive(this.chip.clock, bit);
        else this.chip.drive(bit, this.chip.data);
        return true;
    }

    get battery() { return this.chip.bytes; }

    syncState(s: State): void {
        this.romSelected = s.flag(this.romSelected);
        this.chip.syncState(s);
    }
}

type Phase = "idle" | "control" | "address" | "write" | "read";

/** X24C02 / 24C04. Sample on rising edges, change the chip's output on
 * falling edges, including the low period before the ninth (ACK) clock. */
class SerialMemory {
    readonly bytes: Uint8Array;
    private readonly pending = new Map<number, number>();
    private phase: Phase = "idle";
    private address = 0;
    private bits = 0;
    private shift = 0;
    private released = 1;
    clock = 1;
    data = 1;

    constructor(size: number, private readonly pageSize: number) {
        this.bytes = new Uint8Array(size).fill(0xff);
    }

    get output(): number { return this.data & this.released; }

    drive(clock: number, data: number): void {
        if (clock && this.clock && this.data !== data && this.released) {
            // STOP programs a page. Repeated START preserves the address pointer.
            if (data) {
                for (const [at, value] of this.pending) this.bytes[at] = value;
            }
            this.pending.clear();
            this.phase = data ? "idle" : "control";
            this.bits = this.shift = 0;
        } else if (this.phase !== "idle" && clock !== this.clock) {
            if (clock) {
                this.shift = (this.shift << 1) | data;
                this.bits++;
            } else {
                this.fallingEdge();
            }
        }
        this.clock = clock;
        this.data = data;
    }

    private fallingEdge(): void {
        if (this.bits === 8) {
            // A reader releases SDA for the host's ACK. A writer expects our ACK.
            if (this.phase === "control" && (this.shift & 0xf0) !== 0xa0) this.phase = "idle";
            this.released = Number(this.phase === "read" || this.phase === "idle");
            return;
        }
        if (this.bits === 9) {
            const byte = this.shift >>> 1;
            const mask = this.bytes.length - 1;
            switch (this.phase) {
                case "control":
                    // The 24C04 uses control bit 1 as address bit 8.
                    this.address = (((byte & 2) << 7) | (this.address & 0xff)) & mask;
                    this.phase = byte & 1 ? "read" : "address";
                    break;
                case "address":
                    this.address = (this.address & 0x100) | byte;
                    this.phase = "write";
                    break;
                case "write": {
                    this.pending.set(this.address, byte);
                    const pageMask = this.pageSize - 1;
                    this.address = (this.address & ~pageMask) | ((this.address + 1) & pageMask);
                    break;
                }
                case "read":
                    this.address = (this.address + 1) & mask;
                    if (this.shift & 1) this.phase = "idle";
                    break;
            }
            this.bits = this.shift = 0;
        }
        this.released = this.phase === "read" ? (this.bytes[this.address] >> (7 - this.bits)) & 1 : 1;
    }

    syncState(s: State): void {
        s.block(this.bytes);
        this.address = s.number(this.address);
        this.bits = s.number(this.bits);
        this.shift = s.number(this.shift);
        this.released = s.number(this.released);
        this.clock = s.number(this.clock);
        this.data = s.number(this.data);
        this.phase = s.choice(this.phase, ["idle", "control", "address", "write", "read"]);
        const entries = [...this.pending];
        const count = s.int(entries.length, this.pageSize);
        for (let i = 0; i < count; i++) {
            const address = s.int(entries[i]?.[0] ?? 0, this.bytes.length - 1);
            const value = s.int(entries[i]?.[1] ?? 0, 255);
            if (s.loading) this.pending.set(address, value);
        }
    }
}
