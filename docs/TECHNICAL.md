# ts-SCD hardware and technical design

[README](../README.md) · [Milestones](PLAN.md) · [Genesis implementation](GENESIS-TECHNICAL.md)

## What runs today

The CD system runs [US, European and Japanese Model 1 and Model 2 firmware](COMPATIBILITY.md#firmware) on two 68000s in Node and the offline browser build. The animated no-disc screen and empty CD player are interactive. The cartridge core started from ts-GEN revision `1fde2e4` and the local ts-SCD baseline is `7e31a39`. Cartridge boot leaves the expansion disconnected. The [expansion diagnostic](#expansion-diagnostic) and the isolated upload trace remain available. [Disc data](#disc-boot-check) now reaches both processors. [CD and PCM audio](#expansion-audio) share the Genesis mixer. [Backup RAM and snapshots](#persistence-and-reproducibility) work for both CD models.

- [preview.ts](../src/cd/preview.ts) groups file metadata, identifies a primary sheet or image, sums the selection size and orders audio filenames numerically. It never parses a CUE, reads a sector, decompresses a CHD or executes firmware.
- [drive.ts](../src/drive.ts) connects the tray to the running gate array and operates the drawer, labels, Ready and Access lamps and browser audio preview. Opening the tray, replacing a set or successfully booting a cartridge releases the audio object URL. The Access lamp follows the drive or preview playback. File reads and candidate boots carry a selection number so a stale result cannot replace the active machine.
- [main.ts](../src/main.ts) manages cartridge and CD sessions, including input and pause controls. Both sessions use [browser.ts](../src/browser.ts) for frame timing, canvas output and Web Audio. A BIOS candidate must produce a nonuniform enabled frame within 240 frames before it replaces the preview. Single BIN drops are ambiguous, so they retain the original cartridge behavior. CD file selection uses the dedicated picker or a drop with the sheet. The browser host can be replaced without changing the CPU models.
- [biosPanel.ts](../src/biosPanel.ts) validates every file in an import with [parseBios](../src/cd/bios.ts) before saving any of them. The existing version 1 IndexedDB store uses `bios` for the revisioned default and list, and `bios/<sha256>` for the imported images. A single transaction checks the revision and writes changes. Only the selected image is read on boot. The CD session checks the digest against the selection before running. One-time boots bypass the library.
- [storage.ts](../src/storage.ts) uses the `ts-SCD` IndexedDB database and `scd_battery/` prefix. Preferences start with `scd_`. The inherited cartridge [binary format](../src/state.ts) keeps its version tag. CD states have separate version tags and keys.
- The browser and emulator sources live in [src/](../src/). TypeScript resolves imports such as `./drive.js` to [drive.ts](../src/drive.ts) and writes the JavaScript modules to `dist/`. `npm run typecheck` checks the full app and separately checks the core without DOM types.
- `npm run build:preview` bundles the compiled entry point `dist/main.js` into `dist/app.js` for the development page. `npm run build` rebuilds the preview and runs the [packager](../scripts/build-app.mjs) to produce identical portable pages at `dist/ts-SCD.html` and `dist/app/index.html`. The build embeds source assets only.

## Reference guide

Start with the manufacturer’s specifications, then use the matching sections of Sega’s development kit. The scans are hosted by third parties. Some OCR text misreads address digits. Check the scanned diagrams and the CPU side of each table before implementing a register.

| Evidence | Use |
| --- | --- |
| [Sega hardware history, original Mega-CD](https://www.sega.jp/history/hard/mega-cd/index.html) | Physical layout, second processor, capacities, graphics, audio and mixer. The front-loading case is the design reference. |
| [Sega manual collection and section index](https://www.megadrive.org/elbarto/megacd/Official%20Sega%20CD%20Manual/segacd_toc.html) | Find the hardware, PCM, BIOS, boot and disc manuals by printed page number. |
| [Mega-CD Hardware Manual v1.0, mapping](https://segaretro.org/images/5/51/Mega-CD_Hardware_Manual.pdf#page=19) · [register summary](https://segaretro.org/images/5/51/Mega-CD_Hardware_Manual.pdf#page=26) · [main CPU registers](https://segaretro.org/images/5/51/Mega-CD_Hardware_Manual.pdf#page=63) | The 1991 diagrams and tables define bus ownership, register widths, request/acknowledgement and memory modes. |
| [Software Development Manual, memory views](https://segaretro.org/images/archive/6/6f/20190509144929%21Mega-CD_Software_Development_Manual.pdf#page=9) · [backup RAM and PCM](https://segaretro.org/images/archive/6/6f/20190509144929%21Mega-CD_Software_Development_Manual.pdf#page=10) | Check how software is expected to use each window. Reserved ranges and physical aliases need separate tests. |
| [Mega-CD BIOS Manual, call summary](https://segaretro.org/images/archive/4/44/20190509114241%21MCDBios.pdf#page=7) | Follow requests across asynchronous drive, CD-ROM and CD audio operations. The firmware is an input supplied by the user. |
| [Mega-CD Disc Format Specifications, system ID](https://segaretro.org/images/archive/a/a5/20190509114738%21Mega-CD_Disc_Format_Specifications.pdf#page=20) | Identify system and data discs and locate the initial program (IP) and sub program (SP) descriptors. |
| [Sega CD technical bulletins](https://segaretro.org/images/2/2e/Sega-CD_Technical_Bulletins.pdf#page=31) | Check later clarifications, including audio timing and PCM access, against early manuals. |

Use [Genesis Plus GX at `2499cd3`](https://github.com/ekeeke/Genesis-Plus-GX/tree/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cd_hw) for reproducible comparisons. Match firmware, region, image and input first. Kega Fusion can provide a second playback comparison when available. Treat agreement as supporting evidence. For a conflict, record the first register or signal that differs, reproduce it with a minimal program and prefer measurements on the target revision. Keep the TypeScript implementation independent.

## Hardware model

The [Sega specifications](https://www.sega.jp/history/hard/mega-cd/index.html) list memory in bits. The capacities below are bytes. The 6 Mbit general allocation divides into 512 KiB of program RAM and 256 KiB of shared Word RAM. See the [memory controller implementation](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cd_hw/scd.c#L1640-L1778) for address-line and bank behavior to test.

| Component | Hardware target | First observable check |
| --- | --- | --- |
| Genesis host | Existing main 68000, Z80, VDP, YM2612, PSG, input and work RAM | Generated cartridge still reaches its expected first frame |
| Expansion CPU | Second 68000 at 12.5 MHz with its own bus, vectors, IRQs and reset | Read an uploaded program and signal completion to the host |
| Boot ROM and program RAM | 128 KiB read-only firmware, 512 KiB program RAM in four host banks | Vector reads and bank-specific sentinels |
| Gate array and Word RAM | Control/status exchange and 256 KiB of shared RAM | Exclusive ownership in 2M mode, exchanged halves in 1M mode |
| CD drive (CDD) and controller (CDC) | Separate transport, decoder, 16 KiB cache and DMA | Command latency, sector arrival, buffer wrap and transfer completion |
| PCM and CD audio | Eight stereo PCM voices, 64 KiB wave RAM, separate CD audio path | Loop, pan and track position at a fixed clock |
| Graphics hardware | Stamp and trace-vector processing into Word RAM | Compare transformed bytes before VDP display |
| Backup RAM | 8 KiB battery-backed internal storage | BIOS format, write and restart |

## Machine assembly and memory

[Machine](../src/machine.ts) takes a boot source, a [timing profile](../src/region.ts), expansion presence and a memory device. The power-on sequence reads the initial stack pointer, program counter and two instruction words through that device. Expansion boot requires an attached device. Disconnecting it means starting a fresh machine with the cartridge map. There is no live hardware swap.

[Genesis](../src/genesis.ts) keeps the `new Genesis(bytes, options)` cartridge API. It parses and identifies the image, selects the region and constructs [CartridgeMemory](../src/cartridgeMemory.ts). Board overlays precede the linear ROM. The 68000 sees power-of-two mirrors while an undriven Z80 or DMA read returns all ones. A restore initializes a separate machine from saved state, skips reset reads and replaces the active machine only after validation.

[MainBus](../src/bus.ts), VDP DMA and the [Z80 bank window](../src/soundBus.ts) use [BootMemory](../src/memory.ts) for `$000000–$7FFFFF` and `$A12000–$A1FFFF`. Each device decides which addresses it claims. Transfers carry the bus master, address, width and master tick. Reads distinguish vectors, instruction fetches and data. A word is one transaction. A debugger peek skips synchronization, tracing and device acknowledgement. The host still owns its built-in I/O, video ports, Z80 RAM and work RAM.

[IO](../src/io.ts) exposes expansion detection separately from the boot source. Bit 5 of `$A10001` clears when the expansion is present, as described in [Plutiedev’s cartridge boot guide](https://plutiedev.com/subcpu-in-mode1) and [SpritesMind’s hardware discussion](https://gendev.spritesmind.net/forum/viewtopic.php?t=1276). For export revision 0, NTSC changes from `$A0` to `$80` and PAL from `$E0` to `$C0`. Japanese CD hardware clears bit 7 and returns `$00`. The selected timing profile stays fixed for the lifetime of the machine.

### Expansion diagnostic

`npm run expansion` runs [the probe](../src/cd/probe.ts) under Node and builds an offline browser entry at `dist/expansion.html`. Both use the same generated 64 KiB device. It has no cartridge header. Four 16-bit vector reads yield stack pointer `$00FFFE00` and PC `$000040`. The program reads the version register and exercises three paths to one word.

| Master | Transfer | Expected result |
| --- | --- | --- |
| 68000 | Copy the word at `$8122` to `$8124` | `$5CA7` |
| Z80 | Select bank 1 and copy the byte at `$8123` to `$8127` | `$A7` |
| VDP | DMA one word from `$8122` to VRAM offset zero | `$5CA7` |

The tests compare the complete sequence of device accesses over 12,000 master ticks using one large slice, 397-tick slices and single ticks. The timestamps describe this emulator’s scheduler. The probe does not measure physical CD hardware.

## BIOS startup

[parseBios](../src/cd/bios.ts) copies the selected 128 KiB image and checks the raw big-endian header, territory, model, product and revision, declared address range, stack and reset vectors, and 16-bit payload checksum. It computes SHA-256 over the entire input before the gate array overrides the H-INT vector. The digest identifies the input. Matching the header and checksum does not certify authenticity.

[bootBios](../src/cd/boot.ts) assembles the main and sub processors with independent vectors and interrupt inputs. Normal startup executes the uploaded program after the main CPU releases reset and the sub bus. The browser yields during startup and keeps the active selection if validation or startup fails. A main reset retains work RAM, sub clock and drive state. Exiting the BIOS discards the entire CD machine.

The Model 1 [firmware profiles](../src/cd/bios.ts) distinguish the US `BR 000003-`, European `BR 000004-` and Japanese `BR 000002-` products. Early Japanese ROMs share the version number `1.00`. The domestic title at `$14B` identifies the build suffix. The J territory field alone would also include the Asian 1.00S image, which has no profile here.

Model 2 uses the `CD2 BOOT ROM` title. The US, European and Japanese images pair products `BR 000006-`, `BR 000007-` and `BR 000005-` with country fields `U 2`, `E 2` and `J 2` respectively. The five-character build at `$14B` must agree with the four-character product revision at `$18A`. This preserves suffixes such as `W` in `2.00W`. Checking the title also distinguishes the CDX and Multi-Mega, which can share a product identifier. See [tested revisions](COMPATIBILITY.md#model-2-investigation).

[Disc validation](../src/cd/disc.ts) checks the [boot code marker](https://reverseengineering.wiki/index.php/Format:Sega_CD_disc_image) at user-data offset `$20B` after stripping any raw sector header. The six US sets all use `$7A`, including Snatcher, whose cartridge-style text at `$1F0` says J. The [regional disc checks](COMPATIBILITY.md#regional-gameplay) found `$64` on the European Samurai Shodown disc and `$A1` on the Japanese Cyborg 009 disc. [Insertion](../src/cd/bootMemory.ts) rejects a known mismatch before changing the drive. Unrecognized markers pass through to the BIOS.

The drive model comes from the validated firmware. On a US v2.00W boot with an open lid, the sub CPU issued CDD commands `1, 2, 1, 12`. At frame 85 the last command closed the virtual tray and erased the open indication. The [drive](../src/cd/cdd.ts) now treats commands 12 and 13 as motor controls on Model 1 only. Model 2 reports the current state and waits for the user to operate the lid. In the reset check the lid stayed open through frame 300, then the player responded to a manual close at 310 and Start at 400.

### Live firmware checks

Run `npm run sub -- "bios/example.bin"`. The driver pulses Start at frame 240. At frames 330 and 390 it pulses A on Model 1 or opens and closes the lid directly on Model 2. Here are the raw RGBA SHA-256 prefixes from the two US Model 1 images listed below. Full hashes print in the terminal. These are emulator regression measurements.

| Frame | Player state | US v1.00 | US v1.10 |
| ---: | --- | --- | --- |
| 180 | Animated no-disc screen with version text | `bc15d3d6f8cb69e3` | `0866b600c93b5444` |
| 300 | CD player, Eject selected | `aac220bc2b89b3ed` | `aac220bc2b89b3ed` |
| 360 | Open tray, Close selected | `a47a8019e5ab07de` | `a47a8019e5ab07de` |
| 420 | Empty tray closed | `dc497be83209a466` | `dc497be83209a466` |

In offline Chrome, Enter opened the player, Z operated the drawer and Right moved the cursor. Reset from the no-disc screen also led to a firmware open command. The physical Open/Close button updates the same tray flag. These tests provide no data tracks. A separate check exercises the drive with a disc below.

### Isolated upload trace

`npm run bios` keeps the sub CPU halted to reproduce the Milestone 2 checkpoint. It records the six initial transfers, eight leading instructions, up to 32 gate writes and per-bank PRG writes. It records the first of 32 consecutive identical gate reads from one PC with no intervening gate writes. A CPU stop, a fault or two million instructions ends the check with a diagnostic. A failed transfer preserves PC, master, address, width and tick.

### Observed US Model 1 runs

The following measurements use the isolated upload diagnostic. Each reset stack pointer was `$FFFFFD00`. Both programs cleared banks 1, 2, 3 and 0, then wrote another 69,608 bytes to bank 0. Each set WP to `$2A` and released reset and the bus. The first sustained poll read `$00` from `$A1200F` on the main 68000, one byte at a time.

| Revision | SHA-256 | Reset PC | Poll PC | First poll tick |
| --- | --- | --- | --- | ---: |
| 1.00 | `779b09a46c25ae2b1493e0ec7e1aaf4b5963aa2e13b3aa1378b2ce5ccccca2e9` | `$000426` | `$0012EA` | 113,750,770 |
| 1.10 | `807384678ef259494d943eddb6954dfc7069693d0dde0c424e2028488d88e81a` | `$00042E` | `$00132C` | 113,750,924 |

These timestamps describe the emulator. The generated program and regression suite exercise the same path without distributing firmware. Run `npm run bios` or pass a local file with `npm run bios -- "bios/example.bin"`.

## CD boot address map

[CdBootMemory](../src/cd/bootMemory.ts) maps the main windows. [SubBus](../src/cd/subBus.ts) decodes the low 20 address bits, so its map repeats every MiB. A sub read at `$A12000` sees program RAM at `$12000`. The main control registers are on a separate bus. Compare Sega’s [mapping diagrams](https://segaretro.org/images/5/51/Mega-CD_Hardware_Manual.pdf#page=19), [control register description](https://segaretro.org/images/5/51/Mega-CD_Hardware_Manual.pdf#page=63), [memory mode bits](https://segaretro.org/images/5/51/Mega-CD_Hardware_Manual.pdf#page=64) and [software map](https://segaretro.org/images/archive/6/6f/20190509144929%21Mega-CD_Software_Development_Manual.pdf#page=10) with [GX’s mapping](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cd_hw/scd.c#L1640-L1778).

| CPU | Address | Meaning |
| --- | --- | --- |
| Main | `$000000–$01FFFF` | Boot ROM and reset vectors. Handle the horizontal interrupt vector override separately. |
| Main | `$020000–$03FFFF` | Selected 128 KiB program bank when the main CPU has access. |
| Main | `$200000–$23FFFF` | Shared Word RAM in 2M mode. In 1M mode the lower half exposes one bank and the upper half its cell view. |
| Main | `$A12000–$A1202F` | Gate array, reset, bus request, banking, host data, flags and command/status registers. |
| Sub | `$000000–$07FFFF` | Program RAM with a protected low region. |
| Sub | `$080000–$0BFFFF` | 2M Word RAM or the 1M dot view. |
| Sub | `$0C0000–$0DFFFF` | Linear sub bank in 1M mode. |
| Sub | `$FE0000–$FE3FFF` | Internal backup RAM, lower byte lane only. |
| Sub | `$FF0000–$FF3FFF` | PCM control and banked wave access. |
| Sub | `$FF8000–$FF81FF` | Gate array, communication, timer, interrupt, CD, graphics and subcode registers. |

**Power-on and bus ownership.** The [initial register values](https://segaretro.org/images/5/51/Mega-CD_Hardware_Manual.pdf#page=28) are `$0002` at `$A12000` and `$0001` at `$A12002`. Reset holds the sub CPU and grants the host access. With reset released, bit 1 requests the sub bus and reports the grant. A request during an active sub instruction takes effect at its completion boundary. A blocked PRG write is discarded and blocked reads return all ones. See [GX’s main-side control](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/mem68k.c#L710-L824).

**Mapping and protection.** ROM and banked program RAM repeat every 256 KiB through `$1FFFFF`. The low byte at `$A12003` selects the bank in bits 7–6. WP at `$A12002` protects sub addresses below `WP × 512`, independent of the selected main bank. For example, `$2A` protects `$000000–$0053FF`. Main uploads with a granted bus bypass this protection. See [GX’s sub-side write handlers](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cd_hw/scd.c#L156-L180). The empty cartridge slot reads as all ones at `$400000–$7FFFFF`.

**Vectors and registers.** The [main gate registers](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/mem68k.c#L1267-L1299) repeat every `$40` bytes through `$A120FF`. A word write to `$A12006` supplies the low half of the vector at `$70`. Its high half remains `$FFFF`. The two views share flags at offset `$0E`, main-to-sub command words at `$10–$1F` and sub-to-main status words at `$20–$2F`. Each side writes only its own flags and outgoing words. A word read at offset `$08` advances a prefetched CDC word only on the selected CPU. Debug peeks leave it latched.

**Word RAM.** [One 256 KiB store](../src/cd/wordRam.ts) holds both modes. In 2M mode DMNA hands it to the sub CPU and RET returns it. An ungranted main read floats high. A blocked sub instruction waits while the main CPU runs. On release the interpreter restores the instruction boundary and reuses completed transfers so a pending postincrement or store takes effect once.

In 1M mode the physical words alternate banks. RET selects the main bank and the sub side takes the other. The main cell view converts columns to linear lines at five offsets. The sub dot view expands packed nibbles and applies the selected write priority. A [Word RAM DMA transfer](https://gendev.spritesmind.net/forum/viewtopic.php?t=3020&start=45) reaches VRAM one word late. See [Sega’s software views](https://segaretro.org/images/archive/6/6f/20190509144929%21Mega-CD_Software_Development_Manual.pdf#page=9) and [GX’s bank transitions](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cd_hw/scd.c#L844-L1034).

## Timing and transfer tests

The [main bus](../src/bus.ts) advances [the expansion clock](../src/cd/subBus.ts) at transfer and instruction boundaries. For `n` elapsed Genesis master ticks the scheduler divides `remainder + n × 12,500,000` by the selected master frequency and retains the remainder. The NTSC and PAL tests each produce 12,500,000 sub clocks in a second, even while the CPU is halted. The firmware profile drives the main clock, scanline count and version register together.

[Gate](../src/cd/gate.ts) advances to the next grant, graphics line, timer or drive event. The programmable timer reloads every `(value + 1) × 384` sub clocks, with zero disabling it. The stopwatch uses the same 384-clock divider. Interrupts cover graphics completion (1), the main CPU request (2), timer (3) 75 Hz drive communication (4) and the CDC (5). The highest enabled pending level wins and acknowledgement clears that source. See the [Sega register guide](https://segaretro.org/images/5/51/Mega-CD_Hardware_Manual.pdf#page=37) and [GX scheduling](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cd_hw/scd.c#L1900-L1983).

Pass `cdTrace` to `bootBios` to record events in sub clocks. The two-CPU fixture uploads the program, forces a stalled Word RAM read, returns `$5555` and passes `$1001–$1004` across four swaps. `npm run sub` compares the events, clocks and results across three schedules. The sub interpreter executes whole instructions. Individual sub bus phases, refresh contention and simultaneous accesses still need hardware measurements.

## Disc and sound path

- **Layout.** [The Mode 1 reader](../src/cd/disc.ts) builds a table of contents from a single ISO or a BINARY sheet and its files. INDEX 00 and INDEX 01 are file-relative. Stored gaps and explicit PREGAP durations count toward disc time. LBA 0 is the first data INDEX 01. The reader checks the system ID and bounds of the two program descriptors. Compare [Sega’s disc format](https://segaretro.org/images/archive/a/a5/20190509114738%21Mega-CD_Disc_Format_Specifications.pdf#page=20) and [GX’s image reader](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cd_hw/cdd.c#L500-L662). A Mode 1 data sector carries 2,048 user bytes. In a raw 2,352-byte Mode 1 sector those bytes begin at offset 16. Reject unsupported layouts explicitly.
- **Media reader.** The browser keeps the Mode 1 data track in memory. [AudioTracks](../src/cd/tracks.ts) maps each BINARY audio extent to its file offset. A stored INDEX 00 can contain audible samples. A synthetic PREGAP contains silence. CHD, Mode 2 and compressed CUE tracks remain unsupported for boot.
- **Drive and controller.** [Cdd](../src/cd/cdd.ts) processes checksummed replies, TOC queries, tray commands, seeks and play position. A seek delay of 12 drive frames plus one per 2,250 sectors of distance is approximate. During the lead-in the decoder still sees the correct header time before sector zero. [Cdc](../src/cd/cdc.ts) writes headers and data into a 16 KiB ring and issues level 5 interrupts. DMA transfers up to four words per 128 sub clocks. A blocked destination waits for RAM ownership. Eject clears the buffered data, outstanding DMA and pending controller interrupt. Compare [GX’s tray commands](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cd_hw/cdd.c#L2310-L2347). In the reference implementation [CDD](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cd_hw/cdd.c) owns tray state, command packets, seeks, disc position, track changes and reporting. [CDC](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cd_hw/cdc.c#L290-L409) receives sector data, manages the ring buffer and supplies the host port or DMA destinations. Test transfer length, wrap, destination address units, stalled ownership and completion interrupts independently. Command acceptance can precede completion, as described in [Sega’s BIOS manual](https://segaretro.org/images/archive/4/44/20190509114241%21MCDBios.pdf#page=7).
- **Graphics.** The [stamp renderer](../src/cd/stamp.ts) draws the firmware logo and game backgrounds into 2M Word RAM. The main processor transfers these tiles to the Genesis VDP for display.

### Stamp rendering

Writing `$FF8066` captures the vector address, stamp size, map geometry and base, output pointer and column stride. Byte writes to `$FF805A–$FF8067` drive both lanes, including the trigger. See the [register handling](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cd_hw/scd.c#L1143-L1152) and [graphics setup](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cd_hw/gfx.c#L604-L672) in the pinned Genesis Plus GX reference.

Each line reads two 13.3 starting coordinates and two signed 5.11 steps. The [24-bit accumulators](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cd_hw/gfx.c#L477-L515) wrap before clipping. Repeating maps wrap to the map side. A blank stamp or clipped sample supplies color zero to the Word RAM priority logic. Output advances through column-major 8×8 cells, with two pixels per byte. Split banks or main ownership defer drawing. A device reset cancels the operation.

The estimated line time in sub-CPU clocks is `3 × (4 + 2w + ceil((w + (offset & 3)) / 4))` for width `w`. This includes four vector reads, map and pattern reads and packed writes. Refresh and competing memory requests are outside the estimate. The [gate trace](../src/cd/gate.ts) emits `stamp-start` at the trigger and `stamp-end` after clearing busy and before raising enabled IRQ 1. The [game checks](COMPATIBILITY.md#graphics) compare Word RAM before VDP display.

### Expansion audio

The [RF5C164](../src/cd/pcm.ts) produces a stereo frame every 384 sub clocks, approximately 32,552 Hz. Each of eight voices advances a 16.11 fixed-point address in 64 KiB of wave RAM. A `$FF` marker reloads the loop address. Another marker there gives silence. The mixer applies the 8-bit envelope and separate 4-bit pan levels to sign-magnitude samples, sums all voices and saturates each channel at 16 bits. Address reads, control writes and wave writes including DMA synchronize the chip first. Compare [GX’s playback loop](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cd_hw/pcm.c#L125-L194) and [position registers](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cd_hw/pcm.c#L358-L394).

The [CD audio DAC](../src/cd/cdda.ts) reads 588 little-endian stereo frames per 2,352-byte sector at 44,100 Hz. The drive begins at the requested sector after its seek delay. Contiguous tracks share a sample cursor. Pause retains the exact sample within the sector. A new seek, scan, disc removal or lead-out clears the cursor. The game and BIOS control play ranges through drive commands. A word write to `$FF8034` sets a gain target capped at 1,024. The gain moves one unit per frame, with four-unit output steps above the lowest levels. A fade to zero keeps advancing playback. Compare the [GX register handler](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cd_hw/scd.c#L1492-L1530) and [gain calculation](https://github.com/ekeeke/Genesis-Plus-GX/blob/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0/core/cd_hw/cdd.c#L1668-L1717).

Both sources write to [stereo ring buffers](../src/cd/audio.ts) at their native rates. Each holds 65,536 frames, enough for the [mixer’s](../src/mixer.ts) one-second backlog. After both processors finish a slice, the mixer interpolates from the absolute host frame index. It adds PCM at 0.75 gain and disc audio at 0.5 to FM, DAC and PSG, then limits the result to ±1. These are provisional mix levels pending hardware measurements. The [browser](../src/browser.ts) applies volume and mute to the combined signal. Pausing the emulator flushes queued Web Audio buffers.

For raw BIN sets the browser requests eight-second windows with one second of lookahead. If the next slice needs an unfinished read, the browser waits before advancing the machine. A seek can discard a pending read. Headless callers get resident samples by default. With `stream: true`, check `memory.audioReady()` before each slice of at most 65 ms and yield while waiting for the file.

For an ISO with separate tracks, the loader requires consecutive filename numbers starting at 02. It assumes a 150-sector pause before each track and pads the last partial sector with silence. Stereo 16-bit 44.1 kHz WAV works in the core. The [browser decoder](../src/drive.ts) converts other supported files once at mount time. All decoded companions stay in memory. Missing gap information and codec padding make the inferred layout approximate. Standby file preview uses a separate player.

### Audio checks

The generated tests compare 440 Hz left and 880 Hz right against expected samples. They also cover clipping, loop points, fader steps, gaps, lead-out, eject, a second seek during playback, and pausing one sample before, on and after a track boundary. A two-second mix of PCM, CD audio and PSG was identical across irregular and one-second drains at each of 44.1 and 48 kHz.

| Local US disc | Checkpoint |
| --- | --- |
| Sonic CD | With BIOS v1.00, press Start for ten frames at 330, 1240 and 1370. The drive requests title music on track 26 and stage music on track 3. Streaming and resident audio matched through frame 2820, including Start at 1790 and 2120 and Right for 200 frames at 2410. |
| Snatcher | With v1.10, press Start at 330, 2340 and 2490. Press A at 2620 and C at 2830. The opening switches from track 2 to 3 and reaches the title on track 5. After the overlapping PCM cue, 132 consecutive seconds on track 3 matched the 44.1 kHz source at half gain. |
| Silpheed | With v1.10, the opening and Stage 1 use PCM. Gameplay also produced Genesis effects at 48 kHz. |
| After Burner III, Final Fight CD and Mortal Kombat | With v1.10, each produced CD audio within a 2,500-frame run. The checks reached the title screens or character selection. |

The offline Chrome check captured stereo buffers from Sonic CD and verified the track change, mute, pause, resume, reset and eject. The preview player stayed idle. A generated ISO set also mounted with numbered WAV, MP3, FLAC and Ogg companions in Chrome. These checks cover the listed scenes and browser, with no claim of complete game compatibility.

#### Sonic CD running roll

In Palmtree Panic on the US disc, pressing Down while running produced a visible roll with no separate sound effect. The same result occurred in [Genesis Plus GX at `2499cd3`](https://github.com/ekeeke/Genesis-Plus-GX/tree/2499cd3e3d1d8b7d0130d8b2825adb4cc608b2c0) with the same disc and firmware. This is a reference comparison. Original hardware remains untested.

To reproduce, use the v1.00 Start sequence in the table above. Hold Right on frames 2020–2071 and Down on frames 2063–2147. Press A on frame 2170 to jump. Repeat with Down omitted. In each emulator the two runs produced identical stereo samples throughout the roll, then an audible jump. Neither issued a roll command to Z80 RAM at `$1C09`. Both wrote `$92` for the jump on frame 2171. A longer run-up with v1.10 also produced a silent roll. Charging and releasing a spin dash produced separate effects in ts-SCD.

### Disc boot check

With the local US v1.10 firmware and the 35-track US Sonic CD set present at startup, a ten-frame Start press beginning on frame 330 launched the disc. The first main-CPU disc code ran at `$FF0000` on frame 411. The sub CPU entered `$00C000` on frame 559 and the drive reached LBA 10,133 on frame 818. These are emulator checkpoints. Use the `trace` and `subTrace` callbacks on `bootBios` for instruction addresses and `cdTrace` for sector and DMA events. A separate v1.00 run reached the first level.

With Silpheed (USA) and US v1.10, hold Start for ten frames from frame 314 and let the opening play. Before the PCM position fix, the sub CPU saw no playback progress and kept filling the stream buffer. On frame 2534 a copy at `$028680` reached `$0F8800`, a mirror of the drive registers. The same sequence now continues past the stall. A separate run reached Stage 1 and responded to input.

Generated tests exercise both host ports across buffer wrap, PRG and Word RAM ownership and PCM DMA interrupted by eject. In the browser, a valid selection starts a new machine with the same firmware and a copy of internal backup RAM. This gives the BIOS a full media scan from either the empty screen or the player. It does not implement a live swap during a running game.

When the console started with a disc, **Reset** clears the display and restarts both CPUs and the video hardware. It copies backup RAM and preserves the current tray position and media. This also clears leftover game tiles if the disc was ejected during play. A session started without a disc uses the main CPU reset so the BIOS can open the drawer. A visible CD session releases held buttons on focus loss and keeps running. Hidden tabs suspend and resume only an automatically paused CD session.

## Persistence and reproducibility

### Internal memory

The [8 KiB bank](../src/cd/subBus.ts) starts with the empty 125-block directory produced by the US BIOS Format command. [Battery](../src/storage.ts) loads the bank before firmware runs. It uses `scd_battery/cd/<model>/<region>` across all discs and BIOS revisions of that console. A `ts-SCD/backup/1` record contains the bank key and bytes with a SHA-256 checksum. The app flushes changes every second, on pause, at session changes and on page hide. If storage fails it keeps a tab-local copy. An unreadable stored record is left untouched. PCM wave RAM is volatile. The optional external RAM cartridge is outside this implementation.

### State identity and capture

[SegaCD](../src/cd/boot.ts) uses the [binary state reader](../src/state.ts) with the tag `ts-SCD/cd/1`. The IndexedDB slot prefix includes the console model, territory, BIOS SHA-256 and [disc identifier](../src/cd/disc.ts) or `empty`. The identifier hashes the sector size, track boundaries and stored pregaps followed by SHA-256 digests of 1 MiB data blocks. The snapshot also checks the video standard and mixer sample rate.

The first save or restore per mount hashes the soundtrack separately. This lets the browser list slots without first reading hundreds of megabytes. [AudioTracks](../src/cd/tracks.ts) walks the original stereo PCM in blocks of up to 600 sectors per track, independently of the playback cache. The same bytes yield the same digest for streamed or resident tracks. ISO companions use decoded samples, so codec or decoder differences can prevent a match. Failures allow a retry. Games with identical data and layout but different soundtracks list the same slots and reject incompatible loads.

`await cd.saveState()` captures machine data before waiting for any soundtrack read. The snapshot includes both 68000s, the Z80 and Genesis devices, program and Word RAM, backup RAM, gate registers, ownership, suspended transfers, clock fractions, timer deadlines, drive position, CDC ring and DMA, stamp progress, PCM voices, CD audio cursor, fader and pending mixer samples. It retains the tray position and whether the session began with a disc for [Reset](#disc-boot-check). Firmware, full disc images, file handles, streaming caches and scheduled Web Audio nodes stay outside the snapshot.

### Restore

`await cd.loadState(bytes)` validates the checksum, identity, field bounds and complete record on a new machine. It reuses the mounted media and checks that the session and disc are still current before swapping machines. The core restores exact backup bytes for deterministic replay. [The browser](../src/progress.ts) passes `{ preserveBattery: true }` to keep the current internal bank. It clears stale input and queued host audio, redraws the saved frame and keeps a paused session paused. A restored audio cursor fetches the correct sector even when the next sample lies partway through it.

See the [save checks](COMPATIBILITY.md#save-and-restore) for the firmware format test, interrupted operations, replay checkpoints and offline browser run.
