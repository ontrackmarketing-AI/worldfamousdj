---
playbook_code: reaper.library_import
title: Library Asset Placement, Stretching, Pitching, mix_setup Keys, and Fades
---

# 05 — Audio & Library Import (`reaper.library_import`)

## 1. Placing Assets via `item place`

Audio assets come **exclusively** from the active Make Plan (`plan.assets[*].library_asset_id` or `plan.owned.owned_element_version_id`). You NEVER pass a filesystem path.

```bash
wfdj-reaper --json item place \
  --asset 11111111-2222-4333-8444-555555555555 \
  --track Lead_Vocal_Stem \
  --bar 1 \
  --stretch-to-bpm \
  --pitch 1
```

### Flags
- `--asset <uuid>` *(required)*: Plan asset ID. Any path or unlisted UUID fails with exit 1 `asset_not_in_plan`.
- `--track <name>` *(required)*: Exact template track name (`Lead_Vocal_Stem`, `Borrowed_Full`, `Lead_Hook`, `Kick`, `Riser_Sweep`, etc.).
- `--bar <n>` *(required)*: 1-indexed bar start (`1, 5, 9, 13...` for sections/vocals/drops).
- `--stretch-to-bpm`: Time-stretches source BPM to project BPM using REAPER's **élastique 3 Pro** (formants preserved on vocals).
- `--pitch <st>`: Semitone transposition (`-3..+3`, soft target `-2..+2`, `0` for drums).

## 2. Stretch & Pitch Limits

- **Soft stretch limit:** `±12%` (`plan.rules.soft.max_stretch_pct`). **Hard ceiling:** `±15%`.
- **2:1 half-time bridge:** A 70–75 BPM rap or pop vocal naturally maps to 140–150 BPM at ratio `r = 2` (`0%` stretch error!).
- **Non-power-of-2 ratios (`3/2`, `2/3`, `4/3`, `3/4`):** If `asset.chop_required == true`, do NOT straight-stretch the entire phrase polyrhythmically — use `item split` on beat/phrase boundaries and re-align phrases to the 4/4 grid.
- **Pitch:** Borrowed vocals/melodics `±2 st` soft (`±3 st` hard). Drums always `--pitch 0`.

## 3. Applying `mix_setup` Keys From Each Plan Asset

Every `library_assets` row carries a `mix_setup` JSON object captured by curators or deconstruction (`contracts/mix-setup.schema.json`). Apply each populated key faithfully:

| `mix_setup` Key | How to Apply in REAPER |
| --- | --- |
| `entry_bar` | Pass directly to `item place --bar <entry_bar>` (unless Workflow A/B overrides section alignment). |
| `hpf_hz` | Verify or update `ReaEQ` HPF frequency on the target track (`fx set-param`). Never lower `Borrowed_Full` below `150 Hz` while `BASS_BUS` is active. |
| `lpf_hz` | Apply gentle LPF via `ReaEQ` (useful for tucking pads or filtered intro builds). |
| `pitch_st` / `pitch_semitones` | Pass to `item place --pitch <st>` (respecting `±3` hard ceiling). |
| `target_bpm` | Confirm `project set-tempo` matches `plan.target.bpm` and pass `--stretch-to-bpm`. |
| `snap` | `"downbeat"` = slice starts cleanly on bar downbeat; `"beat"` = slice was beat-snapped (check alignment on bar 1 and trim lead-in if needed). |
| `chop_style` | `"phrase_chop"` → use `item split` + `item move` to align vocal hooks; `"half_time"` → arrange snare on beat 3. |

## 4. Borrowed Slices Always Go on `BORROWED_BUS`

- Place borrowed full-mix slices, instrumental slices, and borrowed drops on **`Borrowed_Full`** (child of `BORROWED_BUS`).
- `Borrowed_Full` ships with `ReaEQ` HPF `150 Hz` (`24 dB/oct`) **enabled by default** so it never violates `hard.single_bass`.
- During Workflow A's **bars 9–10 owned reveal**, mute every item on `Borrowed_Full` and `Lead_Vocal_Stem` (`item split` at bars 9 and 11, then `item mute --muted true` on the 9–10 segment) so `Lead_Hook` plays completely solo (`< −60 dBFS` on borrowed tracks for `≥ 3.0 s`).

## 5. Item Fades, Gain & Efficiency Verbs

- Deconstructed slices ship with 2–5 ms pre-transient fades to preserve bar-1 kick punch. After any `item split` or `item trim`, call `item fade --item-id <id> --fade-in-ms 3 --fade-out-ms 5` to prevent clicks.
- Use `item set-gain` for clip-level vocal riding (`±3 dB`), `item reverse` for crash/riser builds, and `item duplicate` / `item loop` to repeat 4–8 bar patterns without burning tool calls.
