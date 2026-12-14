import { Battery, Slots } from "./storage.js";

const slot = document.querySelector("#save-slot");
const save = document.querySelector("#save-state");
const load = document.querySelector("#load-state");
const status = document.querySelector("#state-status");
const slots = new Slots();
let timer;

function notify(message) {
    clearTimeout(timer);
    status.textContent = message;
    timer = setTimeout(() => status.textContent = "", 3800);
}

function mark(option, used) {
    option.textContent = "Slot " + option.value + (used ? " ✓" : "");
}

for (let i = 1; i <= 9; i++) slot.add(new Option("Slot " + i, String(i)));

export function setupProgress({ restored, configuring }) {
    let current, quick, quickKey;
    function update() {
        const busy = !current || current.busy;
        slot.disabled = load.disabled = busy;
        save.disabled = busy || document.body.dataset.state === "fault";
    }

    function attach(battery) {
        current = battery;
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
            if (current === battery) for (const id of list) mark(slot.options[Number(id) - 1], true);
        });
        update();
    }

    async function useSlot(write, id) {
        const owner = current;
        if (!owner || owner.busy || (write && save.disabled)) return;
        if (id) slot.value = id;
        const name = id ? "Slot " + id : "Quick state";
        const machine = owner.machine;
        owner.busy = true;
        update();
        try {
            if (write) {
                const data = machine.saveState();
                if (!id) quick = data;
                const persisted = !id || await slots.save(machine.saveKey, id, data);
                if (current !== owner) return;
                if (id) mark(slot.selectedOptions[0], true);
                notify(name + (persisted ? " saved" : " saved in this tab only"));
            } else {
                const data = id ? await slots.load(machine.saveKey, id) : quick;
                if (current !== owner) return;
                if (!data) return notify(name + " is empty");
                machine.loadState(data, { preserveBattery: true });
                restored(machine);
                notify(name + " loaded");
            }
        } catch (cause) {
            if (current === owner) notify(name + " · " + (cause?.message || "Storage unavailable"));
        } finally {
            owner.busy = false;
            if (current === owner) update();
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
        if (!quickAction && (!digit || e.target.matches?.("input, select, textarea"))) return;
        e.preventDefault();
        if (quickAction) document.querySelector(`kbd[data-key="${e.code}"]`).classList.add("held");
        if (!e.repeat) useSlot(quickAction ? e.code === "F5" : e.shiftKey, digit?.[1]);
    });

    function flush() {
        const warning = current?.warning;
        const message = current?.flush();
        if (message && warning !== message) notify(message);
    }
    setInterval(flush, 1000);
    window.addEventListener("pagehide", flush);
    return { update, attach, flush, prepare(machine) {
        flush();
        return new Battery(machine);
    }};
}
