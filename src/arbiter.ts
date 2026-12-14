/** Coordinates main bus transfers, refresh delays, sound CPU access and video DMA reservations. */
import type { State } from "./state.js";
export const M68K_TICK = 7;
export const Z80_TICK = 15;
export const MAIN_TRANSFER = 4 * M68K_TICK;
const REFRESH_PERIOD = 128 * M68K_TICK;
const REFRESH_COST = 2 * M68K_TICK;

export interface Transfer {
    owner: "m68k" | "z80";
    access: "vector" | "fetch" | "read" | "write" | "input" | "output" | "irq" | "nmi";
    width: 8 | 16;
    address: number;
    mapped?: number;
    value: number;
    start: number;
    tick: number;
    waitTicks: number;
}

interface Hold { start: number; end: number }

/** Main bus ownership in half-open intervals of master ticks. */
export class Arbiter {
    private readonly holds: Hold[] = [];
    private mainEnd = 0;
    private bankEnd = 0;
    private refreshAt = REFRESH_PERIOD;

    constructor(readonly trace?: (transfer: Transfer) => void) {}

    /** A memory DMA request must let the in-flight access complete first. */
    available(tick: number): number {
        return Math.max(tick, this.mainEnd, this.bankEnd, this.holds.at(-1)?.end ?? 0);
    }

    extendMain(tick: number): void { this.mainEnd = Math.max(this.mainEnd, tick); }

    // The VDP supplies windows for memory DMA. Fill/copy stay local to the VDP.
    scheduleDMA(start: number, ticks: number): void {
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(ticks) || ticks <= 0 ||
            !Number.isSafeInteger(start + ticks) || start < Math.max(this.mainEnd, this.bankEnd)) {
            throw new RangeError("Invalid or already occupied DMA window");
        }
        const previous = this.holds.at(-1);
        if (previous && start < previous.end) throw new RangeError("DMA windows must be ordered and disjoint");
        this.holds.push({ start, end: start + ticks });
    }

    // After 128 CPU clocks the next transfer loses two clocks. A long idle interval
    // does not accumulate a backlog of refreshes. Use the transfer's actual start.
    private refresh(start: number): number {
        return start >= this.refreshAt ? REFRESH_COST : 0;
    }

    private consumeRefresh(start: number): void {
        this.refreshAt = (Math.floor(start / REFRESH_PERIOD) + 1) * REFRESH_PERIOD;
    }

    main(start: number, latency: number): number {
        if (start < 0) return 0; // Initial vector reads and prefetch precede tick zero.
        while (this.holds.length && this.holds[0].end <= start) this.holds.shift();
        const duration = MAIN_TRANSFER + latency;
        let ready = Math.max(start, this.bankEnd);
        for (const hold of this.holds) {
            if (hold.end <= ready) continue;
            if (ready + duration + this.refresh(ready) <= hold.start) break;
            ready = Math.ceil(hold.end / M68K_TICK) * M68K_TICK;
        }
        this.mainEnd = ready + duration + this.refresh(ready);
        this.consumeRefresh(ready);
        return this.mainEnd - start - MAIN_TRANSFER;
    }

    // Model 1 measurements by Kabuto, "The bus system", note 1. The Z80 and
    // 68000 observe different release edges. Both delays are integral CPU cycles.
    bank(start: number): { wait: number; release: number } {
        const phase = start % M68K_TICK;
        const base = start - phase;
        let ready = Math.max(base + M68K_TICK, this.mainEnd);
        const reserve = () => {
            // Finish the current transfer, allow 3 clocks for grant and 2 for data.
            const delay = ready - base + 5 * M68K_TICK + this.refresh(ready);
            const wait = Math.floor((delay + 4 - phase) / Z80_TICK) * Z80_TICK;
            const release = base + Math.floor((wait + phase + 46) / M68K_TICK) * M68K_TICK;
            return { wait, release };
        };
        let slot = reserve();
        for (const hold of this.holds) {
            if (hold.end <= ready) continue;
            if (slot.release <= hold.start) break;
            ready = Math.ceil(hold.end / M68K_TICK) * M68K_TICK;
            slot = reserve();
        }
        this.consumeRefresh(ready);
        this.bankEnd = slot.release;
        return slot;
    }

    setBankEnd(tick: number): void { this.bankEnd = tick; }

    syncState(s: State): void {
        this.mainEnd = s.int(this.mainEnd);
        this.bankEnd = s.int(this.bankEnd);
        this.refreshAt = s.int(this.refreshAt);
        const count = s.int(this.holds.length, 65536);
        for (let i = 0; i < count; i++) {
            const start = s.int(this.holds[i]?.start ?? 0);
            const end = s.int(this.holds[i]?.end ?? 0);
            if (s.loading) this.holds.push({ start, end });
        }
    }
}
