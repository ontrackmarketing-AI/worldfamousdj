# World Famous DJ (WFDJ) — Foundational Music Theory & Sound Knowledge Base
## Curriculum Review Brief (Non-Genre-Specific Foundations)

**Prepared for:** Music-Degree Subject-Matter Review
**Purpose:** We are building a foundational knowledge base so an AI music-production system understands music and sound from first principles — the way a trained music student and audio engineer does — *before* applying any genre-specific styles.
**Scope of this document:** Pure, genre-agnostic fundamentals of sound physics, psychoacoustics, music theory, harmony, rhythm, form, synthesis, mixing/blending, and mastering. *(Genre-specific playbooks and software manuals are maintained separately.)*
**Ask for the reviewer:** Please scan the syllabus below and flag **(1) any foundational music-theory, ear-training, or acoustic concepts that are missing**, **(2) anything mischaracterized or oversimplified**, and **(3) any critical "rules of thumb" every trained musician knows that an AI would otherwise get wrong.**

---

## 1. Sound Physics, Acoustics & Psychoacoustics

To make sound decisions rather than guess, the system needs a rigorous physical and perceptual model of audio:

- **Waveforms, Harmonics & Timbre**
  - Periodic waveforms (sine, triangle, sawtooth, square/pulse) and aperiodic noise (white, pink, brown).
  - The **harmonic overtone series** (even vs. odd harmonics, harmonic roll-off rates, inharmonic partials) and how spectral content + attack transient + amplitude envelope define timbre.
  - Digital audio foundations: Nyquist–Shannon sampling (`44.1 / 48 / 96 kHz`), aliasing in nonlinear processing, bit depth (`16 / 24 / 32-bit float`), quantization noise, dither, and decibel scales (`dBFS`, `dBTP`, `dBu`, `dBSPL`, `LUFS`).
- **Audible Frequency Spectrum (`20 Hz – 20 kHz`) & Auditory Masking**
  - Functional spectral zones: Infrasonic (`<20 Hz`), Sub-Bass (`20–60 Hz`), Bass (`60–150 Hz`), Low-Mids/Mud (`150–400 Hz`), Body/Boxiness (`400–800 Hz`), Midrange (`800 Hz–2 kHz`), Presence/Intelligibility (`2–5 kHz`), Brilliance/Sibilance (`5–10 kHz`), and Air (`10–20 kHz`).
  - **Simultaneous masking**, upward spread of masking (low frequencies masking higher ones), temporal masking, and **Bark / ERB critical bands**.
  - **Fletcher–Munson (ISO 226) equal-loudness contours** — why perceived bass and treble balance shifts dramatically with playback volume.
  - The **missing-fundamental effect** (how upper harmonics allow small speakers to imply a low fundamental pitch).
- **Phase, Polarity, Stereo Field & Mono Compatibility**
  - Phase vs. polarity; constructive and destructive interference; comb filtering (`f = 1 / 2Δt`).
  - Minimum-phase vs. linear-phase EQ trade-offs (phase shift vs. pre-ringing).
  - Mid/Side (`M = (L+R)/2`, `S = (L−R)/2`), phase correlation (`+1` to `−1`), Haas precedence effect, and why low frequencies (`<120–150 Hz`) must remain phase-coherent and mono-compatible.
- **Loudness, Dynamics & Translation**
  - ITU-R BS.1770 / EBU R128 loudness metrics: Integrated, Short-Term (3 s), and Momentary (400 ms) LUFS, Loudness Range (LRA), True Peak (`dBTP`), RMS, and Crest Factor / Peak-to-Short-Term Ratio (PSR).
  - Acoustic translation across playback environments (large PA systems, studio monitors, headphones, car cabins, and smartphone speakers).

---

## 2. Music Theory, Harmony, Rhythm & Musical Form

This pillar translates conservatory music theory into explicit rules and harmonic/rhythmic reasoning the AI can verify mathematically:

- **Pitch, Intervals, Scales & Modes**
  - Equal temperament (`A4 = 440 Hz`), MIDI note-to-frequency mapping, and **low-interval limits** (why close-voiced intervals sound muddy below ~`C3 / 130 Hz`, and physical sub-bass pitch floors around `C#1–G1`).
  - Interval consonance/dissonance and emotional tension profiles (minor 2nd, tritone, minor/major 3rd, perfect 4th/5th, minor/major 6th, minor/major 7th).
  - Core scales and modes: Major (Ionian), Natural Minor (Aeolian), Harmonic Minor, Melodic Minor, Dorian, Phrygian, Lydian, Mixolydian, Locrian, Pentatonic (major/minor), and chromatic passing tones.
- **Chords, Voicings, Voice Leading & Functional Harmony**
  - Triads, suspended chords (`sus2`/`sus4`), power chords, seventh/extended chords (`7, 9, 11, 13`), alterations, inversions, and slash chords.
  - **Functional harmony:** Tonic, Subdominant, and Dominant roles; cadences (authentic, plagal, half, deceptive); secondary dominants, borrowed chords (modal interchange), and chromatic mediants.
  - **Voice leading:** Smooth contrary/oblique motion, common-tone retention, avoiding unintended parallel-register clashes, and locking the bass register cleanly to chord roots or deliberate pedal tones.
  - Harmonizing an existing melody or vocal line without introducing harmonic clashes against implied chord tones.
- **Key Relationships, Modulation & Harmonic Mixing**
  - Circle of Fifths and its 24-key DJ/producer representation (Camelot Wheel): relative major/minor (`A↔B`), dominant/subdominant (`±1`), whole-step energy lifts (`+2`), and modal pivots.
  - Transposition & pitch-shifting boundaries: formant preservation vs. timbral artifacts, and safe semitone limits for vocals vs. harmonic instruments.
- **Rhythm, Meter, Subdivisions & Groove**
  - Time signatures, pulse, meter, accent hierarchy (strong vs. weak beats), and subdivisions (quarter, 8th, 16th, 32nd, triplets, dotted values).
  - Half-time vs. double-time rhythmic feel; syncopation, anticipation, polyrhythms (`3:4`, `3:2`), and rhythmic density balance.
  - **Groove & micro-timing:** Swing percentages, rushing/dragging individual voices by `5–20 ms` for pocket, ghost notes, and velocity dynamics.
- **Form, Phrasing, Motifs & Musical Narrative**
  - Phrase symmetry (4-, 8-, 16-, and 32-bar periods), anacrusis (pickup phrases), downbeat anchors, and turnaround fills.
  - Motif economy & development: repetition, sequence, variation, inversion, rhythmic diminution/augmentation, and **call-and-response** phrasing (`A–A–A–B`, `A–B–A–C`).
  - Macro-form & **tension-and-release psychology:** Contrast in register, density, dynamics, stereo width, and harmonic dissonance leading into structural resolutions.

---

## 3. Sound Generation, Synthesis, Drums & Vocals (Timbral Craft)

How instruments and electronic voices are constructed and combined so they occupy distinct sonic roles:

- **Synthesis Foundations**
  - Subtractive, Wavetable, Frequency/Phase Modulation (FM/PM), Additive, and Granular synthesis principles.
  - Signal chain fundamentals: oscillators, filter slopes & topologies (LPF, HPF, BPF, Notch, Comb) with resonance/key-tracking, ADSR/multi-stage envelopes, LFOs, and modulation routing.
- **Percussion & Transient Architecture**
  - Anatomy of percussive hits (initial transient/click, pitched body, decay tail); tuning pitched percussion (e.g., kicks/toms) to the song's key or fifth; transient layering without phase cancellation; hi-hat choke groups and dynamic velocity shading.
- **Sampling, Resampling & Vocal Acoustics**
  - Time-stretching vs. pitch-shifting trade-offs, zero-crossing/fade-in/out de-clicking (`2–5 ms`), formant acoustics of the human voice (vowel formants, consonant transients `2–5 kHz`, sibilance `5–8 kHz`, proximity effect `<200 Hz`).
- **Effects Processing Taxonomy**
  - Nonlinear harmonic generation (soft/hard clipping, tube/tape saturation, wavefolding) vs. linear filtering.
  - Time-based space: pre-delay math synced to tempo, early reflections vs. diffuse reverb tails, delay feedback/filtering, and keeping low frequencies out of spatial returns.

---

## 4. Audio Engineering: Mixing, Blending Two Sources & Mastering

Practical studio craft for making multiple instruments — or two separate recordings — sound cohesive, clean, and balanced:

- **Mix Architecture, Gain Staging & 3D Space**
  - Headroom management, bus grouping (drums, bass, harmony/music, lead vocals, FX), and static fader balancing before heavy processing.
  - **3D mix mapping:** Horizontal panning (LCR & stereo balance), vertical frequency stacking (bass floor to air ceiling), and front-to-back depth (transient sharpness, dry/wet ratio, pre-delay, high-frequency air absorption).
- **Corrective & Musical Mixing Tools**
  - **EQ:** Subtractive resonance/mud cleanup vs. broad musical tone shaping, high-pass discipline, dynamic EQ, and Mid/Side EQ.
  - **Dynamics:** Downward compression (threshold, ratio, knee, attack/release timed to groove), parallel compression, upward/multiband compression, transient shaping, and sidechain ducking for rhythmic clarity.
- **Blending Two Separate Songs Cleanly (Mashup & Arrangement Integration)**
  - Compatibility triage: key/mode alignment, tempo/half-time alignment, and rhythmic density (avoiding competing busy elements).
  - **Single-Bass Discipline:** Never stacking two competing sub-bass fundamentals; clean low-end crossover/swap.
  - **Vocal-Over-Instrumental Clarity:** Carving a dynamic pocket (`1–4 kHz`) in the backing arrangement keyed to the vocal, keeping the lead vocal centered while widening conflicting mid-range layers, and placing both sources in a shared subtle reverb/bus glue so they feel recorded in the same room.
  - Recognizing and mitigating stem-separation artifacts (bleed, transient smearing, high-frequency phase warble).
- **Mastering Principles**
  - Premaster readiness (headroom, tonal balance, mono low end, dynamic headroom).
  - Mastering chain order: corrective EQ → subtle tonal/M-S balance → bus glue → controlled peak shaving/clipping → true-peak brickwall limiting (`-1.0 dBTP`).
  - Reference-track comparison and loudness-matched A/B evaluation (compensating for the "louder sounds better" perceptual bias).

---

## 5. Reviewer Feedback Checklist (For Music-Degree Review)

When reviewing this curriculum, we would especially value your notes on:

1. **Missing Music Theory / Conservatory Fundamentals:** Are there core concepts from Music Theory I–IV, Ear Training, Counterpoint, Orchestration/Arranging, or Form & Analysis that are absent or under-specified?
2. **Voice Leading, Counterpoint & Melodic Clashes:** What specific rules should an AI enforce when layering an independent melody/vocal over a bassline or chord progression (e.g., avoiding minor-9th clashes, guide-tone alignment, rhythmic counter-melody)?
3. **Acoustics & Orchestration Blind Spots:** Are there register/tessitura, instrumental masking, or acoustic-balance principles from classical/jazz arranging that transfer directly to modern production?
4. **Terminology or Precision Fixes:** Anything above that is imprecise, conflated, or could mislead an AI if taken literally?
5. **Top 3–5 "Must-Know" Concepts:** If you could force an AI music student to master only five non-obvious concepts from your degree before touching a DAW, what would they be?
