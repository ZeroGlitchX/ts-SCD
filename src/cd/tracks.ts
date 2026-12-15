/** Maps raw CD-DA and optional numbered ISO companions to stereo disc sectors. */
import { CD_HZ, SECTOR_FRAMES } from "./audio.js";

export interface LocalFile {
    readonly name: string;
    readonly size: number;
    text(): Promise<string>;
    slice(from: number, to: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

export interface Track {
    readonly start: number;
    readonly end: number;
    readonly data: boolean;
}

export type DecodeAudio = (bytes: ArrayBuffer, name: string) => Promise<DataView>;
export const AUDIO_BYTES = SECTOR_FRAMES * 4;
const WINDOW = 8 * 75;

// Without a TOC the only reliable track number is the one on the file.
// Keep a bare ISO playable when there are no companions.
export function numberedAudio(files: readonly LocalFile[]) {
    const tracks = files.filter(file => /\.(wav|flac|ogg|mp3)$/i.test(file.name)).map(file => {
        const match = /(\d+)\)?\.(wav|flac|ogg|mp3)$/i.exec(file.name);
        return { file, number: Number(match?.[1]) };
    }).sort((a, b) => a.number - b.number);
    if (tracks.some(({ number }, i) => number !== i + 2 || number > 99)) {
        throw new Error("Number ISO audio tracks consecutively from 02, or load the ISO alone.");
    }
    return tracks.map(track => track.file);
}

// Uncompressed CD-quality WAV also works in a headless core without a browser decoder.
function wave(bytes: ArrayBuffer) {
    if (bytes.byteLength < 12) return;
    const view = new DataView(bytes);
    if (view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645) return;
    let stereo = false;
    for (let i = 12; i + 8 <= bytes.byteLength;) {
        const tag = view.getUint32(i);
        const length = view.getUint32(i + 4, true);
        i += 8;
        if (i + length > bytes.byteLength) return;
        if (tag === 0x666d7420 && length >= 16) {
            stereo = view.getUint16(i, true) === 1 && view.getUint16(i + 2, true) === 2 &&
                view.getUint32(i + 4, true) === CD_HZ && view.getUint16(i + 14, true) === 16;
        }
        if (tag === 0x64617461 && stereo && length && !(length % 4)) return new DataView(bytes, i, length);
        i += length + (length & 1);
    }
    return undefined;
}

export async function readCompanion(file: LocalFile, decode?: DecodeAudio) {
    const data = await file.slice(0, file.size).arrayBuffer();
    const pcm = wave(data) ?? await decode?.(data, file.name);
    if (!pcm?.byteLength || pcm.byteLength % 4) {
        throw new Error("Use stereo 16-bit 44.1 kHz WAV or a supported browser codec for " + file.name);
    }
    return pcm;
}

interface Window {
    start: number;
    end: number;
    file: LocalFile;
    offset: number;
}

async function load(window: Window) {
    const { start, end, file, offset } = window;
    const length = (end - start) * AUDIO_BYTES;
    const buffer = await file.slice(offset, offset + length).arrayBuffer();
    if (buffer.byteLength !== length) throw new Error("Incomplete audio track in " + file.name);
    return new DataView(buffer);
}

export class AudioTracks {
    private readonly windows: Window[] = [];
    private readonly active = new Map<Window, { samples?: DataView; error?: Error }>();

    async raw(file: LocalFile, offset: number, first: number, end: number, stream: boolean) {
        if (!stream) {
            this.add(first, await load({ start: first, end, file, offset }));
            return;
        }
        for (let start = first; start < end; start += WINDOW) {
            this.windows.push({ start, end: Math.min(start + WINDOW, end), file,
                offset: offset + (start - first) * AUDIO_BYTES });
        }
    }

    // Browser slices are capped at 65 ms (under five sectors). Read one second
    // ahead, and wait at a slice boundary only if the next slice needs the data.
    ready(lba: number, through = lba) {
        if (!this.windows.length) return true;
        for (const w of this.active.keys()) {
            if (w.end <= lba || w.start > through + 75) this.active.delete(w);
        }
        let ready = true;
        for (const w of this.windows) {
            if (w.end <= lba) continue;
            if (w.start > through + 75) break;
            // Each read owns its cache entry. A late read after a seek cannot
            // overwrite a newer read of the same part of the file.
            const entry = this.active.get(w) ?? {};
            if (!this.active.has(w)) {
                this.active.set(w, entry);
                load(w).then(data => {
                    entry.samples = data;
                }, () => {
                    entry.error = new Error("Could not read audio from " + w.file.name);
                });
            }
            if (w.start <= through + 6) {
                if (entry.error) throw entry.error;
                if (!entry.samples) ready = false;
            }
        }
        return ready;
    }

    private readonly spans: { start: number; end: number; samples: DataView }[] = [];

    add(start: number, samples: DataView) {
        const end = start + Math.ceil(samples.byteLength / AUDIO_BYTES);
        if (end + 150 >= 100 * 60 * 75) throw new Error("Disc exceeds the CD time range.");
        this.spans.push({ start, end, samples });
        return end;
    }

    // Fingerprint the same PCM bytes in either mode without evicting live playback.
    async *blocks() {
        for (const { samples } of this.spans) {
            const step = WINDOW * AUDIO_BYTES;
            for (let i = 0; i < samples.byteLength; i += step) {
                yield new Uint8Array(samples.buffer, samples.byteOffset + i, Math.min(step, samples.byteLength - i));
            }
        }
        for (const window of this.windows) yield new Uint8Array((await load(window)).buffer);
    }

    sector(lba: number): DataView | undefined {
        if (!Number.isInteger(lba)) return;
        const inRange = (s: { start: number; end: number }) => lba >= s.start && lba < s.end;
        const span = this.spans.find(inRange) ?? this.windows.find(inRange);
        if (!span) return; // Data tracks, explicit gaps and lead-out are silent.
        const samples = "samples" in span ? span.samples : this.active.get(span)?.samples;
        if (!samples) throw new Error("Audio track is still loading.");
        const at = (lba - span.start) * AUDIO_BYTES;
        const { buffer, byteOffset, byteLength } = samples;
        return new DataView(buffer, byteOffset + at, Math.min(AUDIO_BYTES, byteLength - at));
    }
}
