/** Groups local file metadata for the tray preview without reading sectors or inventing a TOC. */
interface LocalFile {
    readonly name: string;
    readonly size: number;
}

const audio = /\.(mp3|wav|flac|ogg)$/i;
const image = /\.(iso|chd|cue)$/i;

// A single .bin stays on the cartridge path. A sheet identifies a raw disc set.
export function isDiscDrop(files: readonly LocalFile[]): boolean {
    return files.length > 1 || files.some(file => image.test(file.name) || audio.test(file.name));
}

export function previewDisc<T extends LocalFile>(files: readonly T[]) {
    const images = files.filter(file => image.test(file.name));
    const sheet = images.find(file => /\.cue$/i.test(file.name));
    const primary = sheet ?? images[0];
    if (!primary) throw new Error("Select a CUE, ISO or CHD. Include the CUE sheet for a BIN disc.");
    if (images.length > 1 && !(sheet && images.length === 2 && images.some(file => /\.iso$/i.test(file.name)))) {
        throw new Error("Choose one disc set at a time.");
    }
    if (files.some(file => !file.size)) throw new Error("One of the selected files is empty.");
    if (files.some(file => !image.test(file.name) && !audio.test(file.name) &&
        !(sheet && /\.bin$/i.test(file.name)))) {
        throw new Error("Choose only the disc image, its sheet and companion tracks.");
    }

    const tracks = files.filter(file => audio.test(file.name))
        .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
    const format = primary.name.slice(-3).toUpperCase();
    const title = primary.name.slice(0, -4) || primary.name;
    const size = files.reduce((total, file) => total + file.size, 0);
    return { title, format, tracks, size };
}
