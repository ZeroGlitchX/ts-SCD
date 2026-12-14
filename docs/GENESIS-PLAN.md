# Genesis cartridge milestones

Historical results from ts-GEN at `1fde2e4`. For the active Sega CD roadmap, see the [ts-SCD plan](PLAN.md).

[README](../README.md) · [Technical design](GENESIS-TECHNICAL.md) · [Hardware references](GENESIS-TECHNICAL.md#hardware-references)

**Genesis baseline** — Milestone 5 is complete. Run `npm run build` for the [browser app](../index.html) and offline `dist/ts-SCD.html`. The app has persistent slots, quick saves and separate cartridge memory.

## First playable target

Use a North American NTSC Genesis Model 1 profile with direct boot, a linear cartridge, a selectable three- or six-button pad and 224 visible lines. Support both 256- and 320-pixel widths. Sound includes the Z80, YM2612 with DAC playback and PSG. Keep region, startup, video revision and cartridge wiring independent so later profiles can reuse the same machine.

Use the same progression as ts-SMS. Preserve the console design, prove the smallest program end to end, then add devices behind tested interfaces. This machine has two processors that can compete for a bus. Prove the handoff before debugging a full sound driver.

## Milestones

### 0. Design the console preview

- [x] Adopt the ts-GEN name, map the hardware to sources and keep local cartridges out of Git.
- [x] Mock up the responsive console in the ts-SMS family. Use a graphite case, fine circular detailing, red power lamp, top-right **16-BIT** mark and an original pixel-art standby screen. Use a 640 × 448 desktop viewport for the 320 × 224 image.
- [x] Fit the D-pad, Start and three action buttons around a recessed display. Keep the primary actions visible on a phone. Separate the game’s Start input from host Pause / Resume, Reset and Eject.
- [x] Show file selection and input feedback as a preview. Include both themes, volume with a separate Mute button, Pixel / Smooth / CRT and live `<kbd>` highlights. Keep keyboard focus visible when tabbing and avoid a screen outline on touch or gameplay keys.

**Exit check** — Verified both themes in Chrome at 1280 × 720, 1024 × 768 and 390 × 844, plus a 640 × 448 screen at 1440 × 900. Checked keyboard focus, simultaneous input, simulated multitouch and gamepad, pointer cancellation, mute, file replacement and eject. The preview identifies selected files without running them.

### 1. Boot a cartridge in Node

- [x] Add a locked build, strict TypeScript, Node tests and a core that compiles without DOM types. Keep the preview accessible throughout.
- [x] Generate a small cartridge in both raw and copier layouts. Validate [normalization](GENESIS-TECHNICAL.md#cartridge-loading), vectors and content identity. Include a raw image with a `.smd` filename and a truncated interleaved block.
- [x] Implement the 24-bit bus, work RAM mirrors, 68000 reset, word writes and short branches. Trace instruction addresses, bus widths and elapsed clocks. Stop with a diagnostic on an unimplemented opcode.

**Exit check** — A clean install without local cartridges passed `npm ci`, `npm run typecheck` and `npm test`. All 17 tests passed. `npm run trace` showed identical payload identities, reset reads and instruction results for raw and SMD. Both wrote `$1234` at `$FF0000` and returned to `$000208` after 30 CPU clocks, or 210 master ticks.

**Local inspection** — `npm run inspect` loaded the reset vectors from 97 files representing 95 distinct normalized images. Of 76 raw files, five had a `.smd` extension. The other 21 files were interleaved. There were 11 checksum mismatches and two images longer than their declared range. No local game instructions were executed.

### 2. Run both processors

- [x] Complete original MC68000 addressing modes, arithmetic, flags, prefetch, privilege checks, exceptions, interrupts, STOP and RTE. Compare each instruction group to [external CPU vectors](GENESIS-TECHNICAL.md#independent-checks).
- [x] Evaluate the ts-SMS Z80 and flag tests against the Genesis bus. Add the 8 KiB sound RAM, bank register, reset, bus request and acknowledgement. Schedule both processors on the [master clock](GENESIS-TECHNICAL.md#processor-and-time).
- [x] Implement version and controller registers. Test active-low three-button reads, both ports and a disconnected pad with generated input.

**Milestone 2 baseline at `1a7c73c`** — `npm run handoff` boots a generated 64 KiB cartridge. The 68000 uploads the Z80 routine and releases the bus at tick 8,988. The Z80 writes `$5A`, fetches `$A5` through the bank window, writes ready flag `$01` and halts. The 68000 requests the bus at 13,328, waits 10 ticks for the grant and copies all three bytes to work RAM. A single frame budget, scanline slices, irregular slices and single ticks produced identical results and event times. Replaying the sound subsystem after bank write four reproduced the remaining events and state.

**Verification** — 41 local tests passed. Both ports were checked with all 256 button combinations in both TH phases and with no pad attached. The [processor vector results](GENESIS-TECHNICAL.md#processor-vector-results) cover 317,500 MC68000 and 1,604,000 Z80 cases with zero failed and zero skipped on each CPU. This baseline granted requests at instruction boundaries. The next section records the revised timing.

### 2.5. Refine bus timing and arbitration

- [x] Sample BUSREQ during Z80 machine cycles, suspend an instruction between transfers and resume it on a Z80 clock edge.
- [x] Timestamp transfers from both processors. Charge for 68000 sound-window access, shared-bus contention and periodic refresh.
- [x] Reserve main-bus time for future VDP memory DMA. Test both processors waiting, local Z80 execution during a hold and replay of an unfinished write.

**Exit check** — All 52 local tests passed. `npm run timing` compared the [handoff](GENESIS-TECHNICAL.md#bus-timing-and-arbitration) with and without a 700-tick reservation. The banked read completed at ticks 11,925 and 12,570 respectively. The final grants occurred at 13,980 and 14,745. Both runs returned `$5A $A5 $01` and matched every transfer and bus event when replayed one tick at a time. The isolated processor suites still pass at the pinned revisions.

This checkpoint used synthetic DMA windows. Milestone 3 adds transfers initiated by the video hardware.

### 3. Render the first native frame

- [x] Implement Mode 5 display registers, control and data ports, VRAM, CRAM, VSRAM, read buffering, FIFO, auto-increment and beam counters.
- [x] Draw tiles, planes B and A, the window and linked sprites. Test transparency, priority, flipping, scrolling, overflow and both widths with generated scenes.
- [x] Add horizontal and vertical interrupts, Z80 vertical interrupt, memory DMA, VRAM fill and copy. Exercise transfers in active display and blanking.

**Exit check** — All 77 tests passed. `npm run video` rendered Signal Point at 256 × 224 and 320 × 224. Frame 2 completed at master tick 1,662,120 in both modes. Rendering tests matched the [raw hashes](GENESIS-TECHNICAL.md#video) and selected pixels, repeated the run in 137-tick slices and verified both width changes on frame 3.

Port tests checked interrupt timing and acknowledgement, full FIFO and buffered-read stalls, and the bytes moved by all three DMA modes during active and blanked display. Timing still needs hardware comparison. The renderer samples each scanline once.

### 4. Make a cartridge playable

- [x] Implement the [sound path](GENESIS-TECHNICAL.md#sound) from timestamped writes. Test PSG, FM, timer flags, panning and channel 6 DAC independently before mixing.
- [x] Connect the core to canvas, Web Audio, keyboard, touch and gamepad. Flush stale audio and release held inputs on pause, focus loss and eject. Preserve volume through mute and restore.
- [x] Validate a replacement cartridge before retiring the running machine. Keep a failed selection recoverable. Check both themes, all filters and mobile controls with live video.
- [x] Run a public diagnostic and local cartridges. Record boot, title, gameplay, controls, audio and reset separately. Investigate the first mismatch before broadening support.

**Exit check** — 91 automated tests passed. The [Retro Regen Genesis Test Suite](https://retroregen.com/test-suites/retro-regen-sega-genesis-test-suite/) v0.1.9 initially failed its every-line interrupt check with 224 requests. Counting line zero after the vertical blank reload brought the result to 225. All 16 automatic checks passed on the rerun. This result covers the automatic menu only.

| Local check | Sonic the Hedgehog | Altered Beast |
| --- | --- | --- |
| Boot and title | Sega intro and title | Title and Start prompt |
| Gameplay | Green Hill Zone, Act 1 | Opening graveyard |
| Controls in Chrome | Start, move right, jump and collect rings | Start, advance and use the C action |
| Sound | FM, PSG and DAC writes, nonzero stereo output | Z80 FM writes, DAC data and nonzero stereo output |
| Reset | Startup restarted | Startup restarted |
| [Replay](GENESIS-TECHNICAL.md#gameplay-replay) | 1,320 frames matched | 1,320 frames matched |

Both games ran from local files in Chrome. The browser checks also covered both themes, all three filters, the volume setting across mute, simultaneous touch inputs, keyboard and simulated gamepad, focus loss, rejected file replacement, drag/drop, reset and eject. No external requests were needed. A separate 17,978-frame Sonic run kept generated audio within one sample of the master clock for five emulated minutes. Host audio latency and chip accuracy still need independent measurement.

**Initial 65-frame check** — 92 of 97 local files completed a 65-frame startup check without an exception. This short run does not verify gameplay. NBA Jam Tournament Edition and Tecmo Super Bowl stopped on writes to `$200000`, Sonic & Knuckles and Sonic 3 on `$A130F1`, and Virtua Racing on `$30FE08`. Investigate those cartridge mappings separately. Save memory, special boards and persistent state are still open.

### Follow-up compatibility checks

- Double Dragon originally stopped on frame 82 after the short startup check. The [bus fixes](GENESIS-TECHNICAL.md#main-bus-and-startup) brought it to Mission 1. A Chrome run with simulated controller input showed movement and attacks. A 1,320-frame power-on replay matched frame and audio hashes. The earlier Sonic and Altered Beast replay hashes were unchanged.
- After the Double Dragon fixes, 91 of 97 local files reached 360 frames and produced a nonuniform image. Six stopped on cartridge accesses. Phantasy Star IV, Sonic & Knuckles and Sonic 3 reached `$A130F1`. Phantasy Star II reached `$200741`, Tecmo Super Bowl `$200000` and Virtua Racing `$30FE08`. NBA Jam Tournament Edition now completes this startup check.
- All 98 automated tests and the 16 public automatic diagnostic checks passed. Retro Regen's port test recognized a six-button pad and all 11 controls plus Mode. Browser checks used simulated USB, N30 and Xbox input for switching, disconnect, remapping and persistence. Physical labels were unverified in this pass.
- The [Acclaim cartridge boards](GENESIS-TECHNICAL.md#acclaim-cartridges) resolved NBA Jam Rev 1’s stop on the word write to `$200000`. Both NBA Jam editions reached team selection and a player-controlled match in 5,520-frame runs. Chrome reached the first quarter in the original game. Its 2,400-frame replay matched video, stereo samples, writes and timing. Cartridge data lasts for one session.
- A live sweep on the USB Genesis pad recorded all 14 directions and buttons, including Mode and both shoulders. Chrome checks replayed these inputs through [Test buttons](../README.md#gamepad-setup) with simulated N30 and Xbox pads connected. The other two physical layouts remain unverified.
- [Parallel RAM and empty lock-on mapping](GENESIS-TECHNICAL.md#parallel-ram-and-lock-on) brought Sonic 3 to Angel Island and standalone Sonic & Knuckles to Mushroom Hill with simulated input. Phantasy Star II, Phantasy Star IV and Tecmo Super Bowl also cleared their earlier startup failures. The 360-frame check reached a nonuniform image in 96 of 97 files. Virtua Racing still stopped at `$30FE08`. Use `npm run smoke` to repeat the startup check.
- [Interlace mode 2](GENESIS-TECHNICAL.md#native-frames) fixed scrambled graphics in Sonic 2’s two-player demo. A 4,900-frame run without input switched from 224 to 448 rows for the demo and back to 224. The renderer tests exercise both widths, scrolling, sprites and the return to progressive output.
- All 117 automated tests passed. Power-on replays matched video, stereo samples, sound register write counts and elapsed ticks for Sonic 2 (3,500 frames without input), Sonic 3 (2,400 frames) and Sonic & Knuckles (1,850 frames).
- [Short VDP commands](GENESIS-TECHNICAL.md#ports-and-transfers) restored both Bulls title screens and the opening SEGA logo in Joe Montana Football. [Three-button mode](GENESIS-TECHNICAL.md#controllers) let Forgotten Worlds reach the first stage after the cutscene. All 121 tests passed. The three Sonic replays above produced the same results after the port change, and 96 of 97 files still passed the 360-frame startup check.
- [Automatic PAL selection](GENESIS-TECHNICAL.md#region-selection) cleared the Konami logo in the European Hyperstone Heist and the region warning in Thunder Force IV. Both reached gameplay in Chrome. All 128 tests passed. The expanded 101-file library yielded 99 nonuniform images over 360 frames. Virtua Racing still stopped on a cartridge write, and the loader rejected the 5 MiB Super Street Fighter II image.
- [Super Street Fighter II bank switching](GENESIS-TECHNICAL.md#super-street-fighter-ii) brought the USA cartridge to character selection and a playable fight in Chrome. A 2,200-frame power-on replay matched video, stereo audio, sound write counts and elapsed ticks. All 132 automated tests passed. In the 360-frame startup check, 100 of 101 local files produced a nonuniform image. Virtua Racing still stopped at `$30FE08`.
- [Sega Virtua Processor support](GENESIS-TECHNICAL.md#sega-virtua-processor) cleared Virtua Racing’s stop at `$30FE08`. In Chrome, the USA game reached the Beginner course and the car accelerated to 239 km/h using simulated six-button input. Reset, eject, a switch to Super Street Fighter II and reloading Virtua Racing also passed. Two 2,400-frame runs matched video, audio, write counts and elapsed ticks. All 140 automated tests passed. All 101 local cartridges completed the 360-frame startup check and produced a nonuniform image. Longer play remains a separate check.

### 5. Protect progress and package the emulator

- [x] Decode in-session parallel cartridge RAM. Test byte lanes, ROM overlays and write protection.
- [x] Persist cartridge memory separately from versioned save slots. Test failed writes, a wrong cartridge, a corrupt snapshot and a late save during eject.
- [x] Record timestamped inputs and build a local comparison report. Restore a state mid-transfer and compare the next 120 frames of CPU state, RAM, video and audio.
- [x] Support both pad types with tested TH transitions and per-controller bindings. The browser starts in six-button mode and remembers the last selection.
- [x] Add automatic PAL timing and per-load core overrides with dedicated tests.
- [x] Map Super Street Fighter II across 68000, Z80 and video DMA accesses. Verify power-on and reset with generated cartridges.
- [x] Run the Virtua Racing DSP program against shared cartridge RAM and model delayed video DMA. Exercise both processors with generated programs.
- [x] Build the single-file HTML download. Embed code, licensed fonts and original artwork. Verify an offline launch via `file://`, cartridge selection, sound unlock, displays, input and save behavior.

**Exit check** — Type checking and all 151 automated tests passed. Every TypeScript source file includes a short module description.

- State tests matched the next 120 frames across a mid-copy restore. They also exercised a suspended Z80 instruction, partial rendering, a failed battery write and bad snapshots. The EEPROM tests restored a pending page before STOP.
- All 101 local games rendered during 360-frame startup checks. Each also reproduced three frames of video, stereo audio and final machine state after a save and load. The [120-frame comparison](GENESIS-TECHNICAL.md#restore-comparison) covered Sonic 2, Sonic 3, Thunder Force IV, both NBA Jam editions, Super Street Fighter II and Virtua Racing. This samples play at specific points.
- Chrome verified numbered slots after reload, paused and running loads, quick keys, invalid data, blocked storage and delayed save and load completions after eject. A generated SRAM cartridge retained its counter through reset, eject, reload, rename and interleaving. The controls fit at 1280 × 720, 1024 × 768, 390 × 844 and 320 × 680.
- The offline page made no additional requests. Its assets include the font, notices and standby art. The audit found no private paths or local game filenames. Chrome compared 120 frames of video and stereo samples at frame 1,860 of Virtua Racing and frame 1,540 of Super Street Fighter II. The development and offline pages matched before and after restore with the same timed inputs.

**Further hardware work** — Prioritize additional boards, TMSS and interlace timing when hardware tests or new cartridges expose a measurable gap.

## How to investigate a difference

1. Record the normalized cartridge hash, system profile, startup path, save hash, input log and exact build of each emulator. Keep local traces private.
2. Compare with [BlastEm](https://www.retrodev.com/blastem/) for timing-sensitive scenes and [Genesis Plus GX](https://github.com/ekeeke/Genesis-Plus-GX) for inspectable device behavior. Kega Fusion is useful for a second visual or listening pass.
3. Find the first difference. For a blank screen, check reset vectors, bus grants, VDP enable, palette writes and interrupt acknowledgement. For missing sound, check Z80 release, bank selection, FM port pairs and DAC timing.
4. Reduce it to a small original program. Check Sega’s manual and a measured result on the target console when available. If the evidence conflicts, record the open question and hardware revision. Keep the test after fixing the underlying device.
