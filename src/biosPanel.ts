/** Manages the local Sega CD firmware library and the separate one-time file picker. */
import { checkBiosSize, parseBios } from "./cd/bios.js";
import { errorMessage, find } from "./dom.js";
import { biosIndex, updateBios, type BiosEntry, type BiosIndex } from "./storage.js";

async function readImport(file: File) {
    try {
        checkBiosSize(file.size);
        const bytes = await file.arrayBuffer();
        return { bytes, info: parseBios(bytes).info };
    } catch (cause) {
        throw new Error(file.name + " — " + errorMessage(cause));
    }
}

export function setupBios(boot: (source: File | BiosEntry) => void) {
    const button = (id: string) => find<HTMLButtonElement>("#" + id);
    const dialog = find<HTMLDialogElement>("#bios-dialog");
    const trigger = button("load-bios"), start = button("boot-bios"), once = button("bios-once");
    const add = button("bios-import"), replace = button("bios-replace"), remove = button("bios-remove");
    const list = find<HTMLSelectElement>("#bios-list"), note = find("#bios-note");
    const file = find<HTMLInputElement>("#bios-file"), picker = find<HTMLInputElement>("#bios-files");
    let index: BiosIndex = { revision: 0, entries: [] };
    let busy = false, available = false;
    const selected = () => index.entries.find(entry => entry.id === index.selected);

    function render() {
        const current = selected();
        list.replaceChildren(...index.entries.map(entry =>
            new Option(entry.label + " · " + entry.id.slice(0, 8), entry.id)));
        list.value = current?.id ?? "";
        find("#bios-name").textContent = current?.name ?? "";
        find("#bios-saved").hidden = once.hidden = replace.hidden = remove.hidden = !current;
        find("#bios-confirm").hidden = true;
        find("#bios-actions").hidden = false;
        list.disabled = start.disabled = replace.disabled = remove.disabled = once.disabled = busy;
        add.disabled = busy || !available;
        start.textContent = current ? "Boot with BIOS" : "Choose BIOS and boot";
        trigger.toggleAttribute("data-selected", !!current);
        trigger.title = current ? "Default BIOS · " + current.label : "Choose or import a Sega CD BIOS";
    }

    async function work(action: () => Promise<string>) {
        if (busy) return;
        busy = true;
        render();
        note.textContent = "";
        try { note.textContent = await action(); }
        catch (cause) {
            note.textContent = cause instanceof DOMException
                ? "Could not save the BIOS list. Check browser storage and free space." : errorMessage(cause);
        } finally {
            busy = false;
            render();
        }
    }

    function refresh() {
        void work(async () => {
            available = false;
            index = { revision: 0, entries: [] };
            index = await biosIndex();
            available = true;
            return selected() ? "Changing the default saves your choice in this browser." :
                "Import one or more BIOS files to keep them in this browser, or choose a file for one boot.";
        });
    }

    trigger.onclick = () => {
        if (trigger.hasAttribute("aria-busy")) return;
        refresh();
        dialog.showModal();
    };
    button("bios-close").onclick = () => dialog.close();
    function launch(source: File | BiosEntry) {
        if (trigger.hidden) return;
        dialog.close();
        boot(source);
    }
    start.onclick = () => {
        const current = selected();
        if (current) launch(current);
        else file.click();
    };
    once.onclick = () => file.click();
    file.onchange = () => {
        const source = file.files?.[0];
        file.value = "";
        if (source) launch(source);
    };

    add.onclick = () => { picker.multiple = true; picker.click(); };
    replace.onclick = () => { picker.multiple = false; picker.click(); };
    picker.onchange = () => {
        const files = Array.from(picker.files ?? []);
        const replacing = !picker.multiple;
        picker.value = "";
        if (!files.length) return;
        void work(async () => {
            const entries = [...index.entries], images = new Map<string, ArrayBuffer>();
            const target = replacing ? entries.findIndex(entry => entry.id === index.selected) : -1;
            if (replacing && target < 0) throw new Error("Choose a BIOS to replace.");
            // Validate the entire batch before writing any image or changing the default.
            for (const source of files) {
                const { bytes, info } = await readImport(source);
                const { region, model, version, standard, sha256: id } = info;
                if (entries.some((entry, i) => entry.id === id && i !== target)) {
                    if (replacing) throw new Error("That BIOS is already in the list.");
                    continue;
                }
                const entry = { id, name: source.name, label: `${region} Model ${model} v${version} · ${standard}` };
                if (target < 0) entries.push(entry);
                else entries[target] = entry;
                images.set(id, bytes);
            }
            if (!images.size) return "Already imported. The list is unchanged.";
            const selected = replacing ? entries[target].id : index.selected ?? entries[0].id;
            index = await updateBios({ ...index, entries, selected }, images);
            return replacing ? "Default BIOS replaced." : "Saved in this browser. Select a BIOS to make it the default.";
        });
    };

    list.onchange = () => {
        const selected = list.value;
        void work(async () => {
            index = await updateBios({ ...index, selected });
            return "Default BIOS saved.";
        });
    };
    remove.onclick = () => {
        find("#bios-actions").hidden = list.disabled = true;
        find("#bios-confirm").hidden = false;
        note.textContent = "Remove the selected BIOS from this browser?";
        button("bios-keep").focus();
    };
    button("bios-keep").onclick = () => {
        render();
        note.textContent = "";
        remove.focus();
    };
    button("bios-delete").onclick = () => void work(async () => {
        const entries = index.entries.filter(entry => entry.id !== index.selected);
        index = await updateBios({ ...index, entries, selected: entries[0]?.id });
        return "BIOS removed. Backup RAM and save states are unchanged.";
    });
    refresh();
    return dialog;
}
