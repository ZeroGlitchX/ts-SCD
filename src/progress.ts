/** Connects the active game to save slots and quick save shortcuts. */
import { Battery, Slots, type SaveMachine } from "./storage.js";
import { editing, find } from "./dom.js";

const slot = find<HTMLSelectElement>("#save-slot");
const save = find<HTMLButtonElement>("#save-state");
const load = find<HTMLButtonElement>("#load-state");
const status = find("#state-status");
const slots = new Slots();
let timer: number | undefined;

function notify(message: string) {
    clearTimeout(timer);
    status.textContent = message;
    timer = setTimeout(() => status.textContent = "", 3800);
}

function mark(option: HTMLOptionElement, used: boolean) {
    option.textContent = "Slot " + option.value + (used ? " ✓" : "");
}

for (let i = 1; i <= 9; i++) slot.add(new Option("Slot " + i, String(i)));

interface ProgressHost {
    restored(): void;
    configuring(): boolean;
}

export function setupProgress({ restored, configuring }: ProgressHost) {
    let current: Battery | undefined;
    let quick: Uint8Array | undefined;
    let quickKey: string | undefined;
    let busy = false;
    function update() {
        slot.disabled = load.disabled = !current || busy;
        save.disabled = slot.disabled || document.body.dataset.state === "fault";
    }

    function attach(battery?: Battery) {
        current = battery;
        busy = false;
        status.textContent = "";
        if (current?.warning) notify(current.warning);
        const key = current?.machine.saveKey;
        if (key !== quickKey) {
            quick = undefined;
            quickKey = key;
            slot.value = "1";
        }
        for (const option of slot.options) mark(option, false);
        if (key) slots.occupied(key).then(list => {
            if (current === battery && key === quickKey) {
                for (const option of slot.options) if (list.includes(option.value)) mark(option, true);
            }
        });
        update();
    }

    async function useSlot(write: boolean, id?: string) {
        const owner = current;
        if (!owner || busy || (write && save.disabled)) return;
        if (id) slot.value = id;
        const name = id ? "Slot " + id : "Quick state";
        const machine = owner.machine;
        const key = machine.saveKey;
        const active = () => current === owner && key === machine.saveKey;
        busy = true;
        update();
        clearTimeout(timer);
        status.textContent = write ? "Saving…" : "Loading…";
        try {
            if (write) {
                const data = await machine.saveState();
                if (!active()) return;
                if (!id) quick = data;
                const persisted = !id || await slots.save(key, id, data);
                if (!active()) return;
                if (id) mark(slot.selectedOptions[0], true);
                notify(name + (persisted ? " saved" : " saved in this tab only"));
            } else {
                const data = id ? await slots.load(key, id) : quick;
                if (!active()) return;
                if (!data) return notify(name + " is empty");
                await machine.loadState(data, { preserveBattery: true });
                if (!active()) return;
                restored();
                notify(name + " loaded");
            }
        } catch (cause) {
            if (active()) notify(name + " · " + (cause instanceof Error ? cause.message : "Storage unavailable"));
        } finally {
            if (active()) {
                busy = false;
                update();
            }
        }
    }
    const quickCaps = document.querySelectorAll('kbd[data-key="F5"], kbd[data-key="F8"]');
    const release = () => quickCaps.forEach(cap => cap.classList.remove("held"));
    window.addEventListener("blur", release);
    window.addEventListener("keyup", e => {
        if (e.code === "F5" || e.code === "F8") release();
    });
    save.onclick = () => useSlot(true, slot.value);
    load.onclick = () => useSlot(false, slot.value);
    window.addEventListener("keydown", e => {
        if (!current || configuring() || e.ctrlKey || e.altKey || e.metaKey) return;
        const quickAction = e.code === "F5" || e.code === "F8";
        const digit = e.code.match(/^Digit([1-9])$/);
        if (!quickAction && (!digit || editing(e.target))) return;
        e.preventDefault();
        if (quickAction) find(`kbd[data-key="${e.code}"]`).classList.add("held");
        if (!e.repeat) useSlot(quickAction ? e.code === "F5" : e.shiftKey, digit?.[1]);
    });

    function flush() {
        const warning = current?.warning;
        const message = current?.flush();
        if (message && warning !== message) notify(message);
    }
    setInterval(flush, 1000);
    window.addEventListener("pagehide", flush);
    function mediaChanged() {
        if (current && current.machine.saveKey !== quickKey) attach(current);
    }
    return { update, attach, flush, mediaChanged, prepare(machine: SaveMachine) {
        flush();
        return new Battery(machine);
    }};
}
