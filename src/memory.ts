/** Defines the external memory cycles shared by the 68000, Z80 bank window and VDP DMA. */
import type { State } from "./state.js";

export type ReadKind = "vector" | "fetch" | "read";
export type ReadMaster = "m68k" | "z80" | "vdp";
export type WriteMaster = "m68k" | "z80" | "host";

// External devices can decode low memory and expansion or mapper registers.
// Built-in I/O, Z80 RAM, video ports and work RAM stay on the host.
export function externalAddress(address: number): boolean {
    return address < 0x800000 || (address >= 0xa12000 && address < 0xa20000);
}

/** Addresses are 24-bit byte addresses. A word is one big-endian transaction.
 * Undefined reads and false writes leave the bus cycle unclaimed.
 */
export interface BootMemory {
    // Debugger reads must never advance a device or acknowledge an event.
    peek(address: number, width: 8 | 16): number | undefined;
    read(address: number, width: 8 | 16, master: ReadMaster, tick: number, kind: ReadKind): number | undefined;
    write(address: number, width: 8 | 16, value: number, master: WriteMaster, tick: number): boolean;
    sync?(tick: number): void;
    mixAudio?(samples: Float32Array, firstFrame: number, sampleRate: number): void;
    delayDMA?(address: number): boolean;
    reset?(): void;
    syncState?(state: State): void;
}
