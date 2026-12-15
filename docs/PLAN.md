# ts-SCD implementation plan

[Run the console](../README.md) · [Hardware and technical design](TECHNICAL.md) · [Genesis milestones](GENESIS-PLAN.md)

**Milestones 6.5 and 7 are complete locally.** [Gameplay checks](COMPATIBILITY.md#regional-gameplay) cover six US discs, one European disc and one Japanese disc. Both console models reached playable scenes in all three regions. All eight Model 1 and five Model 2 firmware revisions reached the empty player. The offline build supports persistent CD backup RAM and [full save states](COMPATIBILITY.md#save-and-restore).

Keep the Genesis core in this repository. The separate ts-GEN project retains its own build and release history. This project uses one local implementation of each shared chip, with a second instance of the 68000 for the expansion. No sibling checkout is required.

## 0. Establish the design and hardware baseline

- [x] Preserve the [cartridge core](GENESIS-TECHNICAL.md) and its test history. Separate browser preferences, battery storage, state slots and the standalone filename.
- [x] Map the expansion devices to [Sega’s manuals and comparison implementations](TECHNICAL.md#reference-guide). Identify the first memory windows, clocks and transfer tests.
- [x] Add the front-loading [console preview](console.png), BIOS size check, disc file selection, separate audio preview and tray controls. Keep the screen filters, controller setup, keyboard highlights, mute, cartridge saves and both themes.
- [x] Exercise the development page and the standalone build offline. Test the two local ISO sets with separate audio files, rejected selections, opening and closing the tray, and return from cartridge play.

**Verification on December 14, 2026.** All 155 tests passed. Each of 101 local Genesis cartridges completed a 360-frame startup run and produced a nonuniform frame. This check does not establish full playability. The file selection tests use generated metadata. The browser checks use a synthetic BIOS-sized file, the generated Signal Point cartridge and a local Genesis cartridge. The preview leaves BIOS execution, disc decoding, CD commands, DMA and synchronized playback for later milestones.

## 1. Separate machine assembly from the boot medium

- [x] Extract [machine assembly](../src/machine.ts) behind the existing [cartridge API](../src/genesis.ts). Make the boot source, region and expansion presence explicit. Keep cartridge parsing, mapper selection and battery identity in the cartridge path.
- [x] Give the main CPU, VDP DMA and Z80 bank window access to the same [memory decoder](../src/memory.ts) with explicit operations for each bus master. Retain side-effect-free peeks and existing timing diagnostics.
- [x] Create an [in-memory expansion](../src/cd/probe.ts) with distinctive vector and data words. Run the same generated test through Node and the browser bundle. Preserve the independent ts-SCD offline build.

**Verification on December 14, 2026.** All 168 tests passed, including reset, detection, cold disconnection and transfer timing. The [expansion diagnostic](TECHNICAL.md#expansion-diagnostic) passed in Node and offline Chrome for NTSC and PAL. The timing replay and both Signal Point frame hashes matched the baseline.

Nine comparisons against the build immediately before this change matched initial traces, master ticks, native frames, stereo samples, battery data and mid-frame states. Each old state also produced the same next four frames and audio after loading. These runs covered Signal Point and the Z80 handoff in both regions plus five local cartridges. All 101 local cartridges completed 360 frames and produced a picture. This is a startup check only.

Run `npm run timing`, `npm run video`, `npm run expansion`, `npm run bios`, `npm run sub` and `npm test` on every core change.

## 2. Map the BIOS and expansion bus

- [x] Validate the [user-supplied boot ROM](../src/cd/bios.ts), compute its SHA-256 digest, check the region and reject unsupported images before replacing the prior result. Begin with US Model 1 NTSC.
- [x] Implement the [CD boot map](../src/cd/bootMemory.ts), main gate registers, program RAM banks, write protection, H-INT vector, sub reset and bus ownership. Keep the two 68000 address spaces separate.
- [x] Trace reset, initial instructions, program RAM uploads and the first sustained register poll. Use generated vectors in automation.

**Verification on December 14, 2026.** Both US Model 1 revisions reached the [sub-CPU flag wait](TECHNICAL.md#observed-us-model-1-runs) in Node and offline Chrome. Both cleared all four program banks and uploaded 69,608 more bytes into bank 0. The 68000 read `$A1200F` from PC `$0012EA` on v1.00 and `$00132C` on v1.10. The isolated upload diagnostic keeps the sub CPU halted.

All 180 automated tests passed, including bus ownership, protected writes, the four independent banks and failed transfers. The nine cartridge comparisons, timing replay and both video hashes matched the baseline. All 101 local cartridges reached 360 frames with a picture.

## 3. Start the second 68000 and arbitrate memory

- [x] Run the second [68000 on the sub bus](../src/cd/subBus.ts). Schedule timer deadlines, interrupts, command and status words, communication flags and drive updates.
- [x] Implement 2M ownership, 1M exchange, cell and dot views. Trace requests, grants, releases and stalled transfers. Initialize the empty drive.
- [x] Reach the [no-disc screen and CD player](TECHNICAL.md#live-firmware-checks) in US Model 1 v1.00 and v1.10. Verify Start, D-pad movement, Eject, Close and the Reset path. Implement the stamp operations needed for the animated logo.

**Verification on December 14, 2026.** The two-processor test returns `$5555` through shared memory and exchanges four words across bank swaps. Its trace matches at 50,000, 397 and one master tick per slice. The Word RAM tests cover interleaving, all five cell regions, pixel priority, DMA delay and a transformed line with completion IRQ.

All 195 tests passed. Both local US BIOS revisions reached the empty CD player in Node and offline Chrome. Their frame hashes matched each other in the player, with the drawer open and after closing it. The nine cartridge comparisons matched the baseline and all 101 local cartridges completed 360 startup frames with a picture.

## 4. Read a disc through the drive and controller

- [x] Read Mode 1 ISO and BIN/CUE data, including shared files, track indices and gaps. Validate the system header and program bounds. Report missing files, ambiguous names and unsupported modes. CHD remains preview only.
- [x] Implement the CDD command and status path, seek delay, table of contents, 75 Hz updates and tray events. Feed the CDC ring buffer, CPU ports and DMA to program, Word and PCM RAM.
- [x] Trace the first main and sub program instructions and a subsequent sector read. Test disc removal during a transfer.

**Verification on December 14, 2026.** All 208 tests passed. The disc tests compare raw and cooked sectors across ring wrap, stalled RAM transfers and eject during DMA. The [Sonic CD boot trace](TECHNICAL.md#disc-boot-check) reached both processors and subsequent reads. The standalone browser build accepted an extracted disc set while the BIOS was running. Replacing a set currently restarts the firmware with the new disc. Live in-game disc swaps and measured seek timing remain open.

## 5. Mix PCM and CD audio

- [x] Advance [eight PCM playback counters](../src/cd/pcm.ts) with banked wave RAM and loop markers. Verify streaming and refill behavior and the [Silpheed opening](TECHNICAL.md#disc-boot-check).
- [x] Synthesize the eight PCM voices with envelope and stereo pan. Add sample-accurate CD audio positioning, play ranges, seek, pause and fader behavior.
- [x] Mix expansion audio with the Genesis FM, DAC and PSG before volume and mute. Support a documented fallback for separate numbered audio files with missing timing information.

**Verification on December 14, 2026.** All 218 tests passed. Generated stereo tones, loop markers, fades, seek and pause positions matched expected samples. Different scheduler slices gave identical audio at each host rate, 44.1 and 48 kHz. Cartridge traces and restore results matched all nine baseline cases. Both US BIOS revisions retained their empty-player traces.

The [audio checks](TECHNICAL.md#audio-checks) cover the title-to-stage music change in Sonic CD, the Snatcher opening and PCM playback in Silpheed. The offline browser test exercised the game mixer, mute, pause, reset and eject. Separate numbered audio files have approximate timing. Exact drive latency and analog output levels still need hardware measurements.

## 6. Render transformed graphics and check games

- [x] Extend the BIOS stamp tests to game workloads. Verify rotation, scaling, transparency, write bounds and completion timing in Word RAM before VDP display.
- [x] Expand region and BIOS coverage with matching hardware profiles. Keep a table of boot, title, playable input, transitions, audio and save outcomes per disc revision.
- [x] Use Sonic CD for stage transitions, music and special-stage rendering. Use Snatcher for dialogue timing, scene changes and input. Confirm timing discrepancies from lossy sets against a known track layout before changing the emulator.

**Verification on December 14, 2026.** All 231 tests passed. An independent pixel calculation matched Sonic CD and After Burner III in [Word RAM](COMPATIBILITY.md#graphics). Sonic CD reached the Special Stage and returned to regular play through the title screen. Snatcher reached Mika’s conversation menu. Both [replays](COMPATIBILITY.md#repeat-the-two-main-checks) matched video checkpoints and complete stereo digests. This first round covered US games and European and Japanese firmware and tray interaction.

**Pass when** generated transforms match expected pixels and write bounds, the two target games reach repeatable interactive checkpoints, and a trace or reproduction accompanies each known mismatch.

## 6.5. Test regional games and support Model 2 firmware

- [x] Verify [Model 1 firmware](COMPATIBILITY.md#firmware) through the empty player and tray cycle for US NTSC, European PAL and Japanese NTSC. Milestone 6 covered all eight listed revisions.
- [x] Play a European disc with the PAL BIOS and a Japanese disc with the Japanese NTSC BIOS. For each, record the disc revision, video timing, title, player input, a scene change, audio and backup RAM activity. Keep untested combinations marked as such.
- [x] Add Model 2 profiles to the [BIOS loader](../src/cd/bios.ts). Start with US 2.00W and 2.11X, European 2.00 and 2.00W, and Japanese 2.00c. Validate headers, build suffixes, vectors and checksums. Show the detected model, region and revision in the console. Keep other hardware such as the CDX separate.
- [x] Test US Model 2 v2.00W startup with and without a disc, entry to the CD player, lid open and close, disc replacement and Reset. Keep the Model 1 motorized tray behavior intact. Check both disc-first and BIOS-first loading and preserve the current session after an invalid BIOS or region mismatch.
- [x] Repeat the US Sonic CD [same-disc comparison](COMPATIBILITY.md#model-2-investigation) through the normal Node loader with Model 1 v1.10 and Model 2 v2.00W and v2.11X.
- [x] Compare each region’s Model 1 and Model 2 checkpoints on the same local disc in Node and the offline app. Include an early release from the Model 1 era and record any differences in input, audio or save access.

**Verification on December 15, 2026.** All 234 tests passed. The five new profiles reached the CD player. Offline Chrome loaded US v2.00W in both the development page and standalone app, ran Sonic CD with music, accepted Silpheed as a replacement and kept the lid open after eject and Reset. The [compatibility guide](COMPATIBILITY.md#model-2-investigation) records the exact firmware revisions.

**Regional follow-up on December 15, 2026.** Samurai Shodown (Europe, PAL) and Cyborg 009 (Japan, NTSC) passed player testing. Both also reached gameplay on Model 1 and Model 2 in Node and offline Chrome. All 16 [regional video checkpoints](COMPATIBILITY.md#regional-gameplay) matched between the two environments. The US comparison covered Sonic CD and After Burner III. The latter reached Stage 01 on both models. The guide records the input sequences, audio tracks and backup RAM observations.

**Pass when** each supported firmware revision boots and handles media changes, each region has a playable same-disc check on both models, and all Model 1 regression tests pass. Record the results by model, region, firmware digest and disc revision in the [compatibility guide](COMPATIBILITY.md).

## 7. Preserve progress and package the playable build

- [x] Persist internal backup RAM independently of cartridges and individual discs. Exercise firmware format, write, restart and read. The optional external RAM cartridge remains separate.
- [x] Version full-machine states with console model, BIOS digest, disc layout and region checks. Reject a cross-model restore without changing the active session. Capture both CPUs, shared memory ownership, clock remainders, in-flight CDC work and audio position.
- [x] Verify the offline HTML with a clean browser profile and no network. Document compatible profiles, required local inputs, limitations and known-good checks.

**Verification on December 15, 2026.** All 242 tests passed. The [save checks](COMPATIBILITY.md#save-and-restore) include the Model 1 format and restart, all 13 empty players, six US game replays and a full Chrome restart with the offline HTML. Generated tests cover partial DMA and mismatched restores. The two local standalone pages were identical and contained only the app and bundled assets.

**Pass when** a mid-transfer restore reproduces later memory, video and audio, and incompatible snapshots leave the current game and newer backup data intact. Confirm that the portable artifact contains no game, firmware, saved data or local paths.

## Investigating differences

Record the build, BIOS digest, disc layout and hashes, hardware profile, pad inputs, first differing event and expected result. Replay from reset without host timing, then compare the shortest failing trace with [the relevant reference](TECHNICAL.md#reference-guide). Turn the discrepancy into a small generated test. Keep private media, firmware and raw traces out of Git.
