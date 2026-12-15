/** Models Sega CD gate-array registers, the sub timer, interrupt arbitration and the CD transport. */
import type { State } from "../state.js";
import type { Disc } from "./disc.js";
import { SUB_HZ } from "./audio.js";
import { Cdd } from "./cdd.js";
import { Cdc } from "./cdc.js";
import { StampEngine } from "./stamp.js";
import { Pcm } from "./pcm.js";
import { WordRam } from "./wordRam.js";

export type Width = 8 | 16;
export interface CdEvent {
    clock: number;
    event: "request" | "grant" | "release" | "reset" | "mode" | "stall" | "resume" | "irq" | "ack" | "command" | "tray" | "mail" | "sector" | "dma" |
        "stamp-start" | "stamp-end";
    side: "main" | "sub";
    address: number;
    value: number;
}

export function load(view: DataView, address: number, width: Width) {
    return width === 8 ? view.getUint8(address) : view.getUint16(address);
}
export function store(view: DataView, address: number, width: Width, value: number) {
    if (width === 8) view.setUint8(address, value);
    else view.setUint16(address, value);
}

export { SUB_HZ };
export class Gate {
    readonly program = new DataView(new ArrayBuffer(0x80000));
    readonly words = new WordRam();
    private readonly regs = new DataView(new ArrayBuffer(0x200));
    private readonly stamp = new StampEngine(this.words, this.regs);
    readonly pcm = new Pcm();
    private readonly decoder = new Cdc(this.regs, () => { if (this.mask & 32) this.raise(5); });
    private readonly drive: Cdd;
    private pending = 0;
    private watch = 0;
    private timer = Infinity;
    private period = 0;
    private driveFrame = 1;
    private control = 2;
    private grantAt = Infinity;
    clock = 0;
    protection = 0;
    bank = 0;
    hint = 0xffff;
    needReset = true;

    constructor(private readonly trace?: (event: CdEvent) => void, motorizedTray = true) {
        this.drive = new Cdd(this.regs, () => {
            this.decoder.reset();
            this.pending &= ~32;
        }, motorizedTray);
        this.resetDevices();
    }

    get mainProgram() { return !!(this.control & 2); }
    get reset() { return !(this.control & 1); }
    get media() { return this.drive.media; }
    get trayOpen() { return this.drive.trayOpen; }
    get reading() { return this.drive.reading; }
    insert(disc: Disc) {
        this.drive.syncAudio(this.clock);
        this.drive.insert(disc);
    }

    audioReady() { return this.drive.audioReady(); }

    mixAudio(out: Float32Array, first: number, rate: number) {
        this.pcm.sync(this.clock);
        this.drive.syncAudio(this.clock);
        this.pcm.output.mix(out, first, rate, 0.75);
        this.drive.audio.output.mix(out, first, rate, 0.5);
    }

    get mask() { return this.regs.getUint8(0x33); }
    get irq() { return 31 - Math.clz32((this.pending & this.mask) | 1); }
    get nextEvent() { return Math.min(this.decoder.deadline, this.grantAt, this.stamp.deadline, this.timer, Math.ceil(this.driveFrame * SUB_HZ / 75)); }

    log(event: CdEvent["event"], side: CdEvent["side"], address: number, value: number) {
        this.trace?.({ clock: this.clock, event, side, address, value });
    }

    private resetDevices() {
        this.pending = this.period = 0;
        this.stamp.deadline = Infinity;
        this.timer = Infinity;
        this.watch = Math.floor(this.clock / 384);
        this.regs.setUint16(4, 0);
        this.regs.setUint32(8, 0xffffffff);
        new Uint8Array(this.regs.buffer, 0x30).fill(0);
        this.regs.setUint16(0x36, 0x100);
        this.regs.setUint8(0x41, 15);
        this.decoder.reset();
    }

    private raise(level: number) {
        this.pending |= 1 << level;
        this.log("irq", "sub", 0xff8032, level);
    }

    acknowledge(level: number) {
        this.pending &= ~(1 << level);
        this.log("ack", "sub", 0xff8032, level);
    }

    advance(to: number): void {
        while (this.nextEvent <= to) {
            this.clock = this.nextEvent;
            if (this.clock === this.grantAt) {
                this.control = 3;
                this.grantAt = Infinity;
                this.log("grant", "main", 0xa12001, 3);
            }
            if (this.clock === this.decoder.deadline) this.decoder.advance(this.writeDma);
            if (this.clock === this.stamp.deadline && this.stamp.advance()) {
                this.log("stamp-end", "sub", 0xff8058, this.regs.getUint16(0x58));
                if (this.mask & 2) this.raise(1);
            }
            if (this.clock === this.timer) {
                this.timer += this.period;
                if (this.mask & 8) this.raise(3);
            }
            if (this.clock * 75 >= this.driveFrame * SUB_HZ) {
                this.driveFrame++;
                this.drive.syncAudio(this.clock);
                this.drive.tick(this.receive);
                if (this.regs.getUint8(0x37) & 4) this.raise(4);
            }
        }
        this.clock = to;
    }

    private readonly receive = (lba: number, data?: Uint8Array) => {
        if (data) this.log("sector", "sub", 0xff8006, lba);
        this.decoder.decode(lba, data);
    };

    private readonly writeDma = (mode: number, address: number, word: number) => {
        if (mode === 5) {
            if (this.mainProgram) return false;
            this.program.setUint16(address & 0x7fffe, word);
        } else if (mode === 7) {
            if (this.words.subBlocked) return false;
            this.words.sub(0xc0000 | (address & 0x3fffe), 16, word);
        } else {
            this.pcm.write(0x1000 | (address & 4095), word >>> 8, this.clock);
            this.pcm.write(0x1000 | ((address + 1) & 4095), word, this.clock);
        }
        this.log("dma", "sub", address, word);
        return true;
    };

    setTray(open: boolean) {
        if (this.trayOpen !== open) this.log("tray", "sub", 0xff8038, open ? 1 : 0);
        this.drive.syncAudio(this.clock);
        this.drive.setTray(open);
    }

    host(sub: boolean) { return this.decoder.host(sub); }

    read(offset: number, width: Width, sub = false): number {
        const index = offset & ~1;
        let word: number;
        switch (index) {
            case 0:
                word = sub ? (this.regs.getUint8(0) << 8) | 1 :
                    this.control | ((this.mask & 4) << 13) | ((this.pending & 4) << 6);
                break;
            case 2:
                word = this.protection << 8 | (sub ? this.words.subMode : this.bank << 6 | this.words.mainMode);
                break;
            case 4: word = this.regs.getUint16(4) & (sub ? 0xffff : 0xc700); break;
            case 6:
                if (!sub) return width === 16 ? this.hint : 0;
                if (offset === 6 && width === 8) return 0;
                return this.decoder.port(this.clock);
            case 8: return sub && width === 16 ? this.host(true) : load(this.regs, offset, width);
            case 12: word = (Math.floor(this.clock / 384) - this.watch) & 0xfff; break;
            default:
                if (offset >= 0x50 && offset < 0x58) {
                    const bits = this.regs.getUint16(0x4e) >>> ((0x56 - index) * 2);
                    const colors = this.regs.getUint8(0x4d);
                    word = 0;
                    for (let i = 3; i >= 0; i--) word = word * 16 + ((colors >> ((bits >> i & 1) * 4)) & 15);
                } else return load(this.regs, offset, width);
        }
        return width === 16 ? word : (offset & 1 ? word & 255 : word >>> 8);
    }

    write(offset: number, width: Width, value: number, sub = false, boundary = this.clock) {
        const index = offset & ~1;
        const high = width === 16 ? value >>> 8 : value;
        const low = width === 16 || (offset & 1);
        const side = sub ? "sub" : "main";
        if (index >= 0x0e && index < 0x30) {
            if (index === 0x0e) this.regs.setUint8(sub ? 15 : 14, value);
            else if (sub === (offset >= 0x20)) store(this.regs, offset, width, value);
            else return;
            this.log("mail", side, (sub ? 0xff8000 : 0xa12000) + offset, value);
            return;
        }
        if (index === 2) {
            const before = this.words.subMode;
            if (sub) this.words.subSelect(value);
            else {
                if (offset === 2) this.protection = high;
                if (low) {
                    this.bank = (value >>> 6) & 3;
                    this.words.mainSelect(value);
                }
            }
            if (this.words.subMode !== before) {
                this.log("mode", side, (sub ? 0xff8000 : 0xa12000) + offset, this.words.subMode);
            }
            return;
        }
        if (!sub) {
            if (index === 6 && width === 16) this.hint = value;
            if (index !== 0) return;
            if (low) {
                const before = this.control;
                const requested = value & 1 ? value & 3 : 2;
                this.grantAt = Infinity;
                if (requested === 3 && before === 1 && boundary > this.clock) {
                    // Finish the active sub instruction before exposing its RAM to the main CPU.
                    this.grantAt = boundary;
                    this.log("request", side, 0xa12001, requested);
                } else this.control = requested;
                if (this.reset) this.needReset = true;
                if (before !== this.control) this.log(this.reset ? "reset" : this.mainProgram ? "grant" : "release",
                    side, 0xa12001, this.control);
            }
            if (offset === 0 && (high & 1) && (this.mask & 4)) this.raise(2);
            return;
        }
        // The graphics parameter ports are word-wide. A byte drives both
        // lanes, including the write that starts a trace-vector operation.
        if (index >= 0x5a && index <= 0x66) {
            const word = width === 16 ? value : (value & 255) * 0x101;
            this.regs.setUint16(index, word);
            if (index === 0x66) {
                this.stamp.start(word, this.clock);
                this.log("stamp-start", "sub", 0xff8066, word);
            }
            return;
        }
        switch (index) {
            case 0:
                if (!offset) this.regs.setUint8(0, high);
                if (low && !(value & 1)) this.resetDevices();
                break;
            case 4:
                if (offset === 4) {
                    this.regs.setUint16(10, 0);
                    this.decoder.destination(high, this.clock);
                }
                if (low) this.regs.setUint8(5, value & 15);
                break;
            case 6: if (low) this.decoder.port(this.clock, value); break;
            case 8: if (width === 16) this.host(true); break;
            case 12: if (width === 16) this.watch = Math.floor(this.clock / 384); break;
            case 0x30:
                if (low) {
                    this.regs.setUint8(0x31, value);
                    this.period = ((value & 255) + 1) * 384;
                    this.timer = value & 255 ? this.clock + this.period : Infinity;
                }
                break;
            case 0x32: if (low) this.regs.setUint8(0x33, value & 0x7e); break;
            case 0x34:
                if (width === 16) {
                    this.drive.syncAudio(this.clock);
                    this.drive.audio.fade(value);
                }
                break;
            case 0x36: if (low) this.regs.setUint8(0x37, value & 4); break;
            case 0x4a:
                if (low) {
                    store(this.regs, offset, width, value);
                    const code = this.regs.getUint8(0x42) & 15;
                    this.log("command", "sub", 0xff8042, code);
                    const open = this.trayOpen;
                    this.drive.syncAudio(this.clock);
                    this.drive.command(code);
                    if (open !== this.trayOpen) this.log("tray", "sub", 0xff8038, this.trayOpen ? 1 : 0);
                }
                break;
            case 0x58: if (low) this.regs.setUint8(0x59, value & 7); break;
            case 0x4c: this.regs.setUint8(0x4d, value); break;
            default:
                if (offset < 0x38 || offset >= 0x42) store(this.regs, offset, width, value);
        }
    }

    syncState(s: State): void {
        s.block(this.program);
        s.block(this.regs);
        this.clock = s.int(this.clock);
        this.pending = s.int(this.pending, 0x7f);
        this.watch = s.int(this.watch, Math.floor(this.clock / 384));
        this.timer = s.deadline(this.timer);
        this.period = s.int(this.period, 256 * 384);
        this.driveFrame = s.int(this.driveFrame);
        this.control = s.choice(this.control, [1, 2, 3]);
        this.grantAt = s.deadline(this.grantAt);
        this.protection = s.int(this.protection, 255);
        this.bank = s.int(this.bank, 3);
        this.hint = s.int(this.hint, 65535);
        this.needReset = s.flag(this.needReset);
        this.words.syncState(s);
        this.decoder.syncState(s);
        this.stamp.syncState(s);
        this.pcm.syncState(s, this.clock);
        this.drive.syncState(s, this.clock);
        if (this.nextEvent <= this.clock || (this.timer !== Infinity && !this.period) ||
            this.driveFrame !== Math.floor(this.clock * 75 / SUB_HZ) + 1) {
            throw new Error("Invalid CD scheduler state");
        }
    }
}
