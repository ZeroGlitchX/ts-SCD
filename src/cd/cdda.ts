/** Runs the disc DAC and Model 1 fader at 44.1 kHz on the emulated drive clock. */
import type { State } from "../state.js";
import { CD_HZ, SECTOR_FRAMES, StereoBuffer, SUB_HZ } from "./audio.js";
import type { AudioTracks } from "./tracks.js";

export class Cdda {
    readonly output = new StereoBuffer(CD_HZ);
    private position = -1;
    private sector?: DataView | null;
    private volume = 1024;
    private target = 1024;

    get lba() { return Math.floor(this.position / SECTOR_FRAMES); }

    start(lba: number) {
        if (this.position < 0) this.position = lba * SECTOR_FRAMES;
    }

    stop() {
        this.position = -1;
        this.sector = undefined;
    }

    fade(word: number) {
        this.target = Math.min(1024, (word & 0xffff) >>> 4);
    }

    sync(clock: number, source?: AudioTracks) {
        // Reduce the ratio first to keep the product exact on long runs.
        const end = Math.floor(clock * (CD_HZ / 100) / (SUB_HZ / 100));
        while (this.output.frames < end) {
            let left = 0, right = 0;
            if (source && this.position >= 0) {
                const at = (this.position % SECTOR_FRAMES) * 4;
                // Undefined needs a lookup after restore. Null marks a silent gap.
                if (!at || this.sector === undefined) this.sector = source.sector(this.lba) ?? null;
                if (this.sector && at < this.sector.byteLength) {
                    left = this.sector.getInt16(at, true);
                    right = this.sector.getInt16(at + 2, true);
                }
                this.position++;
            }
            // Above the bottom four levels the LC7883 gain changes in steps of four.
            const gain = (this.volume < 4 ? this.volume : this.volume & ~3) / 1024;
            this.output.push(left * gain, right * gain);
            this.volume += Math.sign(this.target - this.volume);
        }
    }

    syncState(s: State, clock: number, discEnd: number): void {
        this.position = s.int(this.position + 1, (discEnd + 2) * SECTOR_FRAMES) - 1;
        this.volume = s.int(this.volume, 1024);
        this.target = s.int(this.target, 1024);
        this.output.syncState(s, clock);
        // A restored cursor may start in the middle of a streamed sector.
        if (s.loading) this.sector = undefined;
    }
}
