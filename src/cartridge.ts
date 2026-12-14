/** Normalizes raw and interleaved ROMs, validates cartridge headers and computes a stable game identity. */
import { hash } from "fast-sha256";

export const ROM_WINDOW = 0x400000;
const SSF2_SIZE = 0x500000;
const PREFIX = 512;
const BLOCK = 0x4000;
const HALF = BLOCK / 2;

/** Reject oversized files before the browser allocates a buffer. Check the board after decoding. */
export function checkCartridgeSize(bytes: number): void {
    if (bytes > ROM_WINDOW + PREFIX && bytes !== SSF2_SIZE && bytes !== SSF2_SIZE + PREFIX) {
        throw new Error("Expected a linear cartridge up to 4 MiB or a 5 MiB Super Street Fighter II image");
    }
}

export type RomInput = Uint8Array | ArrayBuffer;

export interface LoadOptions {
    filename?: string;
    /** Only for generated, linear test programs without a Sega header. */
    allowHeaderless?: boolean;
}

export interface RomHeader {
    system: string;
    domesticTitle: string;
    exportTitle: string;
    product: string;
    region: string;
    checksum: number;
    romStart: number;
    romEnd: number;
    extraMemory: { type: number; start: number; end: number } | null;
}

export interface CartridgeInfo {
    layout: "raw" | "smd";
    filename?: string;
    sizeBytes: number;
    mapper: "linear" | "ssf2" | "svp";
    sha256: string;
    initialSSP: number;
    initialPC: number;
    header: RomHeader | null;
    calculatedChecksum: number;
    warnings: string[];
}

function text(bytes: Uint8Array, offset: number, length: number): string {
    return String.fromCharCode(...bytes.subarray(offset, offset + length)).replace(/\0.*$/s, "").trim();
}

function normalize(bytes: Uint8Array, allowHeaderless: boolean): { layout: CartridgeInfo["layout"]; rom: Uint8Array } {
    if (!bytes.length) throw new Error("Empty cartridge");
    checkCartridgeSize(bytes.length);

    // Test both possible positions of the signature, independently of the suffix.
    const raw = text(bytes, 0x100, 4) === "SEGA";
    // At normalized offset $100, 'EA' occupy the odd half and 'SG' the even half.
    const odd = PREFIX + 0x100 / 2;
    const even = odd + HALF;
    const smd = text(bytes, odd, 2) === "EA" && text(bytes, even, 2) === "SG";
    if (smd && (bytes.length - PREFIX) % BLOCK === 0) {
        if (raw) throw new Error("Ambiguous cartridge with both raw and interleaved Sega signatures");
        const rom = new Uint8Array(bytes.length - PREFIX);
        for (let base = 0; base < rom.length; base += BLOCK) {
            for (let i = 0; i < HALF; i++) {
                rom[base + i * 2] = bytes[PREFIX + base + HALF + i];
                rom[base + i * 2 + 1] = bytes[PREFIX + base + i];
            }
        }
        return { layout: "smd", rom };
    }
    if (smd && !raw) throw new Error("Truncated SMD block, expected complete 16 KiB blocks");
    if (bytes.length < 10 || bytes.length % 2) throw new Error("Truncated cartridge or incomplete word");
    if (!raw && !allowHeaderless) throw new Error("Missing Sega cartridge header");
    // Copy even a Node Buffer slice. Its slice() would alias the original file.
    return { layout: "raw", rom: new Uint8Array(bytes) };
}

function readHeader(rom: Uint8Array, view: DataView): RomHeader | null {
    if (text(rom, 0x100, 4) !== "SEGA") return null;
    if (rom.length < 0x202) throw new Error("Truncated Sega header or missing program");
    const system = text(rom, 0x100, 16);
    if (!/^SEGA\s+(GENESIS|MEGA\s*DRIVE)$/.test(system)) {
        throw new Error(`Unsupported cartridge system: ${system}`);
    }
    return {
        system,
        domesticTitle: text(rom, 0x120, 48),
        exportTitle: text(rom, 0x150, 48),
        product: text(rom, 0x180, 14),
        region: text(rom, 0x1f0, 16),
        checksum: view.getUint16(0x18e),
        romStart: view.getUint32(0x1a0),
        romEnd: view.getUint32(0x1a4),
        extraMemory: text(rom, 0x1b0, 2) === "RA" ? {
            type: view.getUint16(0x1b2),
            start: view.getUint32(0x1b4),
            end: view.getUint32(0x1b8)
        } : null
    };
}

/** Decode the container before calculating cartridge identity or touching a running machine. */
export function parseCartridge(input: RomInput, options: LoadOptions = {}) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const { layout, rom } = normalize(bytes, options.allowHeaderless === true);
    const view = new DataView(rom.buffer, rom.byteOffset, rom.byteLength);
    const header = readHeader(rom, view);
    if (header?.product.startsWith("BR ") && /BOOT ROM/i.test(header.domesticTitle)) {
        throw new Error("Use the BIOS button on the Sega CD drive to load firmware.");
    }
    const svp = !!header && rom[0x1c8] === 0x53 && rom[0x1c9] === 0x56; // SV in the notes field
    const ssf2 = !!header && (/\bT-12056\b/.test(header.product) ||
        /^SUPER STREET FIGHTER\s*(2|II)\b/i.test(header.domesticTitle));
    if (svp && rom.length !== 0x200000) throw new Error("Expected a 2 MiB SVP cartridge");
    if (ssf2 && rom.length !== SSF2_SIZE) throw new Error("Super Street Fighter II requires a complete 5 MiB image");
    if (!ssf2 && rom.length > ROM_WINDOW) throw new Error("Cartridge exceeds the 4 MiB linear board");

    const initialSSP = view.getUint32(0);
    const initialPC = view.getUint32(4);
    const entry = initialPC & 0xffffff;
    if (initialSSP & 1) throw new Error("Odd initial supervisor stack pointer");
    if (entry & 1 || entry < 8 || entry + 2 > Math.min(rom.length, ROM_WINDOW)) {
        throw new Error("Reset PC must address an aligned instruction in cartridge ROM");
    }

    const warnings: string[] = [];
    let calculatedChecksum = 0;
    for (let i = 0x200; i < rom.length; i += 2) {
        calculatedChecksum = (calculatedChecksum + view.getUint16(i)) & 0xffff;
    }
    if (header) {
        if (header.romStart !== 0 || header.romEnd < 0x1ff) throw new Error("Invalid linear ROM range");
        if (header.romEnd >= rom.length) throw new Error("Truncated ROM relative to declared range");
        // SSF2 declares the 4 MiB CPU window even though the chips hold 5 MiB.
        if (header.romEnd + 1 < rom.length && !(ssf2 && header.romEnd + 1 === ROM_WINDOW)) {
            warnings.push("Image extends beyond declared ROM range");
        }
        if (header.checksum !== calculatedChecksum) warnings.push("ROM checksum mismatch");
    }

    const info: CartridgeInfo = {
        filename: options.filename, layout, sizeBytes: rom.length, mapper: svp ? "svp" : ssf2 ? "ssf2" : "linear",
        sha256: Array.from(hash(rom), b => b.toString(16).padStart(2, "0")).join(""),
        initialSSP, initialPC, header, calculatedChecksum, warnings
    };
    return { rom, info };
}
