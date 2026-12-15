/** Synthesizes the RF5C164 voices and exposes their playback addresses to the sub CPU. */
import type { State } from "../state.js";
import { StereoBuffer, SUB_HZ } from "./audio.js";

const CLOCKS_PER_SAMPLE = 384;
const FRACTION = 11;
const POSITION_MASK = (65536 << FRACTION) - 1;

export class Pcm {
    private readonly wave = new Uint8Array(65536);
    private readonly channels = Array.from({ length: 8 }, () => ({
        position: 0, start: 0, loop: 0, step: 0, envelope: 0, pan: 0
    }));
    private selected = 0;
    private bank = 0;
    private enabled = false;
    private active = 0;
    readonly output = new StereoBuffer(SUB_HZ, CLOCKS_PER_SAMPLE);

    // Register and wave writes, including DMA, must not change earlier samples.
    sync(clock: number) {
        const end = Math.floor(clock / CLOCKS_PER_SAMPLE);
        while (this.output.frames < end) {
            let left = 0, right = 0;
            const mask = this.enabled ? this.active : 0;
            for (let i = 0; i < 8; i++) {
                if (!(mask & (1 << i))) continue;
                const voice = this.channels[i];
                let data = this.wave[voice.position >>> FRACTION];
                if (data === 0xff) {
                    voice.position = voice.loop << FRACTION;
                    data = this.wave[voice.loop];
                    if (data === 0xff) continue;
                } else voice.position = (voice.position + voice.step) & POSITION_MASK;
                // Sign-magnitude samples use a set sign bit for positive values.
                const level = (data & 128 ? data & 127 : -data) * voice.envelope;
                left += (level * (voice.pan & 15)) >> 5;
                right += (level * (voice.pan >>> 4)) >> 5;
            }
            this.output.push(left, right);
        }
    }

    read(port: number, clock: number) {
        if (port >= 0x1000) return this.wave[this.bank | (port & 4095)];
        if (port < 0x10 || port >= 0x20) return 255;
        this.sync(clock);
        const position = this.channels[(port >>> 1) & 7].position >>> FRACTION;
        return port & 1 ? position >>> 8 : position & 255;
    }

    write(port: number, data: number, clock: number) {
        this.sync(clock);
        data &= 255;
        const voice = this.channels[this.selected];
        switch (port) {
            case 0: voice.envelope = data; break;
            case 1: voice.pan = data; break;
            case 2: voice.step = (voice.step & 0xff00) | data; break;
            case 3: voice.step = (voice.step & 255) | (data << 8); break;
            case 4: voice.loop = (voice.loop & 0xff00) | data; break;
            case 5: voice.loop = (voice.loop & 255) | (data << 8); break;
            case 6:
                voice.start = data << (FRACTION + 8);
                if (!(this.active & (1 << this.selected))) voice.position = voice.start;
                break;
            case 7:
                this.enabled = !!(data & 128);
                if (data & 64) this.selected = data & 7;
                else this.bank = (data & 15) << 12;
                break;
            case 8:
                this.active = ~data & 255;
                this.channels.forEach((channel, i) => {
                    if (data & (1 << i)) channel.position = channel.start;
                });
                break;
            default:
                if (port >= 0x1000) this.wave[this.bank | (port & 4095)] = data;
        }
    }

    syncState(s: State, clock: number): void {
        s.block(this.wave);
        this.selected = s.int(this.selected, 7);
        this.bank = s.int(this.bank, 0xf000);
        this.enabled = s.flag(this.enabled);
        this.active = s.int(this.active, 255);
        for (const voice of this.channels) {
            voice.position = s.int(voice.position, POSITION_MASK);
            voice.start = s.int(voice.start, POSITION_MASK);
            voice.loop = s.int(voice.loop, 65535);
            voice.step = s.int(voice.step, 65535);
            voice.envelope = s.int(voice.envelope, 255);
            voice.pan = s.int(voice.pan, 255);
        }
        this.output.syncState(s, clock);
    }
}
