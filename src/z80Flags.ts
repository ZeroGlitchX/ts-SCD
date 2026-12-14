/** Computes Z80 arithmetic, parity, block instruction and undocumented flag bits. */
// P/V is parity for logical operations and signed overflow for arithmetic.
export const S = 0x80, Z = 0x40, Y = 0x20, H = 0x10, X = 8, PV = 4, N = 2, C = 1;
export const XY = X | Y;

export function sz(value: number): number {
    return (value & (S | XY)) | (value === 0 ? Z : 0);
}

export function parity(value: number): number {
    value ^= value >>> 4;
    return (0x9669 >>> (value & 15) & 1) * PV;
}

export function addFlags(a: number, b: number, sum: number): number {
    return sz(sum & 255) | ((a ^ b ^ sum) & H)
        | (~(a ^ b) & (a ^ sum) & S ? PV : 0) | (sum > 255 ? C : 0);
}

export function subFlags(a: number, b: number, difference: number): number {
    return sz(difference & 255) | N | ((a ^ b ^ difference) & H)
        | ((a ^ b) & (a ^ difference) & S ? PV : 0) | (difference < 0 ? C : 0);
}

// LDI and CPI copy flag 5 from bit 1 of an intermediate sum.
export function blockXY(value: number): number {
    return (value & X) | ((value & 2) << 4);
}

// The repeat cycle of INIR/INDR/OTIR/OTDR further changes H and P/V.
// B is the post-decrement count, and total is the direction-specific port sum.
export function blockIOFlags(b: number, data: number, total: number, repeat: boolean): number {
    let f = sz(b) | (data & 0x80 ? N : 0) | (total > 255 ? H | C : 0)
        | parity((total & 7) ^ b);
    if (repeat) {
        let adjusted = b;
        if (f & C) {
            adjusted += f & N ? -1 : 1;
            f = (f & ~H) | ((b ^ adjusted) & H);
        }
        f ^= PV ^ parity(adjusted & 7);
    }
    return f;
}
