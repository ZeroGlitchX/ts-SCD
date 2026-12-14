# ts-SCD · Sega CD / Mega-CD

A TypeScript preservation project for the front-loading Sega CD and Genesis. This standalone repository starts from the completed [ts-GEN](https://github.com/ZeroGlitchX/ts-GEN) cartridge core. It builds and runs without a sibling checkout.

**Sega CD disc boot.** US Model 1 firmware can now read Mode 1 ISO and BIN/CUE discs. Sonic CD (USA) and Silpheed (USA) reached the first stage in local testing. The CD audio tracks, PCM synthesis and persistent CD saves are still in development. Genesis cartridges remain playable.

[Implementation plan](docs/PLAN.md) · [Hardware and technical design](docs/TECHNICAL.md) · [Genesis core](docs/GENESIS-TECHNICAL.md) · [Cartridge test history](docs/GENESIS-PLAN.md)

![ts-SCD in standby with a six-button Genesis above a front-loading CD unit](docs/console.png)

## Run locally

Use Node.js 22 and npm from this directory.

```sh
npm ci
npm run typecheck
npm exec -- esbuild app.js --bundle --target=es2022 --format=iife --legal-comments=inline --outfile=dist/app.js
```

Open [index.html](index.html) in a browser. Run the esbuild command again after editing the source. No server or network connection is required to play.

The standalone packager and diagnostics live in local `scripts/` and `tests/` directories. With the local packager installed, `npm run build` also produces `dist/ts-SCD.html` with the artwork, font, scripts and styles embedded.

## Boot the Sega CD

1. Choose **BIOS** and select your raw 128 KiB US Model 1 firmware, version **1.00** or **1.10**.
2. Choose **Load disc** or click the drawer beneath the console. Select a Mode 1 ISO, or select **the CUE and all its BIN tracks together**. Extract ZIP or 7z archives first. In browsers that support folder drops, you can drag the folder containing the sheet and tracks onto the page.
3. Wait for **Press the START BUTTON** and press **Start** (Enter). For Sonic CD, press Start again at the title screen and confirm New Game.
4. **Open/Close** ejects a disc. The eject icon beside the BIOS version exits the CD session and brings back **Load ROM**.

You can also select a disc in standby and then choose the BIOS. With a disc loaded, **Reset** clears the screen and restarts the console with that disc still inserted. Press **Start** at the BIOS prompt to play again. If you eject during play, **Reset** returns to the BIOS with the tray empty. Loading a different disc also restarts the console. Both actions keep internal backup RAM until you exit the BIOS or reload the page. New sessions have empty, formatted RAM. Save states are still cartridge only. Hover over the media status for the firmware SHA-256 digest.

Without a disc, Start opens the BIOS player. Use the D-pad or arrows to move and A (Z) to operate Eject and Close. Reset from the opening screen lets the BIOS open the drawer.

## Try the drive

Standby offers an independent file preview. Starting the BIOS attempts to boot the selected set. A CHD is preview only.

1. Choose **Load disc**, click the screen or drawer, or drop a set onto the page. Select one CUE sheet with its companion files, one ISO with any audio files, or a CHD. The panel shows the image name and media details. File selection does not verify the disc contents or decode a CHD.
2. If you have separate MP3, WAV, FLAC or Ogg files, use the previous, play/pause and next buttons to listen in filename order. Browser codec support varies. This is an audio preview independent of game timing.
3. **Open/Close** ejects the preview and stops the audio. Click again to close the empty tray. Reloading clears the selections.

Supply your own media. Keep local disc sets in `cd-roms/`, firmware in `bios/` and cartridges in `roms/`. Keep these directories in your local Git exclusions. The app uses only the files you select and never uploads them. A loose `.bin` dropped onto the page follows the cartridge path. For a raw CD image include its CUE sheet.

## Play a cartridge

Choose **Load ROM** or drop a local `.md`, `.bin` or `.smd` cartridge. A successful boot replaces the disc preview. **Eject cartridge** returns to the CD controls. This app has its own preferences, controller mappings, cartridge saves and state slots. It leaves existing ts-GEN browser data alone.

The cartridge panel shows **PAL** or **NTSC** after loading. European games such as Thunder Force IV and The Hyperstone Heist use PAL automatically. Games that also support the US region default to NTSC. Detection uses the cartridge header, so renaming a file has no effect.

To try the display without a game, run `npm run video` and load `dist/signal-point.bin`. This original test cartridge switches from 256 to 320 pixels wide and displays the following image.

![Signal Point, a lighthouse at sunset rendered by the Genesis core in 320 × 224 mode](docs/signal-point.png)

## Save and load

Use **State** in the companion panel. Pick a slot and choose **Save** or **Load** during play or while paused. A check mark identifies occupied slots. Saving to an occupied slot replaces that state.

| Shortcut | Action |
| --- | --- |
| Shift + 1–9 | Save to that numbered slot |
| 1–9 | Load that numbered slot |
| F5 / F8 | Quick save / quick load |

The quick state lasts until you eject the cartridge, switch games or reload the page. Numbered slots are saved in IndexedDB. In-game saves for supported SRAM and EEPROM cartridges such as Sonic 3 and NBA Jam use separate browser storage. Loading an older state keeps the current cartridge memory.

Keep the same browser profile and page location. Storage belongs to the browser and stays outside the HTML file. Moving the file or clearing site data can make saves unavailable. A storage warning means the current save may only last in this tab. Renaming a ROM is fine. Identical raw and interleaved cartridges share saves. Snapshots require the same game, save format, region and audio sample rate.

## Run the diagnostics

The following commands require the local development tools and tests. A fresh clone supports `npm run typecheck` and the browser build above.

```sh
npm run typecheck
npm test
npm run trace
npm run handoff
npm run timing
npm run video
npm run expansion
npm run bios
npm run sub
```

These diagnostics generate their own programs. No game files or BIOS are required.

**`npm run sub`** runs two generated 68000 programs. They exchange a checksum and swap Word RAM banks four times. Three different time slices must give the same result. With your own firmware, `npm run sub -- "bios/example.bin"` also boots the player, operates the tray and prints [frame hashes](docs/TECHNICAL.md#live-firmware-checks).

**`npm run bios`** holds the sub CPU for the earlier upload diagnostic. It generates a small boot program. It writes distinct words to all four program RAM banks and waits for the sub CPU. To trace your local BIOS instead, use `npm run bios -- "bios/example.bin"`. The command prints reset transfers, initial instructions, gate writes, bank totals and the first sustained register poll.

**`npm run expansion`** checks the [test device](src/cd/probe.ts) in Node and builds `dist/expansion.html`. Open that file offline to repeat the check in the browser. The drive panel should show **Expansion test passed** and `NTSC $80 · PAL $C0`. The browser console lists the reset reads and data returned to the 68000, Z80 and video DMA. The regular `dist/ts-SCD.html` build omits the test device.

**`npm run video`** boots Signal Point in both widths. Open `dist/frames/signal-point-256.png` and `dist/frames/signal-point-320.png` to see frame 2 before any display filters. The command prints a SHA-256 hash of each raw RGBA buffer. The video tests also switch widths in both directions during vertical blanking and check individual pixels, including a bird that crosses the window boundary.

**`npm run handoff`** prints the Z80 bus timeline. Look for `$5A $A5 $01` at the end. The first byte comes from the Z80 routine, the second from cartridge address `$8123` through the bank window, and the last tells the 68000 the routine finished. The handoff tests repeat this exchange with different time slices and replay it from a partially loaded bank register.

**`npm run timing`** compares the same exchange with and without a scheduled 700-tick DMA hold. The Z80 can pause between transfers of a single instruction. Both CPUs wait when they need the shared bus. The diagnostic also reruns both schedules one master tick at a time and checks every transaction. [Timing assumptions and limits](docs/GENESIS-TECHNICAL.md#bus-timing-and-arbitration) explain which delays are modeled.

**`npm run trace`** runs the first 16 KiB cartridge in both raw and interleaved form. Each should have the same SHA-256 digest and leave `$1234` at `$FF0000` and its mirror `$E00000`. The next instruction address should be `$000208` after **30 CPU clocks** (210 master ticks), excluding reset and waits. [See the instruction bytes and timing](docs/GENESIS-TECHNICAL.md#first-cpu-test).

In the inherited ts-GEN results, the [optional processor suites](docs/GENESIS-TECHNICAL.md#processor-vector-results) passed all 317,500 MC68000 cases and 1,604,000 Z80 cases at the pinned revisions. To check a restore with your own game, run `npm run compare-state -- "roms/example.md" 900`. The [comparison report](docs/GENESIS-TECHNICAL.md#persistence-and-repeatability) checks 120 frames after a mid-frame save.

## Controls

Start is a controller input. **Pause** suspends the machine and clears queued audio. Click **Resume** or tap the paused display to continue. Leaving the window releases held controls. A visible CD session keeps running while you choose a file or drag a disc onto the page. A hidden CD tab suspends until you return. Manual pause stays in effect. Cartridges still pause on focus loss. A rejected file leaves the current cartridge available.

| Control | Keyboard |
| --- | --- |
| D-pad | Arrow keys |
| A / B / C | Z / X / C |
| X / Y / Z (six-button mode) | A / S / D |
| Mode (six-button mode) | M |
| Start | Enter |
| Pause or resume | Space |

Slide across the D-pad or hold two directions and an action together. The buttons and keyboard guide light up together. Tab moves focus between controls. Enter and Space activate a focused button.

Try the **Pixel**, **Smooth** and **CRT** filters. Mute silences the output and preserves the volume setting. The browser remembers the theme, display mode, volume and mute setting when local storage is available.

### Gamepad setup

Press a button on each pad while the page has focus. Choose **Gamepad → Set up**. Setup pauses a running game while you test the controls.

1. Pick **3 buttons** or **6 buttons** (default). The second option adds X, Y, Z and Mode to the console and keyboard guide.
2. Leave **Automatic** selected to follow the last pad used, or pin one controller to Player 1. A generic USB adapter may appear as **USB Gamepad**. A pinned controller stays selected through a disconnect.
3. Choose **Test buttons** for a guided check. Press and release each control in order. Use **Back** to redo a step and **Skip** for missing buttons. Review the results, then apply the three- or six-button layout. **Cancel** leaves the saved profile alone.
4. To change one assignment, select its slot and press a control. Already assigned inputs trade places. The test reports the two shoulders separately. You can assign either to a Genesis control here.
5. Choose **Done**. The browser remembers the pad type, selection and controller mappings when storage is available. **Restore defaults** resets the current controller's assignments.

**Forgotten Worlds** starts in three-button mode because the six-button protocol triggers Game Over after the opening scene. Reset selects three buttons again. Eject or load another cartridge to return to your saved layout. You can keep the same physical controller connected.

Both layouts use A/B/C on B1/B0/B4 and Start on B9. Six-button mode adds X/Y/Z on B3/B2/B5 and Mode on B8. The USB Gamepad uses B12–B15 for Up/Down/Left/Right when available. Raw devices without D-pad buttons use axes. Shoulders B6 and B7 are available for custom assignments. Saved mappings take priority. Use **Restore defaults** to apply the preset. Raw pad layouts vary. If a pad is missing, try the local file, localhost or HTTPS and press a button again. See [browser gamepad detection](https://developer.mozilla.org/en-US/docs/Web/API/Gamepad_API/Using_the_Gamepad_API).

## Genesis hardware

The emulator supports export NTSC and PAL [timing profiles](docs/GENESIS-TECHNICAL.md#region-selection), direct cartridge startup, a three- or six-button pad and linear ROMs up to 4 MiB. The Mode 5 renderer supports 256 × 224 and 320 × 224, plus 240 visible lines on PAL. Games can enable [Shadow/Highlight](docs/GENESIS-TECHNICAL.md#native-frames) for lighting effects. The renderer also displays 448-line interlace mode 2, used in Sonic 2’s split-screen demo, within the same screen area. Audio combines six FM channels, DAC samples and PSG tones and noise. The [sound model](docs/GENESIS-TECHNICAL.md#sound) approximates chip behavior and the [video model](docs/GENESIS-TECHNICAL.md#video) renders one scanline at a time.

[Super Street Fighter II](docs/GENESIS-TECHNICAL.md#super-street-fighter-ii) uses bank switching. Load the complete 5 MiB image through the same file picker or drop it onto the console. The emulator selects the board automatically from the cartridge header.

[Virtua Racing](docs/GENESIS-TECHNICAL.md#sega-virtua-processor) runs with its cartridge processor enabled automatically. Load the original 2 MiB Genesis image. No extra firmware is required. In the default controls, hold **B** (keyboard **X**) to accelerate.

[Parallel RAM and standalone lock-on support](docs/GENESIS-TECHNICAL.md#parallel-ram-and-lock-on) cover cartridges with supported SRAM headers and Sonic & Knuckles with its top slot empty. The [Acclaim boards](docs/GENESIS-TECHNICAL.md#acclaim-cartridges) provide serial memory for both NBA Jam games. Pairing two cartridges and additional boards remain open. 32X and Master System hardware are outside this project.

## Local cartridges

Keep game files in `roms/`. For an optional local check, run `npm run inspect` or `npm run inspect -- /path/to/roms`. This reads headers, computes normalized hashes and loads the 68000 reset vectors and initial prefetch words. It stops before the first instruction. The loader detects raw and interleaved data from the bytes of `.md`, `.bin` and `.smd` files. Equivalent layouts share a cartridge identity.

Run `npm run smoke` for a longer startup check on the entire local folder. The default runs 360 frames per file with scripted Start presses and checks for a picture. Use `npm run smoke -- /path/to/roms 600` for another frame count. The command continues after errors and exits with a failure status if any file stops early. An image or a logo alone cannot confirm gameplay.

For a [deterministic gameplay check](docs/GENESIS-TECHNICAL.md#gameplay-replay), run `npm run replay -- "roms/example.bin"` with your own file. This boots twice, supplies a fixed input sequence and compares the resulting video, audio and timing. A matching replay alone cannot establish playability.

Keep cartridges, firmware, saves, states, traces and builds out of Git. The development checkout uses a local `.gitignore` file. Since `.md` also names a ROM format, put new Markdown guides under `docs/`. Keep private files out of examples and releases.

## Check a change

Run `npm run typecheck`, `node --check app.js` and `node --check drive.js`. With the local tools installed, run `npm test` as well. Open the built page at 1280 × 720, 1024 × 768 and 390 × 844 in both themes. Check a held diagonal plus B, pointer cancellation, focus loss, keyboard navigation and mute. Try a rejected file while another is selected, then eject and load the same file again. No commercial cartridges are needed for these checks.

[Press Start 2P](assets/press-start-2p.woff2) is bundled under the [SIL Open Font License](assets/press-start-2p-LICENSE.txt).
