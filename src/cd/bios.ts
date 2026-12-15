/** Validates a raw Model 1 or Model 2 boot ROM and identifies it independently of its filename. */
import { hash } from "fast-sha256";
import { NTSC, NTSC_J, PAL } from "../region.js";

const profiles = [
    { model: 1, timing: NTSC, country: "U", product: "BR 000003-", title: "SEGA-CD BOOT ROM", versions: ["1.00", "1.10"] },
    { model: 1, timing: PAL, country: "E", product: "BR 000004-", title: "MEGA-CD BOOT ROM", versions: ["1.00"] },
    { model: 1, timing: NTSC_J, country: "J", product: "BR 000002-", title: "MEGA-CD BOOT ROM",
        versions: ["1.00g", "1.00l", "1.00o", "1.00p", "1.11"] },
    { model: 2, timing: NTSC, country: "U 2", product: "BR 000006-", title: "CD2 BOOT ROM", versions: ["2.00W", "2.11X"] },
    { model: 2, timing: PAL, country: "E 2", product: "BR 000007-", title: "CD2 BOOT ROM", versions: ["2.00", "2.00W"] },
    { model: 2, timing: NTSC_J, country: "J 2", product: "BR 000005-", title: "CD2 BOOT ROM", versions: ["2.00c"] }
] as const;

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
    const country = field(0x1f0, 16);
    const product = field(0x180, 10);
    const title = field(0x120, 16);
    const profile = profiles.find(p => p.country === country && p.product === product && p.title === title);
    const number = field(0x18a, 4);
    // Model 2 and Japanese Model 1 builds include the revision suffix in
    // the domestic title. Several images share the same four-digit field.
    const version = profile?.model === 2 || profile?.timing === NTSC_J ? field(0x14b, 5) : number;
    if (!profile || version.slice(0, 4) !== number || !profile.versions.some(v => v === version)) {
        throw new Error("Unsupported BIOS version or region. Choose a US, European or Japanese Model 1 or Model 2 BIOS.");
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
    const info = { region: profile.timing.territory, standard: profile.timing.standard, model: profile.model,
        version, sha256, initialSSP, initialPC } as const;
    return { info, rom, timing: profile.timing };
}
