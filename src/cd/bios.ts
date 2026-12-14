/** Validates a raw North American Model 1 boot ROM and identifies it independently of its filename. */
import { hash } from "fast-sha256";

const BIOS_SIZE = 128 * 1024;

export function checkBiosSize(size: number): void {
    if (size !== BIOS_SIZE) throw new Error("Choose a raw 128 KiB Sega CD BIOS without a copier header.");
}

export function parseBios(input: Uint8Array | ArrayBuffer) {
    checkBiosSize(input.byteLength);
    // Own the bytes even for a Node Buffer slice or a caller-owned ArrayBuffer.
    const rom = new Uint8Array(input instanceof Uint8Array ? input : new Uint8Array(input));
    const view = new DataView(rom.buffer);
    const field = (start: number, size: number) => String.fromCharCode(...rom.subarray(start, start + size)).trim();
    if (field(0x100, 4) === "ESAG") throw new Error("Byte-swapped BIOS. Choose the original big-endian image.");
    if (field(0x100, 16) !== "SEGA MEGA DRIVE" || field(0x180, 2) !== "BR") {
        throw new Error("Missing Sega CD boot ROM header.");
    }
    if (field(0x1f0, 16) !== "U") throw new Error("Choose a US Model 1 BIOS for the NTSC console.");
    const version = field(0x18a, 4);
    if (field(0x120, 16) !== "SEGA-CD BOOT ROM" || field(0x180, 10) !== "BR 000003-" ||
        (version !== "1.00" && version !== "1.10")) {
        throw new Error("Choose a US Model 1 BIOS, version 1.00 or 1.10.");
    }
    if (view.getUint32(0x1a0) !== 0 || view.getUint32(0x1a4) !== BIOS_SIZE - 1) {
        throw new Error("Invalid BIOS address range.");
    }
    const initialSSP = view.getUint32(0);
    const initialPC = view.getUint32(4);
    if ((initialSSP & 1) || (initialSSP & 0xffffff) < 0xe00000) {
        throw new Error("BIOS stack must be aligned in Genesis work RAM.");
    }
    if ((initialPC & 1) || initialPC < 0x200 || initialPC + 4 > BIOS_SIZE) {
        throw new Error("BIOS reset vector must point to an aligned instruction in the boot ROM.");
    }
    let checksum = 0;
    for (let i = 0x200; i < BIOS_SIZE; i += 2) checksum = (checksum + view.getUint16(i)) & 0xffff;
    if (checksum !== view.getUint16(0x18e)) throw new Error("BIOS checksum mismatch. Check the original dump.");
    const sha256 = Array.from(hash(rom), b => b.toString(16).padStart(2, "0")).join("");
    const info = { region: "US", standard: "NTSC", model: 1, version, sha256, initialSSP, initialPC } as const;
    return { info, rom };
}
