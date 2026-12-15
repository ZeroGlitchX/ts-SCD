/** Binary save format for machine snapshots and separate battery memory, with SHA-256 integrity checks. */
import { hash } from "fast-sha256";

const LIMIT = 8 * 1024 * 1024;
const DIGEST = 32;
const VERSION = 1;

// Device methods traverse the same fields in both directions. Only a fresh machine reads a snapshot.
export class State {
    readonly loading: boolean;
    private data: Uint8Array;
    private view: DataView;
    private offset = 0;

    constructor(kind: "state" | "battery" | "cd" | "backup", identity: string, source?: Uint8Array) {
        this.loading = source !== undefined;
        if (source !== undefined) {
            if (!(source instanceof Uint8Array) || source.length <= DIGEST || source.length > LIMIT) {
                throw new Error("Invalid save size");
            }
            this.data = source.subarray(DIGEST);
            if (hash(this.data).some((v, i) => source[i] !== v)) throw new Error("Save checksum mismatch");
        } else {
            const size = { state: 512 * 1024, battery: 1024, cd: 2 * 1024 * 1024, backup: 9 * 1024 };
            this.data = new Uint8Array(size[kind]);
        }
        this.view = new DataView(this.data.buffer, this.data.byteOffset, this.data.byteLength);
        const cd = kind === "cd" || kind === "backup";
        this.expect((cd ? "ts-SCD/" : "ts-GEN/") + kind + "/" + VERSION, "Unsupported save version");
        this.expect(identity, cd ? "Different console, BIOS or disc" : "Save belongs to another cartridge");
    }

    private reserve(size: number): number {
        const start = this.offset;
        this.offset += size;
        if (this.offset > LIMIT - DIGEST) throw new Error("Save too large");
        if (this.offset > this.data.length) {
            if (this.loading) throw new Error("Truncated save");
            const next = new Uint8Array(Math.max(this.offset, this.data.length * 2));
            next.set(this.data);
            this.data = next;
            this.view = new DataView(next.buffer);
        }
        return start;
    }

    expect(text: string, error: string): void {
        for (const char of text + "\0") {
            const i = this.reserve(1);
            if (!this.loading) this.data[i] = char.charCodeAt(0);
            else if (this.data[i] !== char.charCodeAt(0)) throw new Error(error);
        }
    }

    number(value: number): number {
        const i = this.reserve(8);
        if (!this.loading) this.view.setFloat64(i, value, true);
        const n = this.loading ? this.view.getFloat64(i, true) : value;
        if (!Number.isFinite(n)) throw new Error("Invalid save value");
        return n;
    }

    int(value: number, max = Number.MAX_SAFE_INTEGER): number {
        const n = this.number(value);
        if (!Number.isSafeInteger(n) || n < 0 || n > max) throw new Error("Invalid save integer");
        return n;
    }

    flag(value: boolean): boolean {
        const i = this.reserve(1);
        if (!this.loading) this.data[i] = Number(value);
        if (this.data[i] > 1) throw new Error("Invalid save flag");
        return !!this.data[i];
    }

    // The CD scheduler uses Infinity for an idle device.
    deadline(value: number): number {
        return this.flag(value !== Infinity) ? this.int(value) : Infinity;
    }

    optional(value?: number): number | undefined {
        return this.flag(value !== undefined) ? this.number(value ?? 0) : undefined;
    }

    choice<const T extends string | number>(value: T, options: readonly T[]): T {
        return options[this.int(options.indexOf(value), options.length - 1)];
    }

    block(view: ArrayBufferView): void {
        const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
        const i = this.reserve(bytes.length);
        if (this.loading) bytes.set(this.data.subarray(i, i + bytes.length));
        else this.data.set(bytes, i);
    }

    finish(): Uint8Array {
        if (this.loading) {
            if (this.offset !== this.data.length) throw new Error("Unexpected trailing save data");
            return this.data;
        }
        const result = new Uint8Array(DIGEST + this.offset);
        result.set(this.data.subarray(0, this.offset), DIGEST);
        result.set(hash(result.subarray(DIGEST)));
        return result;
    }
}
