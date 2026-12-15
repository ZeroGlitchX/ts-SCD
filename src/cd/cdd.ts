/** Implements the tray, 75 Hz disc motion, TOC and ten-nibble CDD command replies. */
import type { State } from "../state.js";
import { Cdda } from "./cdda.js";
import type { Disc } from "./disc.js";

const PLAY = 1, SEEK = 2, SCAN = 3, PAUSE = 4, OPEN = 5, TOC = 9, EMPTY = 11, END = 12;

export class Cdd {
    readonly audio = new Cdda();
    private disc?: Disc;
    private state = EMPTY;
    private lba = 0;
    private delay = 0;
    private scan = 0;
    private readonly reply: Uint8Array;
    private readonly request: Uint8Array;
    constructor(private readonly regs: DataView, private readonly eject: () => void,
        private readonly motorizedTray: boolean) {
        this.reply = new Uint8Array(regs.buffer, 0x38, 10);
        this.request = new Uint8Array(regs.buffer, 0x42, 10);
    }

    get media() { return this.disc; }
    get trayOpen() { return this.state === OPEN; }
    get reading() { return this.state === PLAY && !this.delay; }

    audioReady() {
        if (!this.disc) return true;
        const head = this.audio.lba >= 0 ? this.audio.lba : this.lba;
        // Allow a resume anywhere in the next five drive ticks during a scan.
        const next = this.state === SCAN ? head + 5 * this.scan : head;
        return this.disc.audio.ready(Math.min(head, next), Math.max(head, next));
    }

    syncAudio(clock: number) {
        this.audio.sync(clock, this.reading ? this.disc?.audio : undefined);
    }

    private stopAudio() {
        this.audio.stop();
        this.regs.setUint8(0x36, 1);
    }

    insert(disc: Disc) {
        this.eject();
        this.disc = disc;
        this.setTray(false);
    }

    setTray(open: boolean) {
        if (open) {
            this.disc = undefined;
            this.eject();
        }
        this.delay = this.lba = 0;
        this.stopAudio();
        this.state = open ? OPEN : this.disc ? TOC : EMPTY;
        this.respond(this.state, 15);
    }

    tick(deliver: (lba: number, data?: Uint8Array) => void) {
        if (!this.disc) return;
        if (this.delay) { this.delay--; return; }
        if (this.state !== PLAY && this.state !== SCAN) return;
        // A pause may split a sector. Resume at the exact DAC sample and
        // let the next status tick follow that position without a sector jump.
        if (this.audio.lba >= 0) this.lba = this.audio.lba;
        if (this.lba >= this.disc.end) {
            this.stopAudio();
            this.state = END;
            return;
        }
        if (this.state === SCAN) {
            this.lba = Math.max(0, Math.min(this.disc.end, this.lba + this.scan));
            return;
        }
        const data = this.disc.sector(this.lba);
        const sound = this.lba >= this.disc.tracks[0].end;
        if (sound) this.audio.start(this.lba);
        this.regs.setUint8(0x36, sound ? 0 : 1);
        deliver(this.lba, data);
        this.lba++;
    }

    private respond(status: number, type: number, a = 0, b = 0, c = 0, flags = 0) {
        const r = this.reply;
        r[0] = status;
        r[1] = type;
        r[2] = Math.floor(a / 10); r[3] = a % 10;
        r[4] = Math.floor(b / 10); r[5] = b % 10;
        r[6] = Math.floor(c / 10); r[7] = c % 10;
        r[8] = flags;
        this.checksum();
    }

    private checksum() {
        let total = 0;
        for (let i = 0; i < 9; i++) total += this.reply[i];
        this.reply[9] = ~total & 15;
    }

    private position(type: number, frames: number, flags: number) {
        this.respond(this.state, type, Math.floor(frames / 4500), Math.floor(frames / 75) % 60, frames % 75, flags);
    }

    private report(type: number) {
        const disc = this.disc!;
        const index = disc.tracks.findIndex(track => track.end > this.lba);
        const track = disc.tracks[index];
        switch (type) {
            case 0: return this.position(0, this.lba + 150, track?.data ? 4 : 0);
            case 1: return this.position(1, Math.abs(this.lba - (track?.start ?? disc.end)), track?.data ? 4 : 0);
            case 2: return this.respond(this.state, 2, index + 1);
            case 3: return this.position(3, disc.end + 150, 0);
            case 4: return this.respond(this.state, 4, 1, disc.tracks.length);
            case 5: {
                const number = this.request[4] * 10 + this.request[5];
                const item = disc.tracks[number - 1];
                if (!item) return this.respond(this.state, 15);
                this.position(5, item.start + 150, number % 10);
                if (item.data) this.reply[6] |= 8;
                this.checksum();
                return;
            }
            case 6: return this.respond(this.state, 6);
            default: return this.respond(this.state, 15);
        }
    }

    command(code: number) {
        // Model 2 issues CLOSE during startup even with the lid physically
        // open. Only the lid switch can change its position on this drive.
        if (!this.motorizedTray && (code === 12 || code === 13)) return this.respond(this.state, 15);
        if (code === 13) return this.setTray(true);
        if (code === 12 || code === 1) {
            if (code === 12 || !this.trayOpen) this.setTray(false);
            return this.respond(0, 15);
        }
        if (!this.disc) return this.respond(this.state, 15);
        const q = this.request;
        switch (code) {
            case 0:
                if (this.delay > 3) return this.respond(SEEK, 15);
                if (this.state <= PAUSE && (this.reply[1] <= 2 || this.reply[1] === 15)) {
                    return this.report(this.reply[1] === 15 ? 0 : this.reply[1]);
                }
                break;
            case 2: return this.report(q[3]);
            case 3: case 4: {
                const target = (q[2] * 10 + q[3]) * 4500 + (q[4] * 10 + q[5]) * 75 + q[6] * 10 + q[7] - 150;
                const next = Math.min(this.disc.end, target);
                // Bound the seek in drive frames. Exact head movement depends on the mechanism.
                this.delay = 12 + Math.floor(Math.abs(next - this.lba) / 2250);
                this.stopAudio();
                this.lba = next;
                this.state = code === 3 ? PLAY : PAUSE;
                return this.respond(SEEK, 15);
            }
            case 6: case 10:
                this.regs.setUint8(0x36, 1);
                this.state = PAUSE;
                this.delay = 0;
                break;
            case 7:
                if (this.audio.lba >= 0) this.regs.setUint8(0x36, 0);
                this.state = PLAY;
                break;
            case 8: case 9: this.stopAudio(); this.state = SCAN; this.scan = code === 8 ? 30 : -30; break;
        }
        this.reply[0] = this.state;
        this.checksum();
    }

    syncState(s: State, clock: number): void {
        this.state = s.choice(this.state, [PLAY, SEEK, SCAN, PAUSE, OPEN, TOC, EMPTY, END]);
        if (Boolean(this.disc) !== (this.state !== OPEN && this.state !== EMPTY)) {
            throw new Error("Inconsistent CD drive state");
        }
        this.lba = s.int(this.lba + 150, (this.disc?.end ?? 0) + 151) - 150;
        this.delay = s.int(this.delay, 256);
        this.scan = s.choice(this.scan, [-30, 0, 30]);
        this.audio.syncState(s, clock, this.disc?.end ?? 0);
    }
}
