---
playbook_code: reaper.fx_mix
title: FX Allowlist, Bass-Music OTT/Clipper/Sidechain Recipes, Presets, and Gain Staging
---

# 06 — FX & Bass-Music Mixing (`reaper.fx_mix`)

## 1. Strict 12-Plugin FX Allowlist

`fx add --from-allowlist <name>` accepts **only** these 12 plugins (any other plugin returns exit 1 `fx_not_allowlisted`):

| Category | Allowlisted Names |
| --- | --- |
| Stock REAPER EQ/Dynamics/Time | `ReaEQ`, `ReaComp`, `ReaDelay`, `ReaVerbate`, `ReaLimit` |
| Custom WFDJ JSFX | `JS: WFDJ_Transition_Washout` *(note: `JS: WFDJ_Mono_Sub` is pre-loaded on `MASTER`)* |
| Bass-Music Density & Clipping | `LSP Multiband Compressor`, `LSP Limiter`, `Airwindows Clipper` |
| Synths & Sampler | `Surge XT`, `Vital`, `sfizz` |

## 2. Loading Presets (`fx load-preset`)

Use `fx load-preset` with an installed REAPER preset name or a compatible `.vstpreset` file for **`Surge XT`**, **`Vital`**, or **`sfizz`**.

```bash
wfdj-reaper --json fx load-preset \
  --track Mid_Bass \
  --plugin "Surge XT" \
  --preset "BassHouse_Wobble"
```

- Pick an installed preset name or a compatible `.vstpreset` reference from `plan.assets` or the template defaults. Import or convert source `.fxp`, `.RPL`, or `.vital` assets in REAPER before using them in this command.
- Any file path passed to `--preset` is checked by `PathJail` and must live inside `/studio/samples` or `/studio/templates`.
- Heavy `Vital` / `Surge XT` growl layers with OTT + distortion can be resampled cleanly with `track freeze --track Mid_Bass_2` or `item bounce --item-id <id>` to save CPU and lock phase.

## 3. Bass-House & Dubstep Sound Design Recipes

### Bass House (`BassHouse_126`, L1)
- **`Sub_Bass`:** `Surge XT` mono sine/triangle + `ReaEQ` **120 Hz LPF**. Plays clean root + Phrygian b2/b7 hits (`D1–A1`).
- **`Mid_Bass`:** `Surge XT` FM/wobble stab → `ReaEQ` **120 Hz HPF (24 dB/oct)** → `LSP Multiband Compressor` (OTT macro for crisp upper harmonics) → `Airwindows Clipper` (shaves spiky filter peaks 2–3 dB before `BASS_BUS`).
- **`BASS_BUS` sidechain (fixed in template):** `ReaComp` keyed from `Kick` ch `3/4`, ratio `4:1`, attack `2 ms`, release `90 ms`, `~4.5 dB` ducking.

### Dubstep / Riddim (`Dubstep_140`, L2 & L3)
- **`Sub_Bass`:** `Surge XT` mono triangle sub + **120 Hz LPF** (prevents upper triangle harmonics from clashing with growls).
- **Layered Growls (`Mid_Bass`, `Mid_Bass_2`, `Mid_Bass_3`):** Call-and-response rhythm (`Mid_Bass` main growl on beats 1–2, `Mid_Bass_2` metallic riddim layer on beat 2.5/triplets, `Mid_Bass_3` FM answer on beat 4). Every layer keeps **120 Hz HPF** → `LSP Multiband Compressor` (OTT) → `Airwindows Clipper`.
- **`BASS_BUS` & `SYNTH_INST_BUS` sidechain (fixed in template):** Keyed from **BOTH `Kick` AND `Clap_Snare`** on ch `3/4` (`8–12 dB` ducking, `65 ms` release) so beat-1 kick and beat-3 snare slam cleanly.

## 4. Washout Macro Automation Recipe

`SYNTH_INST_BUS` has `JS: WFDJ_Transition_Washout` pre-inserted. Automate its single `amount` parameter (`0.0 → 0.85`, then snap back to `0.0` at drop downbeat!) over the final 2–4 bars of every buildup:

```bash
wfdj-reaper --json env write \
  --track SYNTH_INST_BUS \
  --param "JS: WFDJ_Transition_Washout:Amount" \
  --points '[{"bar":7,"value":0.20},{"bar":8,"value":0.55},{"bar":8.95,"value":0.85},{"bar":9,"value":0.0}]'
```

This sweeps the 12 dB/oct HPF up toward ~350–400 Hz while blooming parallel reverb send up toward −6 dB, creating massive drop contrast when it snaps dry at the reveal/drop!

## 5. Vocal Chain & Parallel Sends

- **`Lead_Vocal_Stem`:** Pre-configured with `ReaEQ` `100 Hz` HPF + `ReaComp` `3:1`. If the audio-critic report flags `vocal_masked` (1–4 kHz ratio < +1 dB), lift `Lead_Vocal_Stem` by `+1.5 to +2.5 dB` or dip `Mid_Bass`/`Chords_Pad` `1–3 kHz` by `2 dB`.
- **When to use each Send (`track set-send`):**
  - `Short_Vocal_Plate`: `-16 to -12 dB` from `Lead_Vocal_Stem` for vocal glue without washout.
  - `Big_Drop_Throw_Reverb`: Automate throw on the last word before the drop (bars 8 or 10) for stadium impact.
  - `Quarter_PingPong_Delay`: `-18 to -14 dB` on `Lead_Hook` or vocal ad-libs to fill stereo space above 250 Hz.

## 6. Gain Staging to `−6 dBFS` Premaster Peak

- Always run `meter measure --bars 1:<N>` before rendering.
- Target **`peak_dbfs` between `−8.0` and `−5.0 dBFS`** (ideal `−6.0 dBFS`) with `MASTER` fader left at `0.0 dB`.
- If `peak_dbfs > −3.5 dBFS`, pull down `DRUMS_BUS` and `BASS_BUS` evenly by 2–3 dB rather than lowering `MASTER`.
- Do NOT add `ReaLimit` or `LSP Limiter` to `MASTER` during composition — mastering runs offline after `render premaster`.
