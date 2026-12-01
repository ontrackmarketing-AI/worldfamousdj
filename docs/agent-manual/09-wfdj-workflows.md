---
playbook_code: reaper.mashup_drop,reaper.gear2_arrangement,reaper.sound_edit
title: End-to-End WFDJ Workflows A, B, and C (126, 140, and 150 BPM Bar Maps)
---

# 09 — WFDJ Production Workflows (`09-wfdj-workflows`)

Covers all three MVP production workflows (`WFDJ-PRD.md` §8.6):
- **Workflow A (`reaper.mashup_drop`):** Gear 1 16-bar short-form clip with owned-element reveal.
- **Workflow B (`reaper.gear2_arrangement`):** Gear 2 88-bar full original + `stems.zip` (100% `commercial_clear`).
- **Workflow C (`reaper.sound_edit`):** Gear 2 32–48 bar Official Sound edit (hook at bar 1, 62–90 s, 100% `commercial_clear`).

---

## 1. Tempo, Half-Time & Triplet Timing Reference (126 / 140 / 150 BPM)

| Tempo | Feel | 1 Bar | 2 Bars (Reveal) | 16 Bars (Workflow A) | 40 Bars (Workflow C) | 88 Bars (Workflow B) |
| --- | --- | --- | --- | --- | --- | --- |
| **126 BPM** | 4-on-the-floor (Bass House / Tech House) | `1.905 s` | `3.810 s` (✓ ≥ 3.0 s) | `30.48 s` | `76.19 s` (in 62–90 s) | `167.62 s` (`2:48`) |
| **140 BPM** | Half-time (Dubstep / Riddim: Kick beat 1, Snare beat 3) | `1.714 s` | `3.429 s` (✓ ≥ 3.0 s) | `27.43 s` | `68.57 s` (in 62–90 s) | `150.86 s` (`2:31`) |
| **150 BPM** | Fast half-time (Tearout / Heavy Riddim / Trap-Step) | `1.600 s` | `3.200 s` (✓ ≥ 3.0 s) | `25.60 s` | `64.00 s` (in 62–90 s; 48 bars = `76.80 s`) | `140.80 s` (`2:21`) |

### Dubstep / Riddim Half-Time & Triplet Grid Notation (`1/8T` and `1/16T`)

In 140 and 150 BPM half-time, REAPER still counts 4 quarter-note beats per bar, with **Kick on beat `1.0`** and **Clap_Snare on beat `3.0`** (both sidechaining `BASS_BUS` & `SYNTH_INST_BUS` ch 3/4 in `Dubstep_140.rpp`):

- **`1/8T` (eighth-note triplet = 3 hits per beat, `len_beats: 0.333`):**
  Beat positions within beat 1: `1.000`, `1.333`, `1.667` (ideal for classic dubstep triplet wobble/growl sweeps on `Mid_Bass` / `Mid_Bass_2`).
- **`1/16T` (sixteenth-note triplet = 6 hits per beat, `len_beats: 0.167`):**
  Beat positions within beat 4 fill: `4.000`, `4.167`, `4.333`, `4.500`, `4.667`, `4.833` (ideal for pre-drop snare rolls on `Fills_Builds` and metallic riddim gun-fills on `Mid_Bass_3`).

```json
[
  {"bar": 1, "beat": 1.000, "len_beats": 0.333, "pitch": 38, "vel": 115},
  {"bar": 1, "beat": 1.333, "len_beats": 0.333, "pitch": 38, "vel": 108},
  {"bar": 1, "beat": 1.667, "len_beats": 0.333, "pitch": 39, "vel": 118},
  {"bar": 1, "beat": 4.000, "len_beats": 0.167, "pitch": 38, "vel": 105},
  {"bar": 1, "beat": 4.167, "len_beats": 0.167, "pitch": 38, "vel": 110},
  {"bar": 1, "beat": 4.333, "len_beats": 0.167, "pitch": 39, "vel": 116}
]
```

---

## 2. Workflow A — Gear 1 Short-Form Clip (`reaper.mashup_drop`)

**Goal:** 16-bar bass-music clip (`30.5 s` @ 126 BPM, `27.4 s` @ 140 BPM, `25.6 s` @ 150 BPM) with a clean `≥ 3.0 s` owned-element solo reveal before the drop.

| Bars | Section | 126 BPM Time | 140 BPM Time | 150 BPM Time | Arrangement & Tool Actions |
| --- | --- | --- | --- | --- | --- |
| **1–6** | **Tension / Verse Hook** | `0.0–11.4 s` | `0.0–10.3 s` | `0.0–9.6 s` | `item place` vocal on `Lead_Vocal_Stem` (`--bar 1 --stretch-to-bpm`). Filtered pad on `Chords_Pad` or `Borrowed_Full` (150 Hz HPF ON). Minimal hats/snaps. |
| **7–8** | **Buildup + Washout** | `11.4–15.2 s` | `10.3–13.7 s` | `9.6–12.8 s` | `env write` `JS: WFDJ_Transition_Washout` on `SYNTH_INST_BUS` `0.20 → 0.85` (snap to `0.0` at bar 9). Place riser on `Riser_Sweep` and snare build (`1/8` → `1/16T`) on `Fills_Builds`. |
| **9–10** | **Owned Solo Reveal (`≥ 3.0 s`)** | `15.2–19.0 s` (`3.81 s`) | `13.7–17.1 s` (`3.43 s`) | `12.8–16.0 s` (`3.20 s`) | **MUTE every item on `Lead_Vocal_Stem` and `BORROWED_BUS`/`Borrowed_Full` across bars 9–10.** Owned element plays solo on `Lead_Hook` (optional `Vocal_Chop_Owned` rhythm). Confirms `owned_solo.ok=true` and `solo_owned_ms ≥ 3000`. |
| **11–16** | **Full Drop** | `19.0–30.5 s` | `17.1–27.4 s` | `16.0–25.6 s` | Impact on `Impact_Downlifter` bar 11. Full drums (`Kick` 4OTF @ 126 or half-time `Kick` beat 1 + `Clap_Snare` beat 3 @ 140/150). Write in-key `Sub_Bass` (`≥ D1`) + `Mid_Bass` (+ `Mid_Bass_2`/`Mid_Bass_3` in Dubstep). Owned `Lead_Hook` + chorus vocal back in on bar 11. |

### Step-by-Step Checklist
1. Bootstrap: `project open`, `set-tempo`, `set-key`, `project describe`, `project save`.
2. Build bars 1–8 tension + washout envelope.
3. Build bars 9–10 reveal (verify borrowed items muted on bars 9–10 via `item list`).
4. Build bars 11–16 drop (drums, sub, mid-bass layers, hook, chorus vocal).
5. Pre-render verification: `meter measure --bars 1:16` (target `−6 dBFS`) → `theory check` → `project save`.
6. Draft render: `render premaster --bars 1:16` (attempt 1) → inspect `wfdj-audio-qa` **Audio-Critic report**.
7. Revision: apply 1–2 surgical mix/arrangement fixes (sub jump, vocal 1–4 kHz clarity, headroom) → `render premaster --bars 1:16` (attempt 2).

---

## 3. Workflow B — Gear 2 Full Original (`reaper.gear2_arrangement`)

**Trigger:** Curator runs `/music make --gear 2 --owned <id>`.
**Commercial Rule:** 100% `commercial_clear` assets ONLY (`hard.gear2_clear_only`). Zero items on `BORROWED_BUS` or borrowed vocals on `Lead_Vocal_Stem`.
**Budget Strategy:** Write tight 4–8 bar patterns and expand them with **`item duplicate`** and **`item loop`** so the full 88-bar track stays well under 80 tool calls (cap: 120).

### Fixed 88-Bar Arrangement Map (`2:48` @ 126 BPM · `2:31` @ 140 BPM · `2:21` @ 150 BPM)

| Bars | Length | Section | Energy / Production Focus |
| --- | --- | --- | --- |
| **1–8** | 8 bars | **Intro** | DJ-friendly drums (`Kick` + `Hats_Tops`), sparse atmosphere on `Chords_Pad`, subtle tease of owned `Lead_Hook` or `Vocal_Chop_Owned`. |
| **9–24** | 16 bars | **Groove / Verse** | Introduce rolling `Sub_Bass` (low-passed) + groove percussion (`item loop` / `item duplicate`). Establish motif. |
| **25–32** | 8 bars | **Build 1** | Pull `Sub_Bass` out on bars 29–32; `WFDJ_Transition_Washout` `0.15 → 0.85`; `Riser_Sweep` + `Fills_Builds` snare acceleration (`1/8T`/`1/16T` in 140/150). |
| **33–48** | 16 bars | **Drop 1** | Full slam: `Impact_Downlifter`, full `DRUMS_BUS`, `Sub_Bass` + `Mid_Bass*` growl/wobble, owned `Lead_Hook` front and center. Add variation at bar 41 (second 8 bars). |
| **49–56** | 8 bars | **Break** | Strip drums & sub; showcase `Chords_Pad`, `Acoustic_SFZ`, and `Lead_Hook` / `Vocal_Chop_Owned` with `Big_Drop_Throw_Reverb`. |
| **57–64** | 8 bars | **Build 2** | Higher-tension build; double-time snare roll + washout to `0.90` + half-bar silent breath before bar 65 (≤ 1.0 s, safely below 2.0 s silence check). |
| **65–80** | 16 bars | **Drop 2** | Peak intensity: add `Mid_Bass_2`/`Mid_Bass_3` counter-rhythm or octave lead lift (`soft.energy_lift` `+1`/`+2 st` optional across entire arrangement at bar 65). |
| **81–88** | 8 bars | **Outro** | Clean DJ mix-out: strip leads/mid-bass, leave `Kick` + `Hats_Tops` + fading sub/pad. |

### Outputs
1. `meter measure --bars 1:88` → `theory check` → `project save`.
2. `render premaster --bars 1:88` (for Audio-Critic review + `club.wav` / `stream.wav` mastering).
3. `render stems --bars 1:88` (produces per-bus WAVs bundled as `stems.zip` for Bryson's finishing night).

---

## 4. Workflow C — Official Sound Edit (`reaper.sound_edit`)

**Trigger:** Curator runs `/music make --gear 2 --owned <id> --sound-edit`.
**Goal:** A **62–90 second** (`32–48 bars`) standalone original release crafted for DistroKid (**TikTok / Instagram / Meta only**), putting the signature owned hook **immediately at bar 1** so TikTok auto-preview and sound-page playback hook listeners in the first 3 seconds.

**Bar Count Selection by Tempo (Target 62–90 s):**
- **126 BPM:** `36` bars (`68.6 s`) or `40` bars (`76.2 s`).
- **140 BPM:** `40` bars (`68.6 s`) or `44` bars (`75.4 s`).
- **150 BPM:** `40` bars (`64.0 s`) or `48` bars (`76.8 s`).

### 40-Bar Official Sound Map (`76.2 s` @ 126 · `68.6 s` @ 140 · `64.0 s` @ 150)

| Bars | Length | Section | Focus |
| --- | --- | --- | --- |
| **1–8** | 8 bars | **Hook-First Cold Open** | **Owned `Lead_Hook` starts immediately at bar 1, beat 1.0** over tight groove drums & sub tease (no slow DJ intro!). Zero borrowed audio. |
| **9–16** | 8 bars | **Mini-Build** | Add tension with `Chords_Pad`, `Vocal_Chop_Owned`, `WFDJ_Transition_Washout` (bars 13–16), `Riser_Sweep`, and `Fills_Builds`. |
| **17–32** | 16 bars | **Main Drop** | Full club impact (`DRUMS_BUS` + `BASS_BUS` + `Lead_Hook`), 8-bar switch-up at bar 25 to maintain TikTok retention. |
| **33–40** | 8 bars | **Hook Reprise / Clean Outro** | Clean loopable hook reprise tapering cleanly into bar 40 downbeat (`RENDER_TAILFLAG=0`). |

### Outputs
1. `meter measure --bars 1:40` → `theory check` → `project save`.
2. `render premaster --bars 1:40` → Audio-Critic revision if needed → pod-worker produces `stream.wav` (`−14.0 LUFS-I`, `−1.0 dBTP`) ready for manual DistroKid upload.
