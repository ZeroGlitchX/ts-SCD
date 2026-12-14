/** Provides shared DOM queries, input focus checks and error messages. */
export function find<T extends HTMLElement = HTMLElement>(selector: string): T {
    const node = document.querySelector<T>(selector);
    if (!node) throw new Error(`Missing element ${selector}`);
    return node;
}

export function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export function editing(target: EventTarget | null): boolean {
    return target instanceof Element && target.matches("input, select, textarea");
}
