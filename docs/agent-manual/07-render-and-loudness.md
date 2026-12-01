---
playbook_code: reaper.render_loudness
title: Rendering, Mastering Handoff, Per-Lane LUFS Targets, Audio Critic Loop, and QA Fixes
---

# 07 — Render, Loudness & Audio-Critic Loop (`reaper.render_loudness`)

## 1. Render Commands (Always Forces `RENDER_TAILFLAG=0`)

- **Gear 1 / Draft / Final Premaster:**
  ```bash
  wfdj-reaper --json render premaster --bars 1:16
  ```
  `wfdj-reaper-proxy` forces `RENDER_TAILFLAG=0` (preventing reverb-tail duration drift), renders the stereo 44.1 kHz / 24-bit premaster WAV plus per-bus QA stems (`DRUMS_BUS`, `BASS_BUS`, `SYNTH_INST_BUS`, `VOX_BUS`, solo `Lead_Vocal_Stem`, `BORROWED_BUS`, `FX_TRANSITION_BUS`), and atomically derives `clip_elements` from the final project state.
- **Gear 2 Stems (`stems.zip` for Bryson's finishing night):**
  ```bash
  wfdj-reaper --json render stems --bars 1:88
  ```

## 2. What Mastering Does After Premaster (Agent Does NOT Master)

After your premaster is accepted, `wfdj-pod-worker` runs the deterministic two-stage mastering pipeline (§8.7):
1. **Tone match (`matchering` 2.x):** Matches spectral curve, RMS, and width to the lane's R2 reference (`use_limiter=False, normalize=False`).
2. **Finalization (`Master_Finalize.rpp`, `RENDER_TAILFLAG=0`):**
   - **`club.wav`:** `Airwindows Clipper` (soft-clipper shaving 2–4 dB of transient peaks) → `LSP Limiter` / `ReaLimit` (`−1.0 dBTP` ceiling) → REAPER `RENDER_NORMALIZE` LUFS-I to the lane target:
     - `BassHouse_126` (L1): **`−7.5 ± 1.0 LUFS-I`**
     - `Dubstep_140` (L2, L3): **`−6.5 ± 1.0 LUFS-I`**
     - `TechHouse_126` (L4): **`−8.8 ± 1.0 LUFS-I`**
   - **`stream.wav`:** Soft-clipper bypassed → `−14.0 ± 0.5 LUFS-I`, `−1.0 dBTP` ceiling.

## 3. Quantitative Audio-Critic Draft Revision Loop

Because you cannot hear audio directly, `wfdj-audio-qa` analyzes your draft premaster (`render attempt 1`) and returns an `audio-critic` JSON report (`contracts/audio-critic.schema.json`):

- `premaster_peak_dbfs` / `premaster_lufs_i`: Verify headroom (~−6 dBFS).
- `section_lufs_curve`: Short-term LUFS and `<120 Hz` sub RMS per section (buildup vs reveal vs drop).
- `buildup_to_drop_sub_jump_db`: Target `≥ +6 dB` (bass house) / `≥ +8 dB` (dubstep). If weak, verify washout HPF automation on bars 7–8 and raise `Sub_Bass` 1.5–2 dB in the drop.
- `vocal_drop_masking_1_4khz_db`: Ratio of `Lead_Vocal_Stem` vs drop instrumental in 1–4 kHz. If `< 0 dB` (`vocal_masked`), boost vocal 2 dB or carve 1–3 kHz on `Mid_Bass`/`Chords_Pad`.
- `stereo_width_sub150_ratio`: Must stay near `0.0` (clean mono sub).
- `onset_grid_alignment_ms`: `within_15ms_pct` should be `≥ 85%`.
- `active_track_rms_dbfs`: Immediately catches a silent VST3 (`< −45 dBFS`) before final QA!

You have a hard budget of **3 renders per job** (`budget_renders`):
- **Render 1:** Full draft premaster → read Audio-Critic report.
- **Render 2:** Targeted mix/arrangement revision addressing every `critical`/`warn` suggestion.
- **Render 3:** Emergency QA recovery reserve (only if Render 2 fails a hard QA check).

## 4. `qa_report` Hard & Soft Checks + Exact Fix Map

| Failure / Warning Code | Hard? | Pass Condition | Exact Agent Fix |
| --- | --- | --- | --- |
| `club_lufs_out_of_range` | Hard | Lane target `±1.0 LU` | Re-check premaster headroom (`−6 dBFS`) and dynamic balance; avoid overly sparse drop. |
| `stream_lufs_out_of_range` | Hard | `−14.0 ± 0.5 LUFS` | Check premaster for extreme DC offset or dead silence sections. |
| `club_true_peak` / `stream_true_peak` | Hard | `≤ −0.8 dBTP` | Pull down hot premaster peaks to `−6 dBFS` via bus faders. |
| `club_clipping` / `stream_clipping` | Hard | Zero runs of `≥ 3` full-scale samples | Lower `DRUMS_BUS` / `BASS_BUS` faders 2–3 dB so premaster never hits `0 dBFS`. |
| `club_psr_hard_floor` / `club_psr_low` | Hard `< 3.0 dB` / Soft `< 4.0 dB` | Short-term PSR `≥ 4.0 dB` | Back off OTT/clipper drive on `Mid_Bass` and give drums more transient headroom. |
| `active_track_silent` | Hard | Every active track `> −45 dBFS` RMS | Inspect track (`fx list`, `track describe`); reload preset (`fx load-preset`) or switch `Vital` → `Surge XT` fallback. |
| `club_internal_silence` | Hard | No gap `> 2.0 s` below `−50 dBFS` | Fill unintended gap (e.g., muted reveal bars 9–10 missing `Lead_Hook` item!). |
| `club_duration_mismatch` | Hard | Within `±1 beat` of `bars × 4 × 60 / bpm` | Verify `--bars` range matches `plan.target.bars` (`RENDER_TAILFLAG=0` is enforced automatically). |
| `club_mono_sub` | Hard | `<120 Hz` `(L+R)/2` within `1.5 dB` of mean(L, R) | Ensure `JS: WFDJ_Mono_Sub` on `MASTER` is NOT bypassed and `Sub_Bass` patch is mono. |
| `single_bass_audio` | Hard | Non-`BASS_BUS`, non-`DRUMS_BUS` stems `≤ −30 dBFS` below 150 Hz | Re-enable `ReaEQ` 150 Hz HPF on `Borrowed_Full` or add 150 Hz HPF to offending synth/send track. |
| `owned_solo_short` | Soft | `Lead_Vocal_Stem` & `BORROWED_BUS` `< −60 dBFS` for `≥ 3.0 s` | Split and mute `Lead_Vocal_Stem` and `Borrowed_Full` cleanly across bars 9–10 (and pull down `Short_Vocal_Plate` tail bleed if needed). |
| `gear2_unclear_asset` / `commercial_track_unknown` | Hard | Gear 2 = 100% `commercial_clear` | Remove any non-clear item (`item delete`) — never place `research_only` assets in Gear 2. |
