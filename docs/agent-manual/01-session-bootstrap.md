---
playbook_code: reaper.bootstrap
title: Session Bootstrap, Templates, Tempo, and Key Setup
---

# 01 — Session Bootstrap (`reaper.bootstrap`)

## 1. Template Selection Comes From the Make Plan

Never guess or invent a template name. Read `plan.target.template_rpp` from the active Make Plan:

| Template (`plan.target.template_rpp`) | Lanes | Default BPM | Club LUFS Target | Key Features |
| --- | --- | --- | --- | --- |
| `BassHouse_126.rpp` | L1 (rap × bass house) | `126` | `−7.5 ± 1.0` | 4-on-the-floor; `Kick` → ch 3/4 sidechain (`~4.5 dB`, 90 ms release); `Mid_Bass` OTT + SoftClip |
| `Dubstep_140.rpp` | L2 (rap × dubstep/riddim), L3 (pop × dubstep) | `140` | `−6.5 ± 1.0` | Half-time (snare beat 3); **BOTH `Kick` AND `Clap_Snare` → ch 3/4 sidechain** (`8–12 dB`, 65 ms release); `Sub_Bass` 120 Hz LPF; extra `Mid_Bass_2` & `Mid_Bass_3` Vital/Surge layers |
| `TechHouse_126.rpp` | L4 (country × tech house) | `126` | `−8.8 ± 1.0` | 4-on-the-floor; clean rolling sub + groove percussion + `Acoustic_SFZ` |
| `OpenFormat_Mashup.rpp` | Outside L1–L4 | `126` | Lane default | Fallback layout with identical §8.5 bus/track names |

## 2. Bootstrap Command Sequence

Run these 5 commands at the start of every `music_make` job before placing any audio or MIDI:

```bash
# 1. Confirm bridge health
wfdj-reaper --json session heartbeat

# 2. Open the planned template
wfdj-reaper --json project open --template BassHouse_126.rpp

# 3. Lock exact project BPM from plan.target.bpm
wfdj-reaper --json project set-tempo --bpm 126

# 4. Lock Camelot key and genre-configured scale from plan.target
wfdj-reaper --json project set-key --camelot 8A --scale phrygian

# 5. Inspect full initial state & save clean baseline
wfdj-reaper --json project describe
wfdj-reaper --json project save
```

## 3. Expected `project describe` Output Per Template

Verify these invariants in the JSON returned by `project describe`:

- **All 4 templates** must report:
  - `render_tailflag: 0`
  - `MASTER` FX chain containing `JS: WFDJ_Mono_Sub` (120 Hz), `ReaEQ` (20 Hz HPF), `ReaComp` (1.5:1 glue)
  - 6 buses: `DRUMS_BUS`, `BASS_BUS`, `SYNTH_INST_BUS`, `VOX_BUS`, `BORROWED_BUS`, `FX_TRANSITION_BUS`
  - 3 send tracks: `Short_Vocal_Plate`, `Big_Drop_Throw_Reverb`, `Quarter_PingPong_Delay`
  - `Borrowed_Full` with `ReaEQ` HPF 150 Hz 24 dB/oct **enabled** (`bypass: false`)
- **`BassHouse_126.rpp` / `TechHouse_126.rpp` / `OpenFormat_Mashup.rpp`:**
  - `23` tracks total (`Sub_Bass` + `Mid_Bass` on `BASS_BUS`; `Kick` sends to ch 3/4 of `BASS_BUS` and `SYNTH_INST_BUS`).
- **`Dubstep_140.rpp`:**
  - `25` tracks total (includes `Mid_Bass_2` and `Mid_Bass_3` on `BASS_BUS`).
  - Both `Kick` AND `Clap_Snare` show sends to `BASS_BUS` and `SYNTH_INST_BUS` on `dst_channels: "3/4"`.
  - `Sub_Bass` has `ReaEQ` 120 Hz LPF enabled (`bypass: false`).

## 4. What "Ready" Looks Like

A session is ready for production only when **all 4 checks pass**:
1. `session heartbeat` returns `ok: true` with `age_sec < 3.0`.
2. `project status` returns `ready: true`, `render_tailflag: 0`, and `bpm == plan.target.bpm`.
3. `project describe` confirms `camelot == plan.target.camelot` and `scale == plan.target.scale`.
4. Baseline `project save` returned `ok: true`.
