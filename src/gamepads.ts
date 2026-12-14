/** Maps browser controller inputs to Genesis controls and manages per-device button layouts. */
import type { Button } from "./io.js";

// Only the browser adapter depends on navigator. Keep input mapping testable in Node.
export interface GamepadState {
    id: string;
    index: number;
    mapping: string;
    buttons: ReadonlyArray<{ pressed: boolean }>;
    axes: readonly number[];
}

export const controls: Button[] = ["up", "down", "left", "right", "a", "b", "c", "start", "x", "y", "z", "mode"];
export type Bindings = Record<Button, string[]>;

// Forgotten Worlds interprets the six-button handshake as input after its intro.
// Match the normalized Sega product field, regardless of filename or container.
export function padLayout(product: string | undefined, preferred: string) {
    const temporary = /\b00004016\b/.test(product ?? "");
    return { buttons: temporary || preferred === "3" ? "3" : "6", temporary };
}

export function profileId(pad: GamepadState): string {
    // Browser slot numbers can change after reconnection.
    return [pad.id, pad.mapping, pad.buttons.length, pad.axes.length].join("|");
}

export function padName(pad: GamepadState): string {
    if (/8bitdo.*n30\b/i.test(pad.id)) return "8BitDo N30";
    if (/xbox/i.test(pad.id)) return "Xbox";
    if (/0079.*0011|switch co.*usb gamepad/i.test(pad.id)) return "USB Gamepad";
    return pad.id?.split(" (")[0].trim() || "Controller";
}

export function bindings(pad: GamepadState, stored?: string): Bindings {
    // Raw USB pads often expose the D-pad as X/Y or the last pair of hat axes.
    const hat = pad.mapping !== "standard" && pad.axes.length >= 8;
    const digital = pad.buttons.length >= 16 && padName(pad) === "USB Gamepad";
    const direction = (button: number, axis: number, sign: string) => {
        if (digital) return [`B${button}`];
        const result = [`A${axis}${sign}`];
        if (hat) result.push(`A${axis + 6}${sign}`);
        if (button < pad.buttons.length) result.push(`B${button}`);
        return result;
    };
    const map: Bindings = {
        up: direction(12, 1, "-"), down: direction(13, 1, "+"),
        left: direction(14, 0, "-"), right: direction(15, 0, "+"),
        a: ["B1"], b: ["B0"], c: ["B4"], start: ["B9"],
        x: ["B3"], y: ["B2"], z: ["B5"], mode: ["B8"]
    };
    for (const key of controls) map[key] = map[key].filter(code =>
        code[0] === "B" ? +code.slice(1) < pad.buttons.length : +code.slice(1, -1) < pad.axes.length);
    if (stored) {
        try {
            const saved = JSON.parse(stored);
            if (controls.every(key => Array.isArray(saved?.[key]) && saved[key].every((code: unknown) =>
                typeof code === "string" && /^(B\d+|A\d+[+-])$/.test(code)))) {
                for (const key of controls) map[key] = saved[key];
            }
        } catch { /* Use defaults if the stored profile is damaged. */ }
    }
    return map;
}

export function bind(map: Bindings, key: Button, code: string): void {
    // Swapping two face buttons should never leave one of them unreachable.
    const other = controls.find(k => map[k].includes(code));
    if (other === key) return;
    if (other) map[other] = map[key];
    map[key] = [code];
}

export function readInputs(pad: GamepadState): string[] {
    const inputs: string[] = [];
    pad.buttons.forEach((button, i) => {
        if (button?.pressed) inputs.push(`B${i}`);
    });
    pad.axes.forEach((axis, i) => {
        if (Math.abs(axis) > 0.55 && Math.abs(axis) <= 1) inputs.push(`A${i}${axis < 0 ? "-" : "+"}`);
    });
    return inputs;
}

export function mappedInputs(map: Bindings, inputs: string[], six: boolean): Button[] {
    return controls.filter((key, i) => (six || i < 8) && map[key].some(code => inputs.includes(code)));
}

export const testOrder = ["up", "down", "left", "right", "a", "b", "c", "x", "y", "z", "start", "mode", "l", "r"] as const;
type TestKey = typeof testOrder[number];

/** A draft for one device. The active profile stays untouched until the user applies it. */
export class ButtonTest {
    readonly results: string[] = [];
    private waiting = true;
    private readonly rest: string[];
    conflict?: TestKey | "multiple";

    constructor(initial: string[]) {
        // Some devices expose unpressed triggers as negative axes.
        this.rest = initial.filter(code => /^A[2-5]-$/.test(code));
    }

    get current(): TestKey | undefined { return testOrder[this.results.length]; }
    get needsRelease(): boolean { return this.waiting; }
    get complete(): boolean { return !this.current && !this.waiting; }

    sample(inputs: string[]): void {
        const active = inputs.filter(code => !this.rest.includes(code));
        if (!active.length) {
            this.waiting = false;
            return;
        }
        if (this.waiting || !this.current) return;
        this.waiting = true;
        const [code] = active;
        const prior = this.results.indexOf(code);
        this.conflict = active.length > 1 ? "multiple" : prior >= 0 ? testOrder[prior] : undefined;
        if (!this.conflict) this.results.push(code);
    }

    back(): void {
        this.conflict = undefined;
        this.results.pop();
        this.waiting = true;
    }

    skip(): void {
        this.conflict = undefined;
        if (this.current) this.results.push("");
        this.waiting = true;
    }

    mapping(original: Bindings): { map: Bindings; six: boolean } | undefined {
        if (!this.complete) return undefined;
        const code = (key: Button) => this.results[testOrder.indexOf(key)];
        if (controls.slice(0, 8).some(key => !code(key))) return undefined;
        const six = !!(code("x") && code("y") && code("z"));
        if (!six && (code("x") || code("y") || code("z"))) return undefined;

        const map = { ...original };
        for (const key of controls) {
            const input = code(key);
            // Keep matching stick/D-pad alternatives, unless another step claimed them.
            map[key] = !input ? [] : original[key].includes(input)
                ? original[key].filter(c => c === input || !this.results.includes(c)) : [input];
        }
        return { map, six };
    }
}
