---
playbook_code: reaper.midi_harmony
title: MIDI Note Format, Theory Rules (§8.3), Phrygian/D1/Legato Sub Writing, and Chord Vocabulary
---

# 04 — MIDI & Harmony (`reaper.midi_harmony`)

## 1. Note JSON Format

Pass `--notes` to `wfdj-reaper --json midi write` as a JSON array of note objects relative to the `--bar` start:

```json
[
  {"bar": 1, "beat": 1.0, "len_beats": 0.5, "pitch": 57, "vel": 100},
  {"bar": 1, "beat": 2.0, "len_beats": 1.0, "pitch": 60, "vel": 96}
]
```

- `bar`: 1-indexed bar offset within the MIDI item (`1` = item start bar).
- `beat`: 1-indexed beat within the bar (`1.0` = downbeat; `1.5` = offbeat 8th; `1.333`/`1.667` = 1/8T triplets; `1.167`/`1.333`/`1.5` = 1/16T triplets for dubstep/riddim).
- `len_beats`: note duration in quarter-note beats (`0.25` = 16th, `0.333` = 1/8T triplet, `0.5` = 8th, `1.0` = quarter, `4.0` = full bar).
- `pitch`: MIDI note number (`25` = C#1 / `26` = D1 / `28` = E1 / `33` = A1 / `40` = E2 / `60` = C4).
- `vel`: velocity `1..127`.

## 2. Theory Rules (§8.3) — Plain-English Spec with Pass/Fail Examples

All hard rules are checked deterministically before `midi.write`, `item.place`, and `render.*`. **5 violations max per job; the 6th terminates the job as `theory_loop`.**

### `hard.camelot_compat`
Two simultaneously sounding pitched elements (after pitch shift) must be: same Camelot code (`8A` + `8A`), adjacent same-letter (`8A` + `7A`/`9A`), or relative major/minor (`8A` + `8B`).
- **PASS:** Project `8A` (Am) + vocal `9A` (Em).
- **FAIL:** Project `8A` (Am) + vocal `11A` (F#m) with `--pitch 0`.

### `soft.pitch_shift_semitones` & `hard.pitch_shift_ceiling`
Borrowed vocal/melodic stems: soft max `±2 st`, hard ceiling `±3 st`. Owned MIDI elements are rewritten in the target key (audio shift ≤ `±1 st`). Drums are **never** pitch-shifted.
- **PASS:** Vocal shifted `--pitch 2` from `10A` to `12A` (actually +2 st = +2 on wheel mod 12: `10A → 12A`).
- **FAIL:** Vocal shifted `--pitch 4` or drum stem shifted `--pitch 1`.

### `soft.energy_lift`
Only at a drop boundary may the entire arrangement modulate up by `+1` or `+2` semitones (Camelot `+7` or `+2` on the number, same letter). All post-drop elements must satisfy `hard.camelot_compat` with the lifted key.
- **PASS:** Intro `8A` (Am) → Drop lifts `+1 st` to `3A` (Bbm) with all drop stems/MIDI in `3A`.
- **FAIL:** Lifting only `Lead_Hook` by `+1 st` while `Sub_Bass` remains in `8A`.

### `hard.tempo_ratio` & `soft.max_stretch_pct`
Target BPM `Bt` and stem BPM `Bs` must match ratio `r ∈ {1, 2, 1/2, 3/2, 2/3, 4/3, 3/4}` within `soft.max_stretch_pct` (default `12%`, hard ceiling `15%`). Ratios `3/2`, `2/3`, `4/3`, `3/4` require beat/phrase chopping (`chop_required: true`).
- **PASS:** 70 BPM rap vocal stretched `r=2` to 140 BPM (`0%` stretch) or 120 BPM stem to 126 BPM (`5%` stretch).
- **FAIL:** 100 BPM stem straight-stretched `r=1` to 126 BPM (`26%` stretch).

### `hard.phrase_boundary`
Section starts, drop entries, and vocal entries land on 4-bar phrase boundaries (`bars 1, 5, 9, 13...`) within ±15 ms after stretching.
- **PASS:** Vocal placed at `--bar 1`; drop placed at `--bar 9` or Workflow A bar `11` after 2-bar reveal.
- **FAIL:** Borrowed drop slice placed at `--bar 2`.

### `hard.single_bass`
In any window longer than 2 bars, at most ONE unmuted source may carry energy below 150 Hz. **`Sub_Bass`, `Mid_Bass`, `Mid_Bass_2`, and `Mid_Bass_3` on `BASS_BUS` count as ONE source** (mid layers HPF'd at 120 Hz). Borrowed stems count as a second source unless HPF ≥ 150 Hz at ≥ 24 dB/oct is enabled.
- **PASS:** `Sub_Bass` + `Mid_Bass` + `Mid_Bass_2` playing together on `BASS_BUS` while `Borrowed_Full` has its default 150 Hz 24 dB/oct HPF enabled.
- **FAIL:** Bypassing `Borrowed_Full`'s 150 Hz HPF while `Sub_Bass` plays across bars 11–16.

### `hard.single_lead_vocal`
At most one lead vocal source active in windows > 2 bars (`Lead_Vocal_Stem` vs full-mix slices with vocals). `Vocal_Chop_Owned` is rhythmic and may coexist.
- **PASS:** `Lead_Vocal_Stem` + `Vocal_Chop_Owned` active together.
- **FAIL:** Unmuted `Lead_Vocal_Stem` layered over a second borrowed vocal stem for 4 bars.

### `hard.midi_scale` (Genre-Configured Scales, Phrygian b2, D1 Floor, Legato Slides)
Every MIDI note pitch class must belong to the project key's **genre-configured scale** (`natural_minor`, `phrygian`, `harmonic_minor`, `dorian`, `minor_pentatonic`, or `major`), except passing tones `≤ 1/8 bar` (`0.5 beats`) approached and left by step (`≤ 2 st`).
- **Phrygian b2 PASS (Bass House / Dubstep in `7A` Dm Phrygian = D, Eb, F, G, A, Bb, C):**
  ```json
  [
    {"bar": 1, "beat": 1.0, "len_beats": 1.5, "pitch": 26, "vel": 115},
    {"bar": 1, "beat": 2.5, "len_beats": 0.5, "pitch": 27, "vel": 110},
    {"bar": 1, "beat": 3.0, "len_beats": 1.0, "pitch": 26, "vel": 115}
  ]
  ```
  Notice `pitch: 26` (**D1**, 36.7 Hz — legal sub floor!) and `pitch: 27` (**Eb1**, the signature Phrygian b2 tension note!).
- **Sub_Bass Legato Slide PASS (≤ 1/16-bar = 0.25 beat overlap allowed for 808/portamento glides):**
  ```json
  [
    {"bar": 1, "beat": 1.0, "len_beats": 1.15, "pitch": 29, "vel": 112},
    {"bar": 1, "beat": 2.0, "len_beats": 1.0,  "pitch": 26, "vel": 115}
  ]
  ```
  Overlap is `0.15 beats ≤ 0.25 beats` (valid legato glide!).
- **FAIL examples:**
  - `Sub_Bass` note `pitch: 24` (C1, 32.7 Hz — below `sub_min_midi=25` C#1/D1 floor).
  - `Sub_Bass` two notes overlapping by `1.0 beat` (polyphonic sub mud).
  - Simultaneous notes `pitch: 33` (A1) and `pitch: 38` (D2) below E2 (`MIDI 40`) — less than 1 octave apart.
  - Non-scale note held for `1.0 beat` (e.g., F# in `8A` A natural minor).

## 3. Error JSON & How to Respond

```json
{
  "ok": false,
  "verb": "midi.write",
  "exit_code": 1,
  "error": "rule_violation",
  "rule": "hard.midi_scale",
  "detail": {"track": "Sub_Bass", "pitch": 24, "min_midi": 25},
  "hint": "Sub_Bass notes must be >= MIDI 25 (C#1/D1, 36.7 Hz)."
}
```

| `rule` Returned | Exact Fix |
| --- | --- |
| `hard.midi_scale` | Snap offending pitch to the active `plan.target.scale` (or raise `Sub_Bass` notes ≥ MIDI 25 / trim overlap to ≤ 0.25 beats). |
| `hard.single_bass` | Enable `Borrowed_Full` ReaEQ 150 Hz HPF (`fx bypass --bypass false`), or mute conflicting bass track/item. |
| `hard.single_lead_vocal` | Mute one lead vocal item during the overlap window. |
| `hard.camelot_compat` | Adjust `--pitch` within `±2 st` (max `±3 st`) or pick an alternate plan asset. |
| `hard.tempo_ratio` | Verify `--stretch-to-bpm` and use a plan asset matching 1:1 / 2:1 / 1:2 (or chop for 4:3 / 3:4). |
| `hard.phrase_boundary` | Align `--bar` to `1, 5, 9, 13...` (or bar `11` drop after bars `9–10` reveal). |

## 4. Sub-Bass Writing & Genre Chord Vocabulary

- **Sub sweet spot:** `D1` (MIDI 26, 36.7 Hz) through `A1` (MIDI 33, 55.0 Hz) hits hardest on club rigs and phone speakers (with `Mid_Bass` carrying harmonics above 120 Hz). Avoid jumping above `C2` (MIDI 36) unless doing a quick octave fill.
- **Chord lookup from `genre_cards`:**
  - **L1 Bass House (`natural_minor` / `phrygian`):** `i – bII – i – bVII` or single-root `i` pedal with stabs on beats `1.5`, `2.75`, `4.0`.
  - **L2 Dubstep / Riddim (`phrygian` / `minor_pentatonic`):** Sparse dark root drone in build (`i – bVI – bII`), single-root + b2/b3 call-and-response in drop.
  - **L3 Pop × Dubstep (`natural_minor` / `harmonic_minor`):** Emotional 4-chord build (`i – bVI – bIII – bVII`), heavy half-time root drop.
  - **L4 Country × Tech House (`dorian` / `major` / `natural_minor`):** Uplifting `I – V – vi – IV` or groovy `i – IV – bVII – i` with `Acoustic_SFZ` guitar strums.
