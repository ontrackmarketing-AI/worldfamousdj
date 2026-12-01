---
playbook_code: reaper.inspect
title: Inspection Commands, JSON Shapes, and Inspect-First Mix Procedure
---

# 02 — Inspecting Project State (`reaper.inspect`)

## 1. The Inspect-Before-Mutate Rule

Never assume a track's mute state, FX chain, item bar positions, or headroom from memory. Always inspect first (`0` undo-stack impact, read-only):

- Before placing or trimming items → `item list --track <name>`
- Before editing FX parameters → `fx list --track <name>` then `fx params --track <name> --fx <fx>`
- Before rendering → `meter measure --bars 1:<N>` and `theory check`

## 2. Canonical JSON Response Shapes

### `project status`
```json
{
  "ok": true,
  "verb": "project.status",
  "exit_code": 0,
  "data": {
    "ready": true,
    "template": "Dubstep_140.rpp",
    "project_path": "/workspace/studio/projects/Dubstep_140.rpp",
    "bpm": 140.0,
    "camelot": "4A",
    "scale": "phrygian",
    "track_count": 25,
    "item_count": 6,
    "render_tailflag": 0,
    "undo_depth": 4
  },
  "undo_block": null,
  "duration_ms": 18,
  "truncated": false
}
```

### `track list`
```json
{
  "ok": true,
  "verb": "track.list",
  "exit_code": 0,
  "data": {
    "tracks": [
      {"name": "DRUMS_BUS", "bus": null, "is_bus": true, "volume_db": -3.0, "pan": 0.0, "muted": false, "solo": false},
      {"name": "Kick", "bus": "DRUMS_BUS", "is_bus": false, "volume_db": -6.0, "pan": 0.0, "muted": false, "solo": false}
    ]
  }
}
```

### `track describe --track Mid_Bass`
Returns `{ "track": { name, bus, volume_db, pan, muted, solo, frozen, sends, fx }, "items": [...] }`.

### `item list [--track <name>]`
```json
{
  "ok": true,
  "verb": "item.list",
  "exit_code": 0,
  "data": {
    "items": [
      {
        "item_id": "item_1",
        "kind": "audio",
        "track": "Lead_Vocal_Stem",
        "asset_id": "11111111-2222-4333-8444-555555555555",
        "bar_start": 1.0,
        "bars": 8.0,
        "pitch_st": 0,
        "muted": false
      }
    ]
  }
}
```

### `fx list` & `fx params`
- `fx list --track Borrowed_Full` → `{"track": "Borrowed_Full", "fx": [{"name": "ReaEQ", "bypass": false, "preset": "HPF_150Hz_24dB", "params": {"hpf_hz": 150.0, "hpf_slope_db": 24, "hpf_enabled": true}}]}`
- `fx params --track SYNTH_INST_BUS --fx "JS: WFDJ_Transition_Washout"` → `{"track": "SYNTH_INST_BUS", "fx": "JS: WFDJ_Transition_Washout", "params": {"amount": 0.0}}`

## 3. Reading Bar Positions (1-Indexed)

All WFDJ bar arguments are **1-indexed** in 4/4 time:
- Bar `1` begins at `0.000 s` (beat `1.0`).
- A 4-bar phrase from bar `1` spans bars `1..4` (`bar_start: 1`, `bars: 4`), ending exactly at the bar `5` downbeat.
- Section starts, drop entries, and vocal entries must land on 4-bar boundaries (`1, 5, 9, 13, 17...`) unless Workflow A's 2-bar owned reveal sits at bars `9..10` with the drop at bar `11` (bar `11` is an explicit Workflow A reveal→drop transition; check `09-wfdj-workflows.md`).
- Duration formula: `seconds = bars × 4 × 60 / bpm`:
  - 1 bar at 126 BPM = `1.905 s` (16 bars = `30.48 s`).
  - 1 bar at 140 BPM = `1.714 s` (16 half-time bars = `27.43 s`).
  - 1 bar at 150 BPM = `1.600 s` (16 half-time bars = `25.60 s`).

## 4. Inspect-First Mix Procedure

Before adjusting any level, EQ, or send during initial mixing or audio-critic revision:
1. Run `item list` to verify every planned section has active (unmuted) items and zero unintended overlaps (especially during bars 9–10 reveal!).
2. Run `fx list` on `BORROWED_BUS`/`Borrowed_Full` and `Mid_Bass*` to verify 150 Hz / 120 Hz HPFs are **not bypassed**.
3. Run `meter measure --bars 1:<N>` to check premaster peak (target `−6 dBFS`, never above `−3 dBFS`).
4. Run `theory check` to confirm zero hard-rule violations before spending a render attempt.
5. Only then apply targeted 1–3 dB fader trims (`track set-volume`) or item gain tweaks (`item set-gain`).
