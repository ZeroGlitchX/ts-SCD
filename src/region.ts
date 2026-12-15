/** Defines hardware clocks and territory pins, with automatic cartridge timing selection. */
export const NTSC = Object.freeze({ standard: "NTSC", masterHz: 53_693_175, lines: 262, territory: "US" } as const);
export const PAL = Object.freeze({ standard: "PAL", masterHz: 53_203_424, lines: 313, territory: "EU" } as const);
export const NTSC_J = Object.freeze({ ...NTSC, territory: "JP" } as const);
export type Timing = typeof NTSC | typeof NTSC_J | typeof PAL;
export type Region = "auto" | "ntsc" | "pal";

/** Export hardware. Keep the NTSC default for US-compatible or unknown headers. */
export function selectTiming(country = "", region: Region = "auto"): Timing {
    if (region === "ntsc") return NTSC;
    if (region === "pal") return PAL;

    const code = country.trim().toUpperCase();
    if (/^(EUR|EUROPE|PAL)$/.test(code)) return PAL;
    // The letter E is the legacy Europe code, not the hexadecimal mask 0xE.
    if (/^[JUE\s]+$/.test(code)) return code.includes("E") && !code.includes("U") ? PAL : NTSC;
    // In a region mask, bit 3 enables Europe and bit 2 enables the USA.
    const mask = country.charCodeAt(0) < 16 ? country.charCodeAt(0) :
        /^(?:0X)?0*[0-9A-F]$/.test(code) ? parseInt(code, 16) : 0;
    return (mask & 12) === 8 ? PAL : NTSC;
}
