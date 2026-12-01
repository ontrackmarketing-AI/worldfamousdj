---
playbook_code: reaper.routing
title: Bus Hierarchy, Track Naming, Sidechain Routing, and Asset Placement Map
---

# 03 — Tracks & Routing (`reaper.routing`)

## 1. Fixed §8.5 Bus & Track Layout

Track names are identical across all 4 templates so rules, Audio QA, and scripts address tracks reliably by name. **Never rename template buses or core tracks.**

| Bus | Child Tracks | Template Bus Processing |
| --- | --- | --- |
| `DRUMS_BUS` | `Kick`, `Clap_Snare`, `Hats_Tops`, `Fills_Builds` | Optional light bus clipper (`Airwindows Clipper`, active in `Dubstep_140`) |
| `BASS_BUS` | `Sub_Bass`, `Mid_Bass` (+ `Mid_Bass_2`, `Mid_Bass_3` in `Dubstep_140`) | `ReaComp` keyed from aux ch `3/4`: ratio 4:1, attack 2 ms, release 90 ms (~4.5 dB house) / 65 ms (~8–12 dB dubstep) |
| `SYNTH_INST_BUS` | `Chords_Pad`, `Lead_Hook` (owned-element slot), `Acoustic_SFZ` (`sfizz`) | `ReaComp` keyed from aux ch `3/4` (~3 dB) + `JS: WFDJ_Transition_Washout` |
| `VOX_BUS` | `Lead_Vocal_Stem` (élastique 3 Pro formants preserved; ReaEQ HPF 100 Hz; ReaComp 3:1), `Vocal_Chop_Owned` | Routed directly to `MASTER` (not sidechain-pumped) |
| `BORROWED_BUS` | `Borrowed_Full` (`ReaEQ` HPF 150 Hz at 24 dB/oct **enabled by default**) | Identifies borrowed full-mix/instrumental stems for muting & solo-window QA |
| `FX_TRANSITION_BUS` | `Riser_Sweep`, `Impact_Downlifter` | Clean stereo transition bus |
| Sends (standalone) | `Short_Vocal_Plate`, `Big_Drop_Throw_Reverb`, `Quarter_PingPong_Delay` | Parallel FX returns; feed with `track set-send` |
| `MASTER` | — | `JS: WFDJ_Mono_Sub` (120 Hz LR4 mono sub), `ReaEQ` 20 Hz HPF, `ReaComp` 1.5:1 glue (≤ 1.5 dB GR) |

## 2. Sidechain Routing (Channels 3/4)

- In `BassHouse_126`, `TechHouse_126`, and `OpenFormat_Mashup`: **`Kick`** sends pre-bus to channels `3/4` of `BASS_BUS` and `SYNTH_INST_BUS`.
- In `Dubstep_140`: **BOTH `Kick` AND `Clap_Snare`** send to channels `3/4` of `BASS_BUS` and `SYNTH_INST_BUS` so the massive beat-3 snare punches through growl/riddim layers cleanly.
- Do not break or remove these `3/4` sidechain sends; sidechain parameters are pre-tuned in the template.

## 3. Asset Kind → Track Placement Map

| Make Plan Asset `kind` / `role` | Target Track | Notes |
| --- | --- | --- |
| `vocal` (borrowed lead) | `Lead_Vocal_Stem` | Always `--stretch-to-bpm`; mute items during Workflow A bars 9–10 reveal |
| `vocal_chop` (owned) | `Vocal_Chop_Owned` | Rhythmic element; may coexist with `Lead_Vocal_Stem` |
| `owned_element` (hook/lead/signature) | `Lead_Hook` | Plays solo during Workflow A bars 9–10 reveal (≥ 3.0 s) |
| `drop`, `sound`, `hook`, `mix_move`, `other` (borrowed) | `Borrowed_Full` | Keep 150 Hz 24 dB/oct HPF enabled unless `BASS_BUS` is muted |
| `bass` (borrowed stem) | `Borrowed_Full` (or `Mid_Bass` only if `Sub_Bass` muted) | Respect `hard.single_bass`; never layer over active `Sub_Bass` without ≥ 150 Hz HPF |
| `drum` (one-shots/loops) | `Kick`, `Clap_Snare`, `Hats_Tops`, `Fills_Builds` | Never pitch-shift drums (`--pitch 0`) |
| `fx` (risers/impacts) | `Riser_Sweep`, `Impact_Downlifter` | Use `item reverse` for reverse cymbal/crash builds |
| Synth MIDI (bass / chords / acoustic) | `Sub_Bass`, `Mid_Bass*`, `Chords_Pad`, `Lead_Hook`, `Acoustic_SFZ` | Must pass `hard.midi_scale` |

## 4. Cutoff Frequency Convention (Resolved)

- **Vocal HPF:** `100 Hz` (`Lead_Vocal_Stem`)
- **Mono-sub crossover:** `120 Hz` (`MASTER` `WFDJ_Mono_Sub`)
- **Sub_Bass LPF / Mid_Bass HPF:** `120 Hz` (`Sub_Bass` stays below 120 Hz; `Mid_Bass*` stays above 120 Hz)
- **Borrowed-source HPF / Bass-band definition:** `150 Hz` at `24 dB/oct` (`Borrowed_Full`)

## 5. Track Creation & Master Safety Limits

- You may create at most **8 extra tracks** beyond the template (`track create`). Exceeding 8 returns exit 1 `track_limit_exceeded`.
- **Never** re-route `MASTER`, bypass `JS: WFDJ_Mono_Sub`, or add a brickwall limiter on `MASTER` during premastering.
