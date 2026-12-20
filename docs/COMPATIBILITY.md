# Sega CD compatibility checks

[Boot a disc](../README.md#boot-the-sega-cd) · [Hardware notes](TECHNICAL.md#stamp-rendering) · [Milestones](PLAN.md)

Model 1 checks began on December 14, 2026. Model 2 checks followed on December 15. A game may still fail later. The eight tested BIN/CUE sets cover the US, Europe and Japan. The runs used uncompressed audio, the six-button pad and fresh internal backup RAM. [Regional gameplay](#regional-gameplay) compares the two console models on matching discs.

## Firmware

Each Model 1 image reached the player twice from a cold boot with the drive empty. Press Start for ten frames at frame 240, then A at 330 and 390. The tray should be open on frame 360 and closed on 420. The last column gives the first 16 hexadecimal digits of the raw RGBA SHA-256 at frame 300.

| Region | Version | BIOS SHA-256 prefix | Video | `$A10001` | Player frame |
| --- | --- | --- | --- | --- | --- |
| US | 1.00 | `779b09a46c25` | NTSC | `$80` | `aac220bc2b89b3ed` |
| US | 1.10 | `807384678ef2` | NTSC | `$80` | `aac220bc2b89b3ed` |
| Europe | 1.00 | `16735df92fcc` | PAL | `$C0` | `180b848e4267aa63` |
| Japan | 1.00g | `7b68a0a062c5` | NTSC | `$00` | `d8cb90a7460100fa` |
| Japan | 1.00l | `1ce099cabc54` | NTSC | `$00` | `d8cb90a7460100fa` |
| Japan | 1.00o | `b09db1827cfd` | NTSC | `$00` | `d8cb90a7460100fa` |
| Japan | 1.00p | `923eb9da740f` | NTSC | `$00` | `d8cb90a7460100fa` |
| Japan | 1.11 | `48399209da33` | NTSC | `$00` | `d8cb90a7460100fa` |

Offline Chrome showed the expected player labels and tray controls with EU 1.00 and JP 1.00p. Both rejected US Sonic CD in either selection order. A running session stayed active. In standby the disc selection survived the error and booted with US 1.10. Asian firmware remains outside these checks.

### Model 2 investigation

All five Model 2 builds below reached the CD player. With the drive empty, press Start at frame 240. Use **Open/Close** to open the lid at frame 330 and close it at 390. The last column uses the same frame 300 digest as the Model 1 table.

| Region | Version | BIOS SHA-256 prefix | Video | `$A10001` | Player frame |
| --- | --- | --- | --- | --- | --- |
| US | 2.00W | `b1c2036b7946` | NTSC | `$80` | `ea0e688b4ac1838a` |
| US | 2.11X | `4acda6ced295` | NTSC | `$80` | `ea0e688b4ac1838a` |
| Europe | 2.00 | `fe608a2a0767` | PAL | `$C0` | `c2724c6d82a9ee8b` |
| Europe | 2.00W | `71eb86242d8d` | PAL | `$C0` | `c2724c6d82a9ee8b` |
| Japan | 2.00c | `7133fc2dd2fe` | NTSC | `$00` | `7c66ad7526d803cb` |

The console displays the revision from the BIOS header. For example, the US file labeled v2.00w reports v2.00W and the tested Japanese file labeled v2.00 reports v2.00c. The [Sega CD FAQ](https://www.vincenzoscarpa.it/biblioteca/retrofaq/segacd.html) describes a shared game library across both models. Keep the BIOS and disc regions matched. Treat the firmware as model-specific because [Sega changed the front-loading drive to a top loader](https://www.sega.jp/history/hard/mega-cd/devices.html/). The [Model 2 manual](https://www.segakore.fr/media/segakore/downloads/systemes/sega_cd2_manual_u.pdf) describes disc startup and access to the control panel.

Offline Chrome accepted all five Model 2 revisions. With US v2.00W the standalone app loaded the disc first and the development page loaded the BIOS first. Both played Sonic CD with stereo music, accepted Silpheed as a replacement and kept the lid open after eject and Reset. European and Japanese profiles rejected the US disc without dropping the current session. Both regions also passed [gameplay checks](#regional-gameplay) with matching discs.

The normal Node loader ran the same US Sonic CD set with each of the three firmware images below. The first frame observed on each track matched the earlier direct-memory test. The run continued into Palmtree Panic with Right and A input.

| US firmware | BIOS SHA-256 prefix | Title track 26 | Stage track 3 |
| --- | --- | --- | --- |
| Model 1 v1.10 | `807384678ef2` | 960 | 1918 |
| Model 2 v2.00W | `b1c2036b7946` | 970 | 1914 |
| Model 2 v2.11X | `4acda6ced295` | 971 | 1916 |

To repeat, cold boot with the disc inserted, a six-button pad and 44.1 kHz audio. Count frames from 1 and sample the drive position before each frame. Press Start for ten frames beginning at 330 and every 300 frames thereafter until track 3. Hold Right from 220 frames after the track change and press A for 28 frames starting 290 frames after the change. Compare scene progression and audio across models, allowing for different startup timings.

### BIOS library

The standalone page passed these checks in a fresh Chrome profile on December 20, 2026.

| Action | Observed result |
| --- | --- |
| Import US 2.00W, EU 1.00 and JP 1.00g together. Select EU 1.00 and reload. | All three entries returned. The default booted in PAL. A duplicate import left the list unchanged. A batch containing a wrong-sized file saved nothing. |
| Save slot 1 under EU 1.00. Use US 1.10 once, then replace and remove the European entry. | The one-time boot preserved the default. Importing EU 1.00 again restored access to the original state. |
| Open the library in two tabs. Remove an entry in one and change the default in the other. | The stale change was rejected. |
| Select Cyborg 009 with the EU default. Retry with JP 1.00g. | The region warning preserved the selected disc. The Japanese BIOS started with the same disc mounted. |
| Test a missing image and a different valid image under the saved key. Block IndexedDB or damage the list. | The saved boot rejected both bad images. Choosing a file for one boot worked with storage blocked or the list damaged. |

## Games

Disc identifiers give the header product, revision, track count and the first 12 digits of the data BIN SHA-256. The last column records the first frame when internal backup RAM differed from its initial contents. A change can be a directory or settings write. The [save checks](#save-and-restore) distinguish a write from a confirmed restart.

| US disc | Boot and title | Input and scene change | Audio observed | Backup RAM |
| --- | --- | --- | --- | --- |
| Sonic CD · MK-4407-00 · 35 tracks · `fed168f4048a` | Model 1 v1.00 and v1.10, Model 2 v2.00W and v2.11X reached title | Steer and jump in the secret Special Stage, return to title, begin Palmtree Panic and collect rings | CD tracks 26, 32, 28 and 3, Genesis effects | Changed at 888 on 1.00. BIOS readback on 1.10, browser restart on 2.00W |
| Snatcher · T-95035-00 · 21 tracks · `9592d44b3241` | 1.10 reached title | Start Act 1, inspect the operator and open the conversation menu | CD opening, PCM and Genesis audio | Changed at 2512 |
| After Burner III · MK-4415-00 · 12 tracks · `4afb57b92568` | 1.10 and 2.00W reached title | Start, controls screen, steer and fire in Stage 01 | CD tracks 2, 8, 4 and 10, PCM and Genesis audio | Unchanged through 5600 on both |
| Final Fight CD · MK-4410-00 · 26 tracks · `2fbfa7273b9c` | 1.10 reached title | Select Guy, reach the first street encounter with Bred | CD, PCM and Genesis audio | Changed at 1281 |
| Mortal Kombat · T-81025-00 · 21 tracks · `d86529097acd` | 1.10 reached title | Move the fighter cursor, confirm Sub-Zero and reach the opponent ladder | CD, PCM and Genesis audio | Changed at 2802 |
| Silpheed · MK-4419-00 · 8 tracks · `c0a0de8cac3b` | 1.10 reached title | Start, launch sequence and flight in Stage 1 | PCM and Genesis audio through frame 5560 | Changed at 1055 |

### Regional gameplay

Player tests passed for **Samurai Shodown** (Europe, T-60175-50, 30 tracks, `14e5a40274d6`) and **Cyborg 009** (Japan, T-49054-00, 33 tracks, `ca2a180e6064`). The following independent runs on December 15 used Node and the offline HTML in Chrome. The [firmware tables](#firmware) identify each revision by SHA-256.

| Disc and timing | BIOS | Gameplay checkpoint | CD audio | First backup RAM change |
| --- | --- | --- | --- | --- |
| Samurai Shodown · PAL · 313 lines | Model 1 v1.00 | Character selection to Haohmaru vs. Galford | Tracks 2, 3 and 18 | Frame 2437 |
| Samurai Shodown · PAL · 313 lines | Model 2 v2.00W | Character selection to Haohmaru vs. Kyoshiro | Tracks 2, 3 and 27 | Unchanged through 3900 |
| Cyborg 009 · NTSC · 262 lines | Model 1 v1.00p | Start at the title menu, enter the first area and climb the stairs | Tracks 2, 33, 16 and 3 | Frame 1125 |
| Cyborg 009 · NTSC · 262 lines | Model 2 v2.00c | Same title menu and staircase | Tracks 2, 33, 16 and 3 | Frame 882 |

In a separate Samurai Shodown menu check, pressing Start for nine frames at 320 and 1480 reached Level Select with Normal highlighted by frame 1700 on both models. The gameplay sequence below led to different opponents. The match music and backup writes differed too. The cause is unconfirmed. In Cyborg 009 the stage music began at frame 3279 on Model 1 and 3038 on Model 2. Both models showed the same scene before moving right and again at frame 3900.

To repeat, boot with the disc inserted and count from frame 1. Hold Start for nine frames every 240 frames from 320 through 2240 for Samurai Shodown or 2960 for Cyborg 009. Hold B for ten frames every 210 frames from 1450 through 2710. Hold Right from 3650 through 3799 and B from 3750 through 3759. Compare the Node frame with the browser canvas on the **same model** at frames 3649, 3749, 3805 and 3900. All 16 comparisons matched pixel for pixel. Chrome produced audio in all four runs and stored a backup bank in the three runs where memory changed.

For the US comparison, Sonic CD reached Palmtree Panic with music in both environments on v1.10 and v2.00W. The [Sonic CD timing table](#model-2-investigation) also covers v2.11X in Node.

After Burner III covers a title from the first model’s era. Sega lists the [Japanese original](https://www.sega.jp/history/hard/mega-cd/software_l.html) in December 1992, before the [Mega-CD 2 launch](https://www.sega.jp/history/hard/mega-cd/devices.html) in April 1993. The test used the **US revision** listed above on v1.10 and v2.00W. Hold Start for ten frames every 300 frames from 330 through 3330, B from 4501 through 5499 and Right from 4700 through 4849. Both models reached Stage 01 with track 10. Node and Chrome matched at frames 4500, 4800 and 5600 on each model.

### Save and restore

Checks on December 15, 2026 used temporary storage. Only the two US game sets below have full replay results.

| Console and input | Check | Result |
| --- | --- | --- |
| All 13 firmware images above, empty drive | Save at frame 300 and replay the documented tray or lid cycle through frame 420 | All 120 frames, audio samples and final machine state matched on each revision |
| US Model 1 v1.10, Sonic CD | Format an uninitialized test bank in the BIOS player under Option. Boot the game, reach Palmtree Panic, persist the bank and restart without a disc | The BIOS read one item and 114 free blocks. The 8 KiB bank matched byte for byte |
| US Model 1 v1.10, Silpheed | Save after frames 600, 2000 and 5040 | All three replays matched, including flight in Stage 1 |
| US Model 2 v2.00W, Sonic CD | Save after frames 299, 1220 and 2200 | All three replays matched, including stage music and input in Palmtree Panic |
| US Model 2 v2.00W, Sonic CD in offline Chrome | Quick save before the game writes backup RAM. Save the stage in slot 2, quick load while paused, close Chrome and reopen the same HTML with the same BIOS and disc | The earlier quick state kept the newer bank. Slot 2 restored the same canvas image. Music and movement resumed. Eject selected the empty-drive slots and Reset retained the restored open lid |

For the two game replays, start with a six-button pad and 44.1 kHz audio. Count frames from 1. Hold Start for ten frames beginning at 330 and every 300 frames through 2150 for Sonic CD. Hold Right from 2135 and A from 2204 through 2231. For Silpheed, press Start for ten frames at 314, 3340, 3600, 3820 and 4150. Hold A from 4981. At each checkpoint advance 1,337 additional master ticks before saving. Compare the next 120 frames of RGBA pixels and stereo samples, then the final serialized state, against a second run from the save.

Generated tests also resume a partially written sector across CDC buffer wrap, a stalled sub-CPU instruction, a stamp transform and a seek followed by a mid-sector fade with PCM playing. Changed firmware, media, track gaps, audio or sample rate and damaged or unsupported records leave the active session intact. See [state identity and capture](TECHNICAL.md#state-identity-and-capture).

### Graphics

The generated 256×96 check compares all 256 KiB of Word RAM against a separately calculated image. It checks neighboring bytes and the final interrupt one sub clock before and on the completion deadline. Smaller cases exercise all eight orientations, both stamp sizes, fractional and negative steps, wrapping, clipping, blank patterns, pixel priority and reset while busy.

For a second comparison, a local decoder read the game’s map, orientation, source pixels and trace vectors at launch. It calculated the destination using absolute coordinates and compared packed pixels at the completion event before VDP display. The non-repeating 32×32 stamp runs after frame 3000 matched across 462 Sonic CD operations (11,354,112 pixels) and 148 After Burner III operations (4,648,960 pixels). The check covers the emulated Word RAM output. [Completion timing](TECHNICAL.md#stamp-rendering) remains an estimate.

| First observed game operation | Frame | Vector port | Image | Sub clock at start | Sub clock at end |
| --- | --- | --- | --- | --- | --- |
| Sonic CD Special Stage | 3011 | `$7200` | 256×96 | 627950582 | 628117622 |
| After Burner III | 3764 | `$7E40` | 160×112 | 784968246 | 785090550 |

### Repeat the two main checks

Start with the disc inserted and count from frame 1. The local replay tool uses 44.1 kHz stereo. It compares raw video checkpoints, the complete audio digest and the number of graphics completions after frame 3000. Use your own firmware and extracted disc folders.

```sh
npm run build
node scripts/checkpoints.mjs sonic "bios/us-1.00.bin" "cd-roms/Sonic CD"
node scripts/checkpoints.mjs snatcher "bios/us-1.10.bin" "cd-roms/Snatcher"
```

**Sonic CD.** Start on frame 330. At the title use Down, Down, Down, Left, Right, A. In Sound Test select [FM 07, PCM 07 and DA 07](https://sonicscene.net/sonic-cheats/sonic-cd-cheats/) and press Start. The run confirms the code at 2590 and presses Start again at 2910. Track 32 begins after the request at 2918. Steer right at 3300 and jump at 3360, then left at 3510 and jump at 3550. Frame 3600 shows the airborne player above the rotated ground. The two runs matched through 4240, with 410 graphics completions after frame 3000. An extended run returned to the title on track 26, selected New Game with Start at 5200 and 5370 and reached Palmtree Panic on track 3. By frame 6850 the player had collected four rings. See the separate [running roll comparison](TECHNICAL.md#sonic-cd-running-roll).

**Snatcher.** Press Start at 330, 2340 and 2490, A at 2620 and C at 2830. Track 3 is requested at 2619. Start at 3200 interrupts the introduction with a drive command at 3219. At JUNKER headquarters, Down at 5890 and C at 5960 and 6080 produce Gillian’s description at 6120. Attempting to enter prompts Mika’s response at 6840. Talk is selected at 7560 and the close-up menu is visible at 9810. All 82 sampled frames and the full audio digest matched on replay. For uninterrupted dialogue, the [opening audio check](TECHNICAL.md#audio-checks) compares 132 seconds to the source track.

For timing differences on compressed copies, compare the CUE indices, pregaps and track starts against a known uncompressed layout first. The tested Snatcher set starts tracks 2 and 3 at LBAs 56164 and 56659. The Sonic CD set starts tracks 2, 3, 26 and 32 at 59411, 59875, 206825 and 216802. No timing adjustment was made for lossy media.
