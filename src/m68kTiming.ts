/** Calculates variable 68000 instruction costs for multiply and divide operations. */
export function popcount(value: number): number {
    let count = 0;
    while (value) { count++; value &= value - 1; }
    return count;
}

// Variable instruction costs include the final fetch but exclude operand addressing.
export function divuClocks(dividend: number, divisor: number): number {
    if ((dividend >>> 16) >= divisor) return 10;
    let clocks = 76;
    const aligned = divisor * 65536;
    for (let bit = 0; bit < 15; bit++) {
        const high = dividend >= 0x80000000;
        dividend *= 2;
        if (!high) clocks += dividend < aligned ? 4 : 2;
        if (dividend >= aligned) dividend -= aligned;
    }
    return clocks;
}

export function divsClocks(dividend: number, divisor: number, quotient: number): number {
    const signCost = dividend < 0 ? 2 : 0;
    if (Math.abs(quotient) >= 65536) return 16 + signCost;
    const adjustment = divisor < 0 ? 0 : dividend < 0 ? 2 : -2;
    return 152 + signCost + adjustment - 2 * popcount((Math.abs(quotient) >>> 1) & 32767);
}
