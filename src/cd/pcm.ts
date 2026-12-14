/** Clocks the RF5C164 sample addresses that streaming games use to refill wave RAM. */
const CLOCKS_PER_SAMPLE = 384;
const FRACTION = 11;
const POSITION_MASK = (65536 << FRACTION) - 1;

export class Pcm {
    private readonly wave = new Uint8Array(65536);
    private readonly channels = Array.from({ length: 8 }, () => ({
        position: 0, start: 0, loop: 0, step: 0
    }));
    private selected = 0;
    private bank = 0;
    private enabled = false;
    private active = 0;
    private sample = 0;

    // No position IRQ. Catch up before observing a counter or changing any
    // sample it could encounter. Integer sample boundaries survive short slices.
    private sync(clock: number) {
        const end = Math.floor(clock / CLOCKS_PER_SAMPLE);
        const elapsed = end - this.sample;
        this.sample = end;
        if (!this.enabled || !this.active || !elapsed) return;
        for (let i = 0; i < 8; i++) {
            if (!(this.active & (1 << i))) continue;
            const voice = this.channels[i];
            for (let n = 0; n < elapsed; n++) {
                if (this.wave[voice.position >>> FRACTION] === 255) {
                    voice.position = voice.loop << FRACTION;
                    if (this.wave[voice.loop] === 255) break;
                } else voice.position = (voice.position + voice.step) & POSITION_MASK;
            }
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
}
