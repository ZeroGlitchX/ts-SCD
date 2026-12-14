// Numbered slots are stored per cartridge. Keep a recoverable copy until the transaction commits.
let database;
function open() {
    if (!database) {
        database = new Promise((resolve, reject) => {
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

async function transaction(write, operation) {
    const db = await open();
    return new Promise((resolve, reject) => {
        const tx = db.transaction("states", write ? "readwrite" : "readonly");
        tx.onabort = () => reject(tx.error);
        const request = operation(tx.objectStore("states"));
        tx.oncomplete = () => resolve(request.result);
    });
}

export class Slots {
    pending = new Map();

    async save(game, slot, data) {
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

    async load(game, slot) {
        const key = game + "/" + slot;
        return this.pending.get(key) ?? transaction(false, store => store.get(key));
    }

    async occupied(game) {
        const prefix = game + "/";
        let keys = [];
        try {
            keys = await transaction(false, store => store.getAllKeys(IDBKeyRange.bound(prefix + "1", prefix + "9")));
        } catch { /* Session saves can still be loaded. */ }
        for (const key of this.pending.keys()) if (key.startsWith(prefix)) keys.push(key);
        return keys.map(key => key.slice(prefix.length));
    }
}

// Battery images are small. Synchronous writes also work during pagehide and cartridge changes.
const unsaved = new Map();
export class Battery {
    constructor(machine) {
        this.machine = machine;
        this.key = "scd_battery/" + machine.saveKey;
        this.last = machine.saveBattery();
        if (!this.last) return;
        const pending = unsaved.get(this.key);
        if (pending) {
            machine.loadBattery(pending.bytes);
            this.protected = pending.protected;
            this.warning = pending.warning;
            return;
        }
        let encoded;
        try { encoded = localStorage.getItem(this.key); }
        catch { this.warning = "Cartridge saves are limited to this tab."; }
        if (encoded) {
            try {
                const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
                machine.loadBattery(bytes);
                this.last = bytes;
            } catch {
                this.warning = "Invalid cartridge save. Keeping the stored copy unchanged.";
                this.protected = true;
            }
        }
    }

    flush() {
        if (!this.last) return;
        const bytes = this.machine.saveBattery();
        if (!unsaved.has(this.key) && bytes.every((v, i) => v === this.last[i])) return;
        try {
            if (this.protected) throw new Error("Damaged save");
            let binary = "";
            for (let i = 0; i < bytes.length; i += 8192) {
                binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
            }
            localStorage.setItem(this.key, btoa(binary));
            this.last = bytes;
            unsaved.delete(this.key);
            this.warning = undefined;
        } catch {
            this.warning = "Cartridge save failed. Progress is in this tab only.";
            unsaved.set(this.key, { bytes, protected: this.protected, warning: this.warning });
        }
        return this.warning;
    }
}
