// Keep local previews in standby and mount validated data tracks in a running CD session.
import { isDiscDrop, previewDisc } from "./cd/preview.js";
import { readDisc, type Disc } from "./cd/disc.js";
import { CD_HZ } from "./cd/audio.js";
import type { CdBootMemory } from "./cd/bootMemory.js";
import { errorMessage, find } from "./dom.js";

type Preview = ReturnType<typeof previewDisc<File>>;
interface DriveHost {
    report(message: string): void;
    cancelPending(): void;
    selectBios(file: File): Promise<void>;
    bootDisc(image: Disc, current: () => boolean): Promise<void>;
    focusScreen(): void;
    mediaChanged(): void;
}

// Convert optional ISO companions once at mount time. Game playback uses
// the same integer, disc-clocked samples as BINARY audio tracks.
async function decodeTrack(bytes: ArrayBuffer, name: string) {
    try {
        const context = new OfflineAudioContext(2, 1, CD_HZ);
        const decoded = await context.decodeAudioData(bytes);
        const left = decoded.getChannelData(0);
        const right = decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : left;
        const pcm = new DataView(new ArrayBuffer(decoded.length * 4));
        const sample = (value: number) => Math.max(-32768, Math.min(32767, Math.round(value * 32768)));
        for (let i = 0; i < decoded.length; i++) {
            pcm.setInt16(i * 4, sample(left[i]), true);
            pcm.setInt16(i * 4 + 2, sample(right[i]), true);
        }
        return pcm;
    } catch {
        throw new Error("Cannot decode " + name + ". Try 16-bit stereo WAV at 44.1 kHz.");
    }
}

// Chromium offers a handle during the drop event, in addition to the legacy entry.
interface DropItem extends DataTransferItem {
    getAsFileSystemHandle?(): Promise<FileSystemDirectoryHandle | FileSystemFileHandle | null>;
}

function mount(files: File[]) {
    const digest = globalThis.crypto?.subtle
        ? async (block: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", block as Uint8Array<ArrayBuffer>))
        : undefined;
    return readDisc(files, { stream: true, decode: decodeTrack, digest });
}

export function setupDrive({ report, cancelPending, selectBios, bootDisc, focusScreen, mediaChanged }: DriveHost) {
    const drive = find(".drive");
    const toggle = find<HTMLButtonElement>("#tray-toggle");
    const tray = find<HTMLButtonElement>("#tray");
    const discPicker = find<HTMLInputElement>("#disc-file");
    const biosPicker = find<HTMLInputElement>("#bios-file");
    const biosButton = find("#load-bios");
    const player = new Audio();
    const play = find("#play-track");
    const track = find("#track");
    let disc: Preview | undefined;
    let hardware: CdBootMemory | undefined;
    let trackIndex = 0, generation = 0;
    let url: string | undefined, mountedTitle: string | undefined;
    let previewFiles: File[] | undefined;
    const load = find("#load-disc");

    function releaseTrack() {
        if (!url) return;
        player.pause();
        player.removeAttribute("src");
        player.load();
        URL.revokeObjectURL(url);
        url = undefined;
    }

    function updateTrack() {
        const file = disc?.tracks[trackIndex];
        track.textContent = track.title = file?.name ?? "";
        find(".audition").hidden = !file;
        find<HTMLButtonElement>("#previous-track").disabled =
            find<HTMLButtonElement>("#next-track").disabled = (disc?.tracks.length ?? 0) < 2;
    }

    // Only user-selected audio files can be auditioned. This player has no emulated clock.
    async function playFile() {
        if (!url) {
            const file = disc?.tracks[trackIndex];
            if (!file) return;
            url = URL.createObjectURL(file);
            player.src = url;
        }
        const current = url;
        find("#error").hidden = true;
        try { await player.play(); }
        catch (error) {
            if (current === url && !(error instanceof Error && error.name === "AbortError")) {
                report("This browser couldn’t play the selected audio file.");
            }
        }
    }
    function step(delta: number) {
        if (!disc?.tracks.length) return;
        const resume = !player.paused;
        releaseTrack();
        trackIndex = (trackIndex + delta + disc.tracks.length) % disc.tracks.length;
        updateTrack();
        if (resume) playFile();
    }
    find("#previous-track").addEventListener("click", () => step(-1));
    find("#next-track").addEventListener("click", () => step(1));
    play.addEventListener("click", () => player.paused ? playFile() : player.pause());
    function playback() {
        play.toggleAttribute("data-playing", !player.paused);
        drive.toggleAttribute("data-access", !player.paused);
        play.title = player.paused ? "Play audio file" : "Pause audio file";
        play.setAttribute("aria-label", play.title);
    }
    player.addEventListener("play", playback);
    player.addEventListener("pause", playback);
    playback();

    function render(open: boolean) {
        drive.toggleAttribute("data-open", open);
        toggle.title = open ? "Close tray" : disc ? "Eject disc" : "Open tray";
        toggle.setAttribute("aria-label", toggle.title);
        const title = find("#disc-title");
        title.title = title.textContent = disc?.title ?? (open ? "Tray open" : "No disc inserted");
        const count = disc?.tracks.length;
        const detail = find("#disc-detail");
        if (disc) {
            const size = document.createElement("span");
            if (count) size.className = "rom-size";
            size.textContent = " · " + Math.ceil(disc.size / 1048576) + " MiB";
            const audio = count ? " · " + count + (count === 1 ? " audio file" : " audio files") : "";
            detail.replaceChildren(disc.format, size, audio);
        } else detail.textContent = "Drop a disc set here";
        find("#prompt").textContent = disc ? "Disc preview" : open ? "Tray open" : "Insert disc";
        find("#hint").textContent = disc ? (disc.format === "CHD" ? "CHD preview only · Click to replace" :
            "Choose BIOS to start · Click to replace") :
            "Click or drop a CUE, ISO or CHD";
        if (biosButton.hasAttribute("aria-busy")) find("#hint").textContent = "Starting Sega CD BIOS…";
    }
    function cancelRead() {
        generation++;
        load.removeAttribute("aria-busy");
        syncTray(true);
    }
    function syncTray(force = false) {
        if (!hardware) return;
        if (hardware.reading !== drive.hasAttribute("data-access")) drive.toggleAttribute("data-access", hardware.reading);
        if (!force && hardware.trayOpen === drive.hasAttribute("data-open")) return;
        const open = hardware.trayOpen;
        drive.toggleAttribute("data-open", open);
        if (open) {
            mountedTitle = undefined;
            mediaChanged();
        }
        const hasLid = hardware.model === 2;
        const door = hasLid ? "lid" : "tray";
        toggle.title = open ? "Close " + door : mountedTitle ? "Eject disc" : "Open " + door;
        toggle.setAttribute("aria-label", toggle.title);
        const status = load.hasAttribute("aria-busy") ? "Reading disc…" : open ? (hasLid ? "Lid open" : "Tray open") : "";
        const standard = hardware.timing.standard;
        find("#metadata").textContent = status ? standard + " · " + status : mountedTitle ?? standard + " · No disc";
        tray.title = mountedTitle ? "Replace " + mountedTitle : "Choose disc files";
        tray.setAttribute("aria-label", tray.title);
    }
    function replace(next: Preview | undefined, open = false, files?: File[]) {
        cancelPending();
        releaseTrack();
        disc = next;
        previewFiles = files;
        trackIndex = 0;
        updateTrack();
        playback();
        find("#error").hidden = true;
        render(open);
    }
    // A new selection, eject, reset or cartridge load supersedes an outstanding read.
    async function select(files: File[]) {
        if (tray.disabled) return report("Eject the cartridge before loading a disc.");
        cancelPending();
        const token = generation;
        const target = hardware;
        find("#error").hidden = true;
        try {
            if (files.some(file => /\.(zip|7z)$/i.test(file.name))) {
                throw new Error("Extract the archive first, then choose the CUE and all its BIN tracks together.");
            }
            const next = previewDisc(files);
            if (!target) return replace(next, false, files);
            load.setAttribute("aria-busy", "true");
            syncTray(true);
            const image = await mount(files);
            if (target !== hardware || token !== generation) return;
            await bootDisc(image, () => token === generation && target === hardware);
            if (token === generation) mountedTitle = next.title;
        } catch (error) {
            if (token === generation) report(errorMessage(error));
        } finally {
            if (target && token === generation) {
                load.removeAttribute("aria-busy");
                syncTray(true);
                focusScreen();
            }
        }
    }
    // Request the handle during the drop event. On local HTML pages Chrome
    // can supply this handle even when the legacy directory URI is unusable.
    async function selectFolder(entry: FileSystemDirectoryEntry, handle?: Promise<FileSystemDirectoryHandle | FileSystemFileHandle | null>) {
        if (tray.disabled) return report("Eject the cartridge before loading a disc.");
        cancelPending();
        const token = generation;
        const media = /\.(cue|bin|iso|chd|wav|flac|ogg|mp3)$/i;
        try {
            const folder = await handle?.catch(() => undefined);
            const files: File[] = [];
            if (folder?.kind === "directory") {
                for await (const item of folder.values()) {
                    if (token !== generation) return;
                    if (item.kind === "file" && media.test(item.name)) files.push(await (item as FileSystemFileHandle).getFile());
                }
            } else {
                const reader = entry.createReader();
                while (token === generation) {
                    const entries = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
                    if (!entries.length) break;
                    for (const item of entries) {
                        if (item.isFile && media.test(item.name)) {
                            files.push(await new Promise<File>((resolve, reject) => (item as FileSystemFileEntry).file(resolve, reject)));
                        }
                    }
                }
            }
            if (token === generation) select(files);
        } catch {
            if (token === generation) report("Choose the CUE and its tracks together with Load disc.");
        }
    }
    toggle.addEventListener("click", () => {
        if (!hardware) return replace(undefined, !drive.hasAttribute("data-open"));
        cancelRead();
        hardware.setTray(!hardware.trayOpen);
        syncTray();
        focusScreen();
    });
    for (const target of [tray, load]) {
        target.addEventListener("click", () => discPicker.click());
    }
    discPicker.addEventListener("change", () => {
        if (discPicker.files?.length) select(Array.from(discPicker.files));
        discPicker.value = "";
    });
    discPicker.addEventListener("cancel", focusScreen);
    biosButton.addEventListener("click", () => biosPicker.click());
    biosPicker.addEventListener("change", () => {
        const file = biosPicker.files?.[0];
        biosPicker.value = "";
        if (file && !biosButton.hidden) selectBios(file);
    });

    return {
        syncTray, cancelRead,
        drop(transfer: DataTransfer, selectROM: (file: File) => void) {
            const files = Array.from(transfer.files);
            const item: DropItem | undefined = transfer.items.length === 1 ? transfer.items[0] : undefined;
            const entry = item?.webkitGetAsEntry?.();
            if (entry?.isDirectory) selectFolder(entry as FileSystemDirectoryEntry, item?.getAsFileSystemHandle?.());
            else if (isDiscDrop(files) || /\.(7z|zip)$/i.test(files[0]?.name ?? "")) select(files);
            else if (files.length) selectROM(files[0]);
        },
        async readPreview() {
            if (!previewFiles || !disc) return;
            try { return { title: disc.title, image: await mount(previewFiles) }; }
            catch (error) { return { error: errorMessage(error) }; }
        },
        mounted(title: string) {
            mountedTitle = title;
            syncTray(true);
        },
        checking(active: boolean) {
            if (active) biosButton.setAttribute("aria-busy", "true");
            else biosButton.removeAttribute("aria-busy");
            if (!tray.disabled && !hardware) render(drive.hasAttribute("data-open"));
        },
        pause: () => player.pause(),
        volume(level: number) {
            player.muted = level === 0;
            player.volume = level;
        },
        standby(idle: boolean, memory?: CdBootMemory) {
            if (hardware?.media !== memory?.media) mountedTitle = undefined;
            hardware = memory;
            if (!idle) previewFiles = undefined;
            tray.disabled = !idle && !hardware;
            toggle.disabled = !idle && !hardware;
            tray.title = idle ? "Choose disc files" : hardware ? "Empty Sega CD drive" : "Eject the cartridge to use the drive";
            tray.setAttribute("aria-label", tray.title);
            if (!idle) toggle.title = tray.title;
            find("#disc-info").hidden = biosButton.hidden = !idle;
            load.hidden = !idle && !hardware;
            find("#load-rom").hidden = !!hardware;
            find("#rom-info").hidden = find("#pause-btn").hidden = find("#reset-btn").hidden = idle;
            find("#load-rom").classList.toggle("primary", !idle);
            if (!hardware && !disc) drive.removeAttribute("data-access");
            if (idle) render(false);
            else if (disc || (!hardware && drive.hasAttribute("data-open"))) {
                releaseTrack();
                disc = undefined;
                updateTrack();
                playback();
                drive.removeAttribute("data-open");
            }
            syncTray(true);
        }
    };
}
