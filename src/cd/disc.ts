/** Validates Mode 1 disc layouts and loads the data and audio extents used by the drive. */
import { Hash, hash } from "fast-sha256";
import { AUDIO_BYTES, AudioTracks, numberedAudio, readCompanion, type DecodeAudio, type LocalFile, type Track } from "./tracks.js";

interface CueTrack {
    file: LocalFile;
    stride: number;
    zero?: number;
    one?: number;
    gap: number;
}

function time(msf: string) {
    const match = /^(\d{1,2}):([0-5]\d):([0-7]\d)$/.exec(msf);
    if (!match || +match[3] >= 75) throw new Error("Invalid CUE time " + msf);
    return (+match[1] * 60 + +match[2]) * 75 + +match[3];
}

function parseCue(sheet: string, files: readonly LocalFile[]) {
    const tracks: CueTrack[] = [];
    let file: LocalFile | undefined, track: CueTrack | undefined;
    for (const line of sheet.split(/\r?\n/)) {
        const [key, a, b] = line.trim().toUpperCase().split(/\s+/);
        if (key === "FILE") {
            const match = /^FILE\s+(?:"(.+)"|(\S+))\s+BINARY$/i.exec(line.trim());
            if (!match) throw new Error("Use a BINARY CUE sheet with raw tracks or choose the ISO alone.");
            const name = (match[1] ?? match[2]).split(/[\\/]/).pop()!;
            const matches = files.filter(item => item.name.toLowerCase() === name.toLowerCase());
            if (!matches.length) throw new Error(`Missing ${name}. Choose the CUE and all its tracks together, or drop their folder.`);
            if (matches.length > 1) throw new Error("Ambiguous CUE filename " + name);
            file = matches[0];
            if (tracks.some(item => item.file === file)) throw new Error("Repeated CUE file " + name);
            track = undefined;
        } else if (key === "TRACK") {
            if (!file || +a !== tracks.length + 1 || tracks.length >= 99) throw new Error("Expected sequential CUE tracks starting at 01.");
            if (tracks.length ? b !== "AUDIO" : !/^MODE1\/(2048|2352)$/.test(b)) {
                throw new Error("Expected one Mode 1 data track followed by optional AUDIO tracks.");
            }
            track = { file, stride: b === "MODE1/2048" ? 2048 : 2352, gap: 0 };
            tracks.push(track);
        } else if (key === "INDEX" || key === "PREGAP") {
            if (!track) throw new Error("CUE index or gap before TRACK.");
            if (key === "PREGAP") track.gap = time(a);
            else if (a === "00" && track.zero === undefined && track.one === undefined) track.zero = time(b);
            else if (a === "01" && track.one === undefined) track.one = time(b);
            else throw new Error("Expected optional INDEX 00 and one INDEX 01 per track.");
        } else if (key === "POSTGAP") throw new Error("CUE POSTGAP is unsupported.");
    }
    if (!tracks.length) throw new Error("No tracks in this CUE sheet.");
    return tracks;
}

// INDEX values are file-relative. The first data byte at INDEX 01 defines disc LBA 0.
function layout(items: CueTrack[]) {
    let cursor = 0;
    return items.map(({ file, stride, zero, one, gap }, i): Track => {
        const next = items[i + 1];
        const shared = next?.file === file;
        const from = zero ?? one;
        const to = shared ? next.zero ?? next.one : file.size / stride;
        if (one === undefined || from === undefined || to === undefined || !Number.isInteger(to) ||
            from > one || one >= to || to * stride > file.size || (shared && next.stride !== stride)) {
            throw new Error("Invalid sector size or CUE indices in " + file.name);
        }
        const start = i ? cursor + gap + one - from : 0;
        cursor = start + to - one;
        if (cursor + 150 >= 100 * 60 * 75) throw new Error("Disc exceeds the CD time range.");
        return { start, end: cursor, data: !i };
    });
}

function checkHeader(bytes: Uint8Array, length: number) {
    if (String.fromCharCode(...bytes.subarray(0, 14)) !== "SEGADISCSYSTEM") {
        throw new Error("Missing Sega CD system header. Choose a Mode 1 Sega CD image.");
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    function program(at: number) {
        const offset = view.getUint32(at), size = view.getUint32(at + 4);
        if (offset + size > length) throw new Error("Sega CD program extends beyond the data track.");
        return { offset, size, destination: view.getUint32(at + 8), entry: view.getUint32(at + 12) };
    }
    // The boot program identifies the disc territory more reliably than the
    // text at $1F0 (even the US Snatcher disc says J). Leave unknowns to firmware.
    const marker = bytes[0x20b];
    const region = marker === 0x7a ? "US" : marker === 0x64 ? "EU" : marker === 0xa1 ? "JP" : undefined;
    return { initial: program(0x30), sub: program(0x40), region } as const;
}

// The browser can hash bounded blocks off the UI thread. Headless runs use
// the same SHA-256 construction without depending on Web Crypto or the DOM.
type Digest = (block: Uint8Array) => Promise<Uint8Array>;
const hex = (digest: Hash) => Array.from(digest.digest(), b => b.toString(16).padStart(2, "0")).join("");

async function identify(bytes: Uint8Array, layout: string, digest: Digest) {
    const h = new Hash().update(Uint8Array.from(layout, c => c.charCodeAt(0)));
    const step = 2 ** 20;
    for (let i = 0; i < bytes.length; i += step) h.update(await digest(bytes.subarray(i, i + step)));
    return hex(h);
}

async function identifyAudio(audio: AudioTracks, digest: Digest) {
    const h = new Hash();
    for await (const bytes of audio.blocks()) h.update(await digest(bytes));
    return hex(h);
}

export async function readDisc(files: readonly LocalFile[], options: {
    stream?: boolean; decode?: DecodeAudio; digest?: Digest;
} = {}) {
    const sheets = files.filter(file => /\.cue$/i.test(file.name));
    const images = files.filter(file => /\.iso$/i.test(file.name));
    if (files.some(file => /\.chd$/i.test(file.name))) throw new Error("CHD is preview only. Load a Mode 1 ISO or a CUE with its BIN tracks.");
    if (sheets.length > 1 || images.length > 1) throw new Error("Choose one disc set at a time.");
    const sheet = sheets[0];
    if (sheet?.size > 1048576) throw new Error("CUE sheet exceeds 1 MiB.");
    if (!sheet && !images.length) throw new Error("Choose a Mode 1 ISO or the CUE and all its BIN tracks.");
    const items = sheet ? parseCue(await sheet.text(), files) : [{ file: images[0], stride: 2048, one: 0, gap: 0 }];
    const tracks = layout(items);
    const { file, stride, one } = items[0];
    const start = one! * stride;
    const raw = stride === 2352;
    // Validate the system header before reading any soundtrack files.
    const bytes = new Uint8Array(await file.slice(start, start + tracks[0].end * stride).arrayBuffer());
    if (bytes.length !== tracks[0].end * stride) throw new Error("Incomplete data track.");
    function sector(lba: number) {
        if (!Number.isInteger(lba) || lba < 0 || lba >= tracks[0].end) return;
        const offset = lba * stride + (raw ? 16 : 0);
        if (raw && bytes[offset - 1] !== 1) throw new Error("Expected raw Mode 1 sector at LBA " + lba);
        return bytes.subarray(offset, offset + 2048);
    }
    const header = checkHeader(sector(0)!, tracks[0].end * 2048);
    const audio = new AudioTracks();
    // Retain the raw 16-bit samples in their original format. A stored INDEX 00
    // has real sectors, while a synthetic PREGAP consumes no file bytes.
    for (let i = 1; i < items.length; i++) {
        const item = items[i], track = tracks[i];
        const from = item.zero ?? item.one!;
        const first = track.start - (item.one! - from);
        await audio.raw(item.file, from * AUDIO_BYTES, first, track.end, !!options.stream);
    }
    if (!sheet) {
        for (const file of numberedAudio(files)) {
            const start = tracks[tracks.length - 1].end + 150;
            const end = audio.add(start, await readCompanion(file, options.decode));
            tracks.push({ start, end, data: false });
        }
    }
    // The slot namespace includes data, TOC and stored pregaps, independent of filenames.
    // Only the first save or restore reads the entire soundtrack. Retry failed reads.
    const digest = options.digest ?? (async block => hash(block));
    const table = tracks.map(({ start, end }, i) => {
        const item = items[i];
        const stored = item?.zero === undefined ? 0 : item.one! - item.zero;
        return [start, end, stored];
    });
    const id = await identify(bytes, JSON.stringify([stride, table]), digest);
    let sound: Promise<string> | undefined;
    function audioId() {
        return sound ??= identifyAudio(audio, digest).catch(error => {
            sound = undefined;
            throw error;
        });
    }
    return { tracks, header, sector, audio, end: tracks[tracks.length - 1].end, id, audioId };
}

export type Disc = Awaited<ReturnType<typeof readDisc>>;
