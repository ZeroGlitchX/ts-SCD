# ts-SCD · Sega CD / Mega-CD

A TypeScript preservation project for the Sega CD, Mega-CD and Genesis. This standalone repository starts from the completed [ts-GEN](https://github.com/ZeroGlitchX/ts-GEN) cartridge core. It builds and runs without a sibling checkout.

**Model 1 and Model 2 firmware support covers the US, Europe and Japan.** The console boots Mode 1 ISO and BIN/CUE sets with stereo CD music, speech and eight PCM voices alongside the Genesis sound chips. The [eight tested discs](docs/COMPATIBILITY.md#games) include Sonic CD and Snatcher (US), Samurai Shodown (Europe) and Cyborg 009 (Japan). [CD backup RAM and nine save slots](#save-and-load) can now survive a browser restart.

[Implementation plan](docs/PLAN.md) · [Hardware and technical design](docs/TECHNICAL.md) · [Genesis core](docs/GENESIS-TECHNICAL.md) · [Cartridge test history](docs/GENESIS-PLAN.md)

![ts-SCD with a six-button console, front-loading drive and a CD floating over a neon skyline on the standby screen](docs/console.png)

## Play offline

[**Download ts-SCD.html**](https://github.com/ZeroGlitchX/ts-SCD/releases/latest/download/ts-SCD.html) and open it in a browser. The single file includes the emulator, artwork and font. No installation or server is required. Supply your own BIOS and games.

- **Sega CD / Mega-CD** — Choose **BIOS** to [remember a BIOS](#remember-a-bios) or use one for a single boot. Then choose **Load disc**. Select a Mode 1 ISO or the CUE and all its BIN tracks together. See [disc setup](#boot-the-sega-cd) for BIOS versions and audio options.
- **Genesis / Mega Drive** — Choose **Load ROM** or drop a cartridge image onto the page. Cartridge play works without a CD BIOS.

Keep the file in the same location and use the same browser profile to retain access to [your saves](#save-and-load).

## Build from source

Use Node.js 22 and npm. From the root of a fresh clone of `main`, run

```sh
npm ci
npm run typecheck
npm run build
```

Open **`dist/ts-SCD.html`** directly in a browser or copy it to another computer. The [packager](scripts/build-app.mjs) embeds the code, styles, font, artwork and license notices. The same offline page is available at `dist/app/index.html`.

For development, open [index.html](index.html). Run `npm run build:preview` to refresh just the preview after editing [src/](src/). Run `npm run build` to refresh the preview and both standalone files.

### Standby artwork

Edit the 320 × 224 [PNG master](assets/standby.png) and export [standby.webp](assets/standby.webp) at the same dimensions. You can choose your own compression in an image editor. For a lossless export, `npm run build:art` uses ImageMagick 7 with WebP support. It checks the dimensions and pixels before replacing the WebP.

Reload `index.html` to see an edited WebP. The preview reads it directly and the standalone packager embeds its bytes unchanged. Normal builds leave both assets untouched.

## Remember a BIOS

In standby, open **BIOS** and choose **Import BIOS**. Select one or more files. The first import sets the default. The list shows the detected region, model, revision, video timing and first eight digits of each SHA-256 digest. Identical copies share one entry. Select any entry under **Default BIOS** to remember it, then choose **Boot with BIOS**. Reloading the page returns to standby with that selection saved.

- **Use once…** boots another file without changing the library. With an empty library, **Choose BIOS and boot** does the same. This also works if browser storage is unavailable.
- **Replace** changes the selected entry. **Remove** asks for confirmation. Neither action deletes backup RAM or save states. Keep the original firmware to reopen states made with it.
- Only imported firmware is saved in IndexedDB for this browser profile and origin. Clearing site data or moving the standalone page can make it unavailable. Keep your own copies. You still choose the disc files each session.

## Boot the Sega CD

1. Choose **BIOS**, then **Choose BIOS and boot** for a single session or **Boot with BIOS** for a saved default. Use a raw 128 KiB Model 1 or Model 2 image for your disc’s region. The console selects the video timing automatically.
2. Choose **Load disc** or click the drawer beneath the console. Select a Mode 1 ISO, or select **the CUE and all its BIN tracks together**. Extract ZIP or 7z archives first. In browsers that support folder drops, you can drag the folder containing the sheet and tracks onto the page.
3. Wait for **Press the START BUTTON** and press **Start** (Enter). For Sonic CD, press Start again at the title screen and confirm New Game.
4. **Open/Close** ejects a disc. The eject icon beside the BIOS version exits the CD session and brings back **Load ROM**.

| Region | Model 1 BIOS | Model 2 BIOS | Video |
| --- | --- | --- | --- |
| US Sega CD | 1.00, 1.10 | 2.00W, 2.11X | NTSC |
| European Mega-CD | 1.00 | 2.00, 2.00W | PAL |
| Japanese Mega-CD | 1.00g, 1.00l, 1.00o, 1.00p, 1.11 | 2.00c | NTSC |

The loader reads the revision from the BIOS itself. A US file labeled `v2.00w` appears as **US Model 2 v2.00W**. The front-loading console artwork stays the same for both models.

A recognized region mismatch keeps the current session intact. Load the matching BIOS and choose the disc again. In standby the selected disc stays ready while you change firmware. All 13 revisions reached the CD player. See the [gameplay checks](docs/COMPATIBILITY.md#regional-gameplay) for the specific Model 1 and Model 2 revisions tested with each regional disc.

You can also select a disc in standby and then choose the BIOS. With a disc loaded, **Reset** clears the screen and restarts the console with that disc still inserted. Press **Start** at the BIOS prompt to play again. If you eject during play, **Reset** returns to the BIOS with the tray empty. Loading a different disc also restarts the console. Both actions keep internal backup RAM. Hover over the media status for the firmware SHA-256 digest.

Without a disc, Start opens the BIOS player. On Model 1, use the D-pad or arrows to move and A (Z) to operate Eject and Close. Reset from the opening screen lets the Model 1 BIOS open the drawer. On Model 2, use **Open/Close** beneath the console to operate the lid.

### Get the full soundtrack

For the most accurate timing, load **the CUE and every BIN file** together. The game selects the music and dialogue automatically. The browser reads raw audio in small chunks as the game plays. **Volume** and **Mute** control the whole mix. You can mute and unmute without losing your place.

A bare **ISO** holds only the data track. You can still hear effects or music generated from that data, but any separate CD audio will be missing. If you have a matching set of audio files, select them with the ISO. End their names with consecutive track numbers starting at `02`, for example `Track 02.wav` and `Track 03.wav`. Stereo 16-bit WAV at 44.1 kHz works directly. MP3, FLAC, Ogg and other WAV encodings depend on browser support.

These separate tracks are decoded into memory at load time. Without a CUE sheet, the drive assumes a two-second gap before each audio track. Dialogue and transitions may drift. Use a raw BIN/CUE set if timing matters or if the browser runs low on memory. See the [audio checks](docs/TECHNICAL.md#audio-checks) for the games tested.

## Try the drive

Standby offers an independent file preview. Starting the BIOS attempts to boot the selected set. A CHD is preview only.

1. Choose **Load disc**, click the screen or drawer, or drop a set onto the page. Select one CUE sheet with its companion files, one ISO with any audio files, or a CHD. The panel shows the image name and media details. File selection does not verify the disc contents or decode a CHD.
2. If you have separate MP3, WAV, FLAC or Ogg files, use the previous, play/pause and next buttons to listen in filename order. Browser codec support varies. This is an audio preview independent of game timing.
3. **Open/Close** ejects the preview and stops the audio. Click again to close the empty tray. Reloading clears the selections.

Supply your own media. Keep local disc sets in `cd-roms/`, firmware in `bios/` and cartridges in `roms/`. The repository ignores these directories. The app uses only the files you select and never uploads them. A loose `.bin` dropped onto the page follows the cartridge path. For a raw CD image include its CUE sheet.

## Play a cartridge

Choose **Load ROM** or drop a local `.md`, `.bin` or `.smd` cartridge. A successful boot replaces the disc preview. **Eject cartridge** returns to the CD controls. This app has its own preferences, controller mappings, cartridge saves and state slots. It leaves existing ts-GEN browser data alone.

The cartridge panel shows **PAL** or **NTSC** after loading. European games such as Thunder Force IV and The Hyperstone Heist use PAL automatically. Games that also support the US region default to NTSC. Detection uses the cartridge header, so renaming a file has no effect.

To try the display without a game, run `npm run video` and load `dist/signal-point.bin`. This original test cartridge switches from 256 to 320 pixels wide and displays the following image.

![Disc Skyline, a CD floating over a neon skyline on the standby screen in 320 × 224 mode](assets/standby.png)

## Save and load

For CDs and cartridges, use **State** in the companion panel. Pick a slot and choose **Save** or **Load** during play or while paused. A check mark identifies occupied slots. Saving to an occupied slot replaces that state.

| Shortcut | Action |
| --- | --- |
| Shift + 1–9 | Save to that numbered slot |
| 1–9 | Load that numbered slot |
| F5 / F8 | Quick save / quick load |

**To resume a CD after closing the app**, reopen the same page, select the same BIOS and disc set, then load a numbered slot. The first save or load after mounting a disc reads its audio tracks to verify the soundtrack. Wait for the confirmation before closing the page. The empty CD player has its own slots. Quick saves last only until you change media, exit the console or reload.

**In-game saves** use the console’s automatic 8 KiB backup RAM. Each model and region has its own bank with 125 free blocks when new. All discs and BIOS revisions on that model and region share it. Formatting internal memory in the BIOS clears saves for that entire bank. An external RAM cartridge is unsupported. Genesis SRAM and EEPROM saves stay separate. Loading an older state keeps the current in-game saves.

Numbered slots use IndexedDB. Backup RAM and cartridge saves use local storage. Keep the same browser profile and page location. Moving the HTML file or clearing browser data can make saves unavailable. If you see a storage warning, progress may last only in that tab.

Snapshots require matching hardware, save format, region and audio sample rate. Disc states also check the firmware digest, data, track layout and audio. Filenames can change if the CUE still points to the correct files. Identical raw and interleaved cartridges share saves.

## Inside ts-SCD

![The Sega CD gate array mediates two 68000 processors and shared Word RAM. The Genesis VDP displays graphics and the mixer adds PCM and CD audio.](assets/scd-architecture.svg)

During disc play the two 68000 processors exchange commands through the gate array. [Word RAM](src/cd/wordRam.ts) holds shared graphics data, and the Genesis VDP produces the final picture. The [technical design](docs/TECHNICAL.md) follows a disc from boot through playback.

## Run the diagnostics

A fresh clone supports type checking, the preview and the standalone build. The tests and diagnostics below require local development tools.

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

**`npm run sub`** runs two generated 68000 programs. They exchange a checksum and swap Word RAM banks four times. Three different time slices must give the same result. With your own firmware, `npm run sub -- "bios/example.bin"` also boots the player, operates the tray or lid and prints [frame hashes](docs/TECHNICAL.md#live-firmware-checks).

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

Keep cartridges, firmware, saves, states, traces and builds out of Git. Since `.md` also names a ROM format, put new Markdown guides under `docs/`. Keep private files out of examples and releases.

## Check a change

Run `npm run typecheck` to check the full app and verify that the emulator core compiles without browser types. With the local tools installed, run `npm test` as well. Open the built page at 1280 × 720, 1024 × 768 and 390 × 844 in both themes. Check a held diagonal plus B, pointer cancellation, focus loss, keyboard navigation and mute. Try a rejected file while another is selected, then eject and load the same file again. No commercial cartridges are needed for these checks.

[Press Start 2P](assets/press-start-2p.woff2) is bundled under the [SIL Open Font License](assets/press-start-2p-LICENSE.txt).
