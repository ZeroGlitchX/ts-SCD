/** Persists imported BIOS files and save states in IndexedDB and battery data in local storage. */
import type { Genesis } from "./genesis.js";
import type { SegaCD } from "./cd/boot.js";

export type SaveMachine = Genesis | SegaCD;

// Numbered slots are stored per game and hardware profile. Keep a recoverable copy until the transaction commits.
let database: Promise<IDBDatabase> | undefined;
function open() {
    if (!database) {
        database = new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open("ts-SCD", 1);
            request.onupgradeneeded = () => request.result.createObjectStore("states");
            request.onerror = request.onblocked = () => reject(new Error("Save storage unavailable"));
            request.onsuccess = () => {
                const db = request.result;
                db.onversionchange = () => {
                    db.close();
                    database = undefined;
                };
                resolve(db);
            };
        }).catch(cause => {
            database = undefined;
            throw cause;
        });
    }
    return database;
}

async function transaction<T>(write: boolean, operation: (store: IDBObjectStore) => IDBRequest<T>,
    update?: (store: IDBObjectStore, value: T) => void) {
    const db = await open();
    return new Promise<T>((resolve, reject) => {
        const tx = db.transaction("states", write ? "readwrite" : "readonly");
        const store = tx.objectStore("states");
        let failure: unknown;
        tx.onabort = () => reject(failure ?? tx.error ?? new Error("Storage transaction failed."));
        const request = operation(store);
        if (update) request.onsuccess = () => {
            try { update(store, request.result); }
            catch (cause) { failure = cause; tx.abort(); }
        };
        tx.oncomplete = () => resolve(request.result);
    });
}

// Keep the v1 database readable by older standalone builds. Game slots always end
// in /1 through /9. The BIOS index and its images use separate, reserved keys.
export interface BiosEntry {
    id: string;
    name: string;
    label: string;
}

export interface BiosIndex {
    revision: number;
    entries: BiosEntry[];
    selected?: string;
}

export async function biosIndex(): Promise<BiosIndex> {
    const saved: BiosIndex | undefined = await transaction(false, store => store.get("bios")).catch(() => {
        throw new Error("Browser storage unavailable. You can still choose a BIOS for one boot.");
    });
    if (saved === undefined) return { revision: 0, entries: [] };
    if (!saved || !Number.isSafeInteger(saved.revision) || !Array.isArray(saved.entries) ||
        !saved.entries.every(entry => entry && typeof entry.name === "string" && typeof entry.label === "string" &&
            typeof entry.id === "string" && /^[0-9a-f]{64}$/.test(entry.id)) ||
        (saved.entries.length ? !saved.entries.some(entry => entry.id === saved.selected) : saved.selected !== undefined)) {
        throw new Error("Damaged BIOS list. Choose a BIOS for one boot.");
    }
    return saved;
}

export async function storedBios(id: string): Promise<ArrayBuffer> {
    const data: unknown = await transaction(false, store => store.get("bios/" + id));
    if (!(data instanceof ArrayBuffer)) throw new Error("Stored BIOS missing. Reopen BIOS and replace it.");
    return data;
}

// Compare the revision and commit the index, preference and changed images together.
export async function updateBios(next: BiosIndex, imports = new Map<string, ArrayBuffer>()) {
    const index = { ...next, revision: next.revision + 1 };
    await transaction<BiosIndex | undefined>(true, store => store.get("bios"), (store, old) => {
        if ((old?.revision ?? 0) !== next.revision) throw new Error("BIOS list changed in another tab. Reopen BIOS.");
        for (const { id } of old?.entries ?? []) {
            if (!index.entries.some(entry => entry.id === id)) store.delete("bios/" + id);
        }
        for (const [id, data] of imports) store.put(data, "bios/" + id);
        store.put(index, "bios");
    });
    return index;
}

export class Slots {
    private readonly pending = new Map<string, Uint8Array>();

    async save(game: string, slot: string, data: Uint8Array) {
        const key = game + "/" + slot;
        this.pending.set(key, data);
        try {
            await transaction(true, store => store.put(data, key));
            if (this.pending.get(key) === data) this.pending.delete(key);
            return true;
        } catch {
            return false;
        }
    }

    async load(game: string, slot: string) {
        const key = game + "/" + slot;
        const data: unknown = this.pending.get(key) ?? await transaction(false, store => store.get(key));
        if (data !== undefined && !(data instanceof Uint8Array)) throw new Error("Invalid save state");
        return data;
    }

    async occupied(game: string) {
        const prefix = game + "/";
        let keys: IDBValidKey[] = [];
        try {
            keys = await transaction(false, store => store.getAllKeys(IDBKeyRange.bound(prefix + "1", prefix + "9")));
        } catch { /* Session saves can still be loaded. */ }
        for (const key of this.pending.keys()) if (key.startsWith(prefix)) keys.push(key);
        return keys.filter(key => typeof key === "string").map(key => key.slice(prefix.length));
    }
}

// Battery images are small. Synchronous writes also work during pagehide and cartridge changes.
const unsaved = new Map<string, { bytes: Uint8Array; locked: boolean; warning: string }>();
export class Battery {
    private readonly key: string;
    private readonly label: string;
    private last?: Uint8Array;
    private locked = false;
    warning?: string;

    constructor(readonly machine: SaveMachine) {
        const cd = "batteryKey" in machine;
        this.key = "scd_battery/" + (cd ? machine.batteryKey : machine.saveKey);
        this.label = cd ? "CD backup RAM" : "Cartridge save";
        this.last = machine.saveBattery();
        if (!this.last) return;
        const pending = unsaved.get(this.key);
        if (pending) {
            machine.loadBattery(pending.bytes);
            this.locked = pending.locked;
            this.warning = pending.warning;
            return;
        }
        let encoded;
        try { encoded = localStorage.getItem(this.key); }
        catch { this.warning = this.label + " is limited to this tab."; }
        if (encoded) {
            try {
                const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
                machine.loadBattery(bytes);
                this.last = bytes;
            } catch {
                this.warning = this.label + " is invalid. Stored copy unchanged.";
                this.locked = true;
            }
        }
    }

    flush() {
        const last = this.last;
        if (!last) return;
        const bytes = this.machine.saveBattery();
        if (!bytes || (!unsaved.has(this.key) && bytes.every((v, i) => v === last[i]))) return;
        try {
            if (this.locked) throw new Error("Damaged save");
            let binary = "";
            for (let i = 0; i < bytes.length; i += 8192) {
                binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
            }
            localStorage.setItem(this.key, btoa(binary));
            this.last = bytes;
            unsaved.delete(this.key);
            this.warning = undefined;
        } catch {
            this.warning = this.label + " failed. Progress is in this tab only.";
            unsaved.set(this.key, { bytes, locked: this.locked, warning: this.warning });
        }
        return this.warning;
    }
}
