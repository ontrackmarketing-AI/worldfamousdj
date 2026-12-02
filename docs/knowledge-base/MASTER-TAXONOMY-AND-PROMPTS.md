# World Famous DJ (WFDJ) — Master Music & Audio Knowledge Base Taxonomy + Deep Research Prompt Bank

**Purpose:** Give WFDJ the complete conservatory-to-club foundational knowledge of a trained music student, sound designer, mixing/mastering engineer, bass-music producer, DJ/mashup artist, and viral short-form creator.
**Vector Store Target:** Neon Postgres 18 + `pgvector 0.8.7` (`playbooks` → `retrieval_documents`, 1536-dim Gemini embeddings, chunked on `##` headings at ≤ 1,800 tokens/chunk).
**Output Directory:** Save each completed Deep Research output as `docs/knowledge-base/KB-XX-<slug>.md`, then run `npm run sync:playbooks` on `ttt-ci` to chunk & embed into Neon `pgvector`.

---

## Global Formatting Header (Prepend to Every Deep Research Run)

```text
Formatting requirements for RAG ingestion:
- Structure the entire report with clear `##` H2 section headings (each 600–1,400 words max so every section fits cleanly inside one 1,800-token vector chunk).
- Be ruthlessly concrete and quantitative: include exact frequency ranges (Hz), gain/loudness targets (dB, LUFS, dBTP, Crest Factor), time constants (ms), MIDI note numbers/octaves, BPM/bar/beat grids, and Camelot keys.
- Avoid fluff, motivational filler, or vague adjectives ("make it punchy", "use your ears") without pairing them with exact measurable acoustic/DSP criteria.
- For every major technique, include: (1) Physics/Theory Why, (2) Exact Step-by-Step Procedure, (3) Parameter Ranges, and (4) Common Failure Modes & How to Diagnose Them.
- Cite authoritative audio engineering, music theory, and DSP sources.
```

---

## Pillar 1 — Sound Physics, Acoustics & Psychoacoustics

### `KB-01` — Waveforms, Harmonics, Overtones, Timbre & Digital Audio Fundamentals
**Target file:** `docs/knowledge-base/KB-01-sound-physics-and-digital-audio.md`
**Deep Research Prompt:**
> Write a conservatory-grade technical reference on sound physics and digital audio fundamentals for an AI music producer. Cover: (1) periodic waveforms (sine, triangle, sawtooth, square/pulse, white/pink/brown noise) and their exact harmonic series spectra (even vs odd harmonics, amplitude rolloff `1/n` vs `1/n^2`); (2) how harmonic content, inharmonic partials, attack transients, and envelope shape create perceived timbre; (3) digital audio fundamentals: Nyquist-Shannon sampling theorem (`44.1 kHz` vs `48 kHz` vs `96 kHz`), aliasing distortion in nonlinear processing & oversampling, bit depth (`16-bit`, `24-bit`, `32-bit float` headroom & noise floor), quantization error, and TPDF/noise-shaped dithering; (4) decibel scales (`dBFS`, `dBTP`, `dBu`, `dBSPL`, `LUFS`) and why +3 dB / +6 dB / +10 dB mean different things for power, voltage, and perceived loudness. Include lookup tables and failure modes (clipping, inter-sample peaks, aliasing harshness).

### `KB-02` — Complete Frequency Spectrum Map (`20 Hz–20 kHz`), Masking & Critical Bands
**Target file:** `docs/knowledge-base/KB-02-frequency-spectrum-and-masking.md`
**Deep Research Prompt:**
> Write an exhaustive psychoacoustic reference mapping the entire human audible spectrum (`20 Hz–20 kHz`) for electronic and bass-music production. Cover: (1) band-by-band breakdown (Infrasonic `<20 Hz`, Sub-Bass `20–60 Hz`, Upper Bass `60–150 Hz`, Low-Mids/Mud `150–400 Hz`, Boxiness/Body `400–800 Hz`, Midrange `800 Hz–2 kHz`, Vocal Presence/Harshness `2–5 kHz`, Brilliance/Sibilance `5–10 kHz`, Air `10–20 kHz`) with exact instrument/vocal/drum roles in each band; (2) auditory masking (simultaneous masking, upward spread of masking, temporal masking) and Bark/ERB critical bands; (3) Fletcher-Munson / ISO 226 equal-loudness contours and how monitoring volume distorts bass/treble perception; (4) practical rules for avoiding frequency collisions between kick, sub, mid-bass, snare, vocals, and hats.

### `KB-03` — Phase, Polarity, Comb Filtering, Stereo Imaging & Mono Compatibility
**Target file:** `docs/knowledge-base/KB-03-phase-stereo-and-mono.md`
**Deep Research Prompt:**
> Write a deep technical reference on phase, stereo imaging, and mono compatibility for club and social-media audio. Cover: (1) phase vs polarity, constructive/destructive interference, phase shift from minimum-phase vs linear-phase EQs (and pre-ringing trade-offs), and comb filtering math (`f = 1 / (2*dt)`); (2) kick-to-sub phase alignment techniques (waveform inspection, all-pass filters, phase rotation, sidechain ducking vs phase locking); (3) Mid/Side (M/S) encoding/decoding math (`M = (L+R)/2`, `S = (L-R)/2`), correlation meters (`+1` to `-1`), and why frequencies below `120–150 Hz` must be mono on club PAs and vinyl; (4) psychoacoustic widening (Haas effect, micro-pitch detune, stereo chorus, M/S EQ) and exact mono-collapse failure modes.

### `KB-04` — Loudness, Dynamics, Metering & Playback System Translation
**Target file:** `docs/knowledge-base/KB-04-loudness-dynamics-and-translation.md`
**Deep Research Prompt:**
> Write a definitive reference on loudness science, dynamic range metrics, and multi-system translation. Cover: (1) ITU-R BS.1770 / EBU R128 loudness measurement: Integrated LUFS, Short-Term LUFS (3 s), Momentary LUFS (400 ms), Loudness Range (LRA), True Peak (`dBTP`), RMS, and Crest Factor / Peak-to-Short-Term Ratio (PSR); (2) how club sound systems, TikTok/Reels/Shorts, Spotify (`-14 LUFS`), Apple Music (`-16 LUFS`), and YouTube normalize audio — and why club masters (`-6.5` to `-8.8 LUFS`) vs streaming masters (`-14 LUFS`) behave differently; (3) how mixes fail to translate across club subwoofers, studio monitors, AirPods, car stereos, and smartphone speakers, with concrete diagnostic metrics for every failure mode.

---

## Pillar 2 — Music Theory, Harmony, Rhythm & Ear Training for Producers

### `KB-05` — Scales, Modes & Sub-Bass Register Theory for Electronic & Bass Music
**Target file:** `docs/knowledge-base/KB-05-scales-modes-and-sub-register.md`
**Deep Research Prompt:**
> Write a practical music-theory reference tailored to bass music, house, dubstep, hip-hop, pop, and country crossover production. Cover: (1) intervals and emotional tension profiles (minor 2nd, tritone, minor 3rd, perfect 5th, flat 6th, flat 7th); (2) core scales and modes with exact semitone formulas and genre usage: Natural Minor (Aeolian), Phrygian (dark bass/dubstep/riddim signature), Harmonic Minor, Dorian (tech house/funk), Minor/Major Pentatonic, Major (Ionian), and chromatic passing tones; (3) the Sub-Bass Pitch Floor physics: MIDI note-to-Hz table from `C1 (32.7 Hz)` to `C3 (130.8 Hz)`, why `D1–G1 (36.7–49 Hz)` hits hardest on club PAs while `< C#1 (34.6 Hz)` loses energy, and how to transpose tracks into the sub sweet spot.

### `KB-06` — Chord Voicings, Progressions, Bass-Root Locking & Modal Interchange
**Target file:** `docs/knowledge-base/KB-06-chords-voicings-and-harmony.md`
**Deep Research Prompt:**
> Write a producer-focused guide to harmony, chord voicings, and basslines. Cover: (1) triads, suspended chords (`sus2`/`sus4`), power chords, 7ths/9ths/11ths, inversions, and voice-leading smoothness; (2) bass-root locking vs slash chords and why mud occurs when playing close-voiced chords below `C3 (130 Hz)` (low-interval limits); (3) dark/hypnotic electronic chord progressions (i–VI–VII, i–bII Phrygian, i–iv–v, modal interchange, pedal-point basslines under changing upper harmonies); (4) harmonizing acapella vocals whose melody implies specific chord changes without clashing.

### `KB-07` — Camelot Wheel, Harmonic Mixing & Pitch-Shift Engineering
**Target file:** `docs/knowledge-base/KB-07-camelot-harmonic-mixing.md`
**Deep Research Prompt:**
> Write a complete technical guide to harmonic mixing and pitch shifting. Cover: (1) full 24-key Camelot Wheel mapping (`1A–12A`, `1B–12B`) to musical keys and relative major/minor pairs; (2) every valid harmonic transition: same key, `±1` adjacent (fifth/fourth), relative major/minor (`A↔B`), energy boost (`+2` whole-step / `+7` semitone), diagonal modal shifts, and mood-flip pairs; (3) pitch-shifting algorithms (elastique Pro, Rubber Band, formant preservation vs chipmunk/darth-vader artifacts) and exact safe semitone ceilings (`±1–2 st` for vocals, `±3 st` for instrumentals, when to re-pitch bass vs re-synthesize).

### `KB-08` — Rhythm, Groove, Subdivisions, Swing & Micro-Timing
**Target file:** `docs/knowledge-base/KB-08-rhythm-groove-and-microtiming.md`
**Deep Research Prompt:**
> Write a deep technical guide to rhythm, groove, and micro-timing in electronic and club music. Cover: (1) subdivisions (quarter, 8th, 16th, 32nd, 8th/16th triplets, dotted notes) and exact millisecond durations at `126 BPM`, `140 BPM`, and `150 BPM`; (2) half-time vs double-time feel (why `140 BPM` dubstep feels like `70 BPM` rap); (3) swing percentages (`52%–66%`), MPC/909 groove templates, pushing/pulling claps/hats by `5–20 ms` for pocket, and velocity dynamics; (4) rhythmic syncopation, polyrhythms (`3-over-4` bass house/tech house patterns), and avoiding rhythmic clash when layering a vocal over a bass drop.

### `KB-09` — Musical Phrasing, Motifs & Call-and-Response Architecture
**Target file:** `docs/knowledge-base/KB-09-phrasing-motifs-and-call-response.md`
**Deep Research Prompt:**
> Write a compositional reference on musical phrasing and motif development in dance and bass music. Cover: (1) 4-bar, 8-bar, 16-bar, and 32-bar phrase symmetry, downbeat anchors, and turnaround fills on bars 4/8/16; (2) A–A–A–B and A–B–A–C call-and-response phrasing (especially bass-music "question" growl on beats 1–2 answered by "response" synth/vocal chop on beats 3–4); (3) motif economy (why 1–2 memorable motifs beat 8 random ideas), rhythmic variation, octave jumps, and harmonic turnaround cues that signal upcoming drops.

---

## Pillar 3 — Synthesis, Sampling & Sound Design

### `KB-10` — Subtractive, Wavetable, FM, Phase-Distortion & Additive Synthesis
**Target file:** `docs/knowledge-base/KB-10-synthesis-fundamentals.md`
**Deep Research Prompt:**
> Write a comprehensive synthesis textbook for an AI producer operating Vital and Surge XT. Cover: (1) Subtractive synthesis (oscillator waves, 12/24 dB/oct LPF/HPF/BPF/Notch/Comb filters, key-tracking, resonance self-oscillation); (2) Wavetable synthesis (frame scanning, spectral warp modes: bend, sync, formant, quantize, phase-disp); (3) FM & Phase Modulation synthesis (carrier:modulator harmonic vs inharmonic ratios `1:1, 1:2, 1:3, 1:1.414`, modulation index, envelopes on mod depth for metallic bass/plucks); (4) Additive & Physical Modeling concepts; (5) Modulation routing: ADSR envelopes, multi-stage MSEGs/LFOs, velocity/note tracking, and macro design.

### `KB-11` — Bass Sound Design Encyclopedia (Sub, Reese, Growl, Riddim, FM Donk, 808)
**Target file:** `docs/knowledge-base/KB-11-bass-sound-design-encyclopedia.md`
**Deep Research Prompt:**
> Write a step-by-step bass sound-design cookbook with exact oscillator, filter, modulation, and post-processing recipes for: (1) Clean Club Sub-Bass (pure sine/triangle, controlled 2nd/3rd harmonic saturation, glide/legato, zero-phase retrigger); (2) Reese Bass (detuned saws/unison, LPF movement, splitting sub `<120 Hz` mono from stereo mid-Reese); (3) Dubstep Growls & Yoinks (FM/wavetable + formant/notch/bandpass filter sweeps + OTT + tube/fold distortion); (4) Riddim Metallic/Comb Stabs (square/FM + comb/phaser filter + short room reverb + hard clip); (5) Bass House FM Donks & Womp Basses (high-ratio FM + snappy pitch/filter envelope); (6) Trap/Hybrid 808s (pitch-envelope transient + sustained tuned sine + asymmetric saturation).

### `KB-12` — Drum Synthesis, Layering, Tuning & Transient Engineering
**Target file:** `docs/knowledge-base/KB-12-drums-layering-and-transients.md`
**Deep Research Prompt:**
> Write an authoritative guide to electronic drum design and programming. Cover: (1) Kick anatomy (initial click `2–8 kHz` 5–15 ms, punch body `100–200 Hz` 20–50 ms, sub tail `40–70 Hz` 80–200 ms), tuning kicks to root/fifth, and shortening tails at high tempos; (2) Snare & clap engineering (200 Hz body + white/pink noise tail + pre-shifted clap transient layers, dubstep heavy snare layering at `180–250 Hz` + crisp `4–8 kHz`); (3) Hi-hats, rides, shakers, and percussion (choke groups, velocity accents, open-hat decay sculpting, HPF cleanup); (4) Drum bus processing (soft clipping transients, parallel compression, saturation, keeping drums louder than everything else cleanly).

### `KB-13` — Sampling, Resampling, Granular Synthesis & Vocal Chopping
**Target file:** `docs/knowledge-base/KB-13-sampling-resampling-and-vocal-chops.md`
**Deep Research Prompt:**
> Write a practical guide to modern sampling and resampling workflows. Cover: (1) resampling bass/synth loops to audio, slicing on transients, reversing, pitch-automating, and re-filtering for organic movement; (2) vocal chopping (selecting clean vowel syllables, pitch-snapping to scale, formant shifting, stutter/gate rhythms, de-clicking with 2–5 ms fades); (3) granular synthesis for pads, risers, and atmospheric transitions; (4) sound-designing custom risers, downlifters, white-noise sweeps, sub-drops, and pre-drop impacts.

### `KB-14` — Audio Effects, Distortion, Saturation, OTT & Time-Based FX
**Target file:** `docs/knowledge-base/KB-14-fx-distortion-ott-and-spatial.md`
**Deep Research Prompt:**
> Write a technical DSP reference on creative and corrective audio effects. Cover: (1) Distortion/saturation taxonomy (soft clipping, hard clipping, tube even harmonics, tape compression, asymmetric fuzz, wavefolding, bitcrush/downsample) and exact placement in chains; (2) Multiband upward/downward compression (OTT mechanics, why it brings out detail and noise, wet/dry parallel blending); (3) Modulation FX (chorus, flanger, phaser, Haas, frequency shifter — and keeping them off `<150 Hz`); (4) Reverb & Delay design (pre-delay math in ms from BPM, tempo-synced dotted/triplet delays, ducked/sidechained reverb sends, HPF `300–600 Hz` / LPF `6–10 kHz` on returns).

---

## Pillar 4 — DJ Blending, Mashups & Two-Song Clean Integration

### `KB-15` — Two-Song Mashup & DJ Blend Engineering (Making 2 Songs Sound Like 1 Record)
**Target file:** `docs/knowledge-base/KB-15-mixing-two-songs-cleanly-mashups.md`
**Deep Research Prompt:**
> Write the definitive engineering manual on blending two separate songs (mashups, bootlegs, live DJ edits) so they sound like a single cohesive master. Cover: (1) compatibility triage: BPM ratio limits, half-time/double-time math, Camelot harmonic alignment, and rhythmic density matching (busy vocal vs busy drop); (2) phrasing alignment: vocal pickup bars (anacrusis), aligning vocal hook downbeats to drop bar 1, and trimming instrumental bars to fit vocal structure; (3) the Single-Bass Law (never stacking two sub-bass lines, bass-swap EQ crossover at `120–180 Hz`); (4) glue techniques: matching tonal brightness, shared bus compression/saturation, unified room reverb send, and seamless transition bridges.

### `KB-16` — Vocal-Over-Drop Integration & Clarity Engineering
**Target file:** `docs/knowledge-base/KB-16-vocal-over-drop-clarity.md`
**Deep Research Prompt:**
> Write a focused engineering manual on making rap, pop, and country vocals sit cleanly on top of loud bass-music drops (`-6.5` to `-8.8 LUFS`). Cover: (1) vocal prep chain (HPF `100–160 Hz`, subtractive mud cut `250–400 Hz`, serial compression 1176-fast + LA2A-smooth, de-essing `5–8 kHz`, presence lift `2.5–4.5 kHz`, air shelf `10 kHz+`); (2) dynamic EQ / sidechain carving of the instrumental/mid-bass bus in `1–4 kHz` keyed by the vocal (`-2` to `-4 dB` fast attack/release); (3) stereo pocket management (keeping lead vocal dead-center mono while panning/widening conflicting synth layers via M/S EQ); (4) call-and-response vocal-vs-bass gating so vocal phrases land in bass pockets.

### `KB-17` — AI Stem-Separation Artifact Repair & Hybrid Remixes
**Target file:** `docs/knowledge-base/KB-17-stem-separation-artifact-repair.md`
**Deep Research Prompt:**
> Write a practical troubleshooting guide for working with AI-separated stems (BS-RoFormer, Demucs `htdemucs_ft`). Cover: (1) cataloging every common separation artifact (vocal bleed in instrumental, hi-hat/cymbal metallic "swish" in vocals, low-end ghost bleed, transient smearing on drums, stereo phase warble); (2) exact repair chains for extracted vocals (transient-safe gating/expander, dynamic EQ on `6–12 kHz` swish, subtle saturation + tight room/plate reverb to mask dry separation edges); (3) exact repair chains for extracted instrumentals/drums (re-synthesizing clean sub-bass `<100 Hz`, layering a clean transient kick/snare on top of smeared separated drums); (4) knowing when a separated stem is unusable and should be rejected.

### `KB-18` — DJ Transitions, Energy Bridges & Tempo/Genre Switching
**Target file:** `docs/knowledge-base/KB-18-dj-transitions-and-tempo-bridges.md`
**Deep Research Prompt:**
> Write a playbook on studio and live DJ transition engineering. Cover: (1) washout transitions (automated HPF sweep + rising reverb wet + delay feedback → hard cut on drop downbeat); (2) echo-out, tape-stop/vinyl-brake, and backspin transitions; (3) tempo-ramping and genre-switching bridges (e.g., `126 BPM` House → `140 BPM` Dubstep via breakdown tempo ramp, acapella bridge, or 3/4-to-4/4 rhythmic pivot); (4) pre-drop fakeouts, 1-beat/2-beat silence cuts, and vocal one-shot cues right before bar 1 of the drop.

---

## Pillar 5 — Mixing Engineering, Arrangement & Mastering

### `KB-19` — Mix Preparation, Gain Staging, Static Balance & 3D Stereo Depth
**Target file:** `docs/knowledge-base/KB-19-gain-staging-balance-and-depth.md`
**Deep Research Prompt:**
> Write a studio mixing foundations manual grounded in Mike Senior and Bobby Owsinski principles adapted for bass music. Cover: (1) gain staging & headroom targets (`-18 dBFS` RMS / `-6 dBFS` master peak before mastering); (2) static fader balance order (kick → sub → snare → bass → lead vocal → hats/perc → synths/FX) and anchor-element mixing; (3) constructing 3D depth: X-axis (LCR + strategic panning), Y-axis (frequency height `30 Hz` floor to `16 kHz` ceiling), Z-axis (front-to-back via dry/wet ratio, pre-delay, transient sharpness, and HF damping); (4) bus architecture (`DRUMS_BUS`, `BASS_BUS`, `MUSIC_BUS`, `VOCAL_BUS`, `FX_BUS`, `MASTER`).

### `KB-20` — Equalization, Compression, Sidechain & Bus Processing Mastery
**Target file:** `docs/knowledge-base/KB-20-eq-compression-and-sidechain.md`
**Deep Research Prompt:**
> Write an in-depth mixing processors manual with exact parameter tables. Cover: (1) EQ strategy (subtractive narrow-Q notch vs musical wide-Q boost, high-pass discipline per instrument group, dynamic EQ vs static EQ, M/S EQ); (2) Compression mechanics (threshold, ratio, knee, attack `0.5–30 ms` for transient preservation vs control, release timed to BPM `60000/BPM`, parallel NY compression, bus glue); (3) Sidechain ducking architectures (kick-to-sub volume shaper vs compressor, kick+snare-to-bass for half-time dubstep, lookahead, avoiding audible clicks with `2–5 ms` attack); (4) Bus saturation and clipping to shave peaks transparently before the master limiter.

### `KB-21` — Arrangement, Tension, Buildups & Drop Psychology
**Target file:** `docs/knowledge-base/KB-21-arrangement-tension-and-drops.md`
**Deep Research Prompt:**
> Write a deep arrangement and psychoacoustic tension-and-release guide. Cover: (1) why contrast creates perceived heaviness (narrowing stereo width, high-passing `<150 Hz`, and dropping volume by `1–2 dB` in the last 4–8 bars of a buildup so bar 1 of the drop explodes in full width and sub weight); (2) buildup mechanics (pitch risers, 8th→16th→32nd snare rolls, filter sweeps, vocal chops accelerating, tension chords); (3) pre-drop breath/silence gaps (`0.5` to `2` beats) and vocal tag placement; (4) keeping a 16-bar or 32-bar drop exciting (bar 5 percussion add, bar 9 switch-up/variation, second-drop double-time/half-time/genre flip).

### `KB-22` — Club & Streaming Mastering Engineering
**Target file:** `docs/knowledge-base/KB-22-club-and-streaming-mastering.md`
**Deep Research Prompt:**
> Write a Bob Katz-meets-modern-bass-music mastering manual. Cover: (1) premaster readiness checklist (`-6 dB` headroom, mono sub `<120 Hz`, clean tonal balance, no master-bus limiter); (2) mastering signal chain order (corrective EQ → subtle M/S tonal shaping → multiband glue compression → harmonic saturation / soft-clipper shaving `2–4 dB` of transient peaks → brickwall true-peak limiter at `-1.0 dBTP`); (3) achieving `-6.5` to `-8.8 LUFS` club loudness cleanly without pumping, distortion, or losing kick/snare punch (Crest Factor / PSR targets); (4) reference-track matching (Matchering + manual verification) and producing separate Club vs Streaming (`-14 LUFS`) masters.

---

## Pillar 6 — Genre-Specific Production Blueprints

### `KB-23` — Bass House Blueprint (`124–128 BPM`, Lane L1)
**Target file:** `docs/knowledge-base/KB-23-genre-bass-house.md`
**Deep Research Prompt:**
> Write an exhaustive Bass House production blueprint (`124–128 BPM`, target `-7.5 LUFS` club). Cover: (1) drum architecture (punchy 4-on-the-floor kick, crisp clap/snare on 2 & 4, offbeat open hat, 16th shaker/percussion groove); (2) bass architecture (tight mono sub + aggressive FM/wavetable mid-bass call-and-response, short staccato syncopation); (3) rap/hip-hop vocal mashup integration (matching 90–130 BPM rap flows over 126 BPM house pocket); (4) arrangement structure, reference artists/traits (Knock2, ISOxo, Habstrakt, Joyryde, Malaa, Matroda), and mix/master QA targets.

### `KB-24` — Tech House Blueprint (`124–128 BPM`, Lane L4)
**Target file:** `docs/knowledge-base/KB-24-genre-tech-house.md`
**Deep Research Prompt:**
> Write an exhaustive Tech House production blueprint (`124–128 BPM`, target `-8.8 LUFS` club). Cover: (1) minimalist 909-inspired drum groove (tight punchy kick, shuffled 16th hats, claps, rimshots, Latin/tribal percussion); (2) rolling hypnotic sub/bassline patterns (short rhythmic notes, velocity dynamics, octave jumps, low-passed analog/saw warmth); (3) vocal hook & country/pop/rap crossover integration (repetitive rhythmic vocal chops, spoken hooks, catchy pre-drop callouts); (4) arrangement & subtle tension (white-noise sweeps, snare fills, stripped breakdowns), reference traits (Fisher, John Summit, Dom Dolla, Chris Lake, Mau P), and QA targets.

### `KB-25` — Dubstep, Brostep & Tearout Blueprint (`140–150 BPM`, Lanes L2/L3)
**Target file:** `docs/knowledge-base/KB-25-genre-dubstep-and-tearout.md`
**Deep Research Prompt:**
> Write an exhaustive Dubstep / Brostep / Tearout production blueprint (`140–150 BPM` half-time, target `-6.5 LUFS` club). Cover: (1) half-time drum physics (kick on beat 1, massive layered snare on beat 3, kick+snare sidechain ducking to sub & mid-bass); (2) sub-bass `D1–G1` sweet spot + multi-layered mid-bass growls/screeches/machine-gun fills; (3) pop & rap vocal-to-drop contrast (emotional/melodic pop verse or aggressive rap verse into devastating bass drop); (4) fakeouts, sustain basses, quarter-note flow vs triplet flow, reference traits (Skrillex, Subtronics, Excision, Wooli, SVDDEN DEATH), and QA targets.

### `KB-26` — Riddim & Minimal Heavy Bass Blueprint (`140–150 BPM`)
**Target file:** `docs/knowledge-base/KB-26-genre-riddim.md`
**Deep Research Prompt:**
> Write an exhaustive Riddim production blueprint (`140–150 BPM` half-time). Cover: (1) signature minimal repetitive bass flows (quarter-note, 8th-note, and triplet wonky/square-4 stabs); (2) sound design (FM/comb/phaser/square metallic timbres, short resonant room reverb, hard clipping); (3) stark negative space around the snare (why silence between hits makes riddim hit harder); (4) double-drop DJ compatibility (why riddim tracks are engineered to be double-dropped together cleanly), reference traits, and QA targets.

### `KB-27` — Hybrid Trap, Jersey Club & Drum & Bass Blueprints (`130–174 BPM`)
**Target file:** `docs/knowledge-base/KB-27-genre-trap-jersey-dnb.md`
**Deep Research Prompt:**
> Write a multi-genre electronic blueprint covering three high-energy crossover genres: (1) Hybrid Trap (`140–150 BPM`, heavy 808 glides, brass/screech stabs, fast hi-hat rolls, rap acapella synergy); (2) Jersey Club (`135–145 BPM`, signature 5-kick triplet pattern `1 - 2 - 3 - & - 4`, bed-squeak/waterdrop percussion, rapid vocal-chop loops, viral TikTok transition energy); (3) Drum & Bass (`170–174 BPM`, kick-snare two-step breakbeat `1 - 2 - 3.5 - 4`, Reese/Neuro/Jump-Up bass, double-time rap/pop vocal flips). Include exact drum grids, sub ranges, and mixing rules for each.

### `KB-28` — Open-Format Mashups, Bootlegs & Festival Edits Blueprint
**Target file:** `docs/knowledge-base/KB-28-genre-open-format-mashups.md`
**Deep Research Prompt:**
> Write a strategic and technical blueprint for Open-Format Mashups & Festival Edits (Two Friends / Knock2 / Fisher / Crankdat style). Cover: (1) the cognitive psychology of high-contrast pairings (nostalgic pop/country/classic-rock/hip-hop vocals × modern bass drops); (2) structural templates (16-bar vocal hook → 8-bar buildup → 16-bar bass drop → 8-bar switch-up); (3) rapid genre-flip edits (e.g., sing-along pop chorus into dubstep or bass house drop); (4) live DJ-readiness vs short-form social edit versions.

---

## Pillar 7 — Short-Form Viral Engineering, Official Sounds & Rights Craft

### `KB-29` — TikTok / Reels / Shorts `0:00` Hook Engineering & Loop Psychology
**Target file:** `docs/knowledge-base/KB-29-short-form-hook-engineering.md`
**Deep Research Prompt:**
> Write a data-driven guide to engineering short-form music clips (`15–30 s`) for TikTok, Instagram Reels, and YouTube Shorts. Cover: (1) the `0:00–0:03` scroll-stop imperative (front-loading the hook or 1-second tension cue, eliminating slow DJ intros); (2) seamless audio looping (matching end-of-clip harmony/rhythm back to `0:00` for replay-rate multipliers); (3) visual-to-audio sync (`action_ms` drop alignment with scene cuts/reveals, kinetic caption pacing); (4) designing "creator-usable" audio moments (fill-in-the-blank lulls, transformation drops, transition hits) that drive saves, shares, and sound reuse.

### `KB-30` — Smartphone, AirPods & Small-Speaker Translation Engineering
**Target file:** `docs/knowledge-base/KB-30-phone-and-airpods-translation.md`
**Deep Research Prompt:**
> Write a practical psychoacoustic guide to making heavy bass music sound huge on tiny speakers (iPhone/Android speakers, AirPods, laptop speakers) without ruining club PA translation. Cover: (1) the missing-fundamental psychoacoustic effect (generating controlled 2nd/3rd harmonics in `100–250 Hz` so a `45 Hz` sub is perceived on a speaker that rolls off at `150 Hz`); (2) midrange saturation/clipping for vocal and bass-growl intelligibility; (3) mono phone-speaker phase checks and avoiding thin/hollow drop collapse; (4) platform loudness normalization behavior on TikTok/IG/YouTube Shorts.

### `KB-31` — Official Sound Edits (`62–90 s`) & Sonic Branding Strategy
**Target file:** `docs/knowledge-base/KB-31-official-sounds-and-branding.md`
**Deep Research Prompt:**
> Write an operational guide to crafting `62–90 s` Official Sound Edits distributed for TikTok/Instagram social audio libraries. Cover: (1) why `62–90 s` with an instant `0:00` hook and multiple usable 15–30 s segments maximizes creator adoption; (2) sonic branding & producer tags (subtle, memorable pre-drop tags that build brand recall without annoying listeners); (3) structuring a multi-section sound edit (Hook A at 0:00, Drop 1 at 0:15, Breakdown/Switch at 0:45, Drop 2 at 0:55) so different creators can clip different sections; (4) metadata, naming, and catalog hygiene for DistroKid TikTok/IG-only releases.

### `KB-32` — Music Copyright, Stem Clearance & Platform Content-ID Reality
**Target file:** `docs/knowledge-base/KB-32-copyright-clearance-and-content-id.md`
**Deep Research Prompt:**
> Write an accurate, practical reference on music copyright, sampling, and social-platform automated enforcement for remix/mashup/electronic producers. Cover: (1) master recording rights vs composition/publishing rights; (2) how TikTok, Instagram, and YouTube Content ID acoustic fingerprinting works (and what triggers silent mutes vs takedowns vs strikes); (3) strict separation between research/bootleg/DJ-set mashups (Gear 1) vs 100% cleared/original commercial releases & Official Sounds (Gear 2); (4) licensing open-source/royalty-free sample packs (`CC0`, Splice/royalty-free terms, `samples/LICENCES.csv` provenance tracking).
