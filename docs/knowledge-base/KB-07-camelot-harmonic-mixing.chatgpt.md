# Technical Guide to Harmonic Mixing and Pitch Shifting for DJ and Production Workflows

## Camelot Wheel Reference, Pitch Classes, Frequencies, and MIDI Coordinates

The Camelot Wheel is a DJ-oriented relabeling of the 12 major and 12 minor keys. In the current Mixed In Key convention, **A = minor**, **B = major**, the number 1–12 identifies a position around the circle of fifths, and the same-number A/B pair is a **relative minor/major pair**, not a parallel major/minor pair. Thus 8A = A minor and 8B = C major: both use the same seven pitch classes but have different tonics. One Camelot-number step is **not one semitone**. For example, 8A→9A is A minor→E minor, whose tonic rises by a perfect fifth, or 7 chromatic semitones modulo 12. Mixed In Key explicitly warns that Camelot numbers are wheel positions rather than semitone units. ([Interactive Camelot Wheel: Compatible Keys](https://mixedinkey.com/camelot-wheel/0/), [Interactive Camelot Wheel](https://mixedinkey.com/camelot-wheel/))

For quantitative work, use 12-tone equal temperament unless the source material is intentionally microtonal. With A4 = 440 Hz and MIDI note 69 = A4, frequency is

\[
f(n)=440\cdot2^{(n-69)/12}\ \mathrm{Hz}.
\]

MIDI middle C is note 60; octave labels can differ among software, so **MIDI note number is the unambiguous coordinate**. The table below uses scientific pitch notation, where MIDI 60 = C4. ([MIDI/Frequency Conversion](https://caml.music.mcgill.ca/~gary/307/week1/node11.html), [MIDI Octave and Note Numbering Standard](https://midi.org/community/midi-specifications/midi-octave-and-note-numbering-standard))

| Camelot | Musical key | Relative pair | Example tonic MIDI note | Tonic frequency |
|---|---|---|---:|---:|
| 1A | G♯ minor / A♭ minor | 1B B major | G♯2 = 44 | 103.83 Hz |
| 1B | B major | 1A G♯ minor | B2 = 47 | 123.47 Hz |
| 2A | D♯ minor / E♭ minor | 2B F♯ major | D♯2 = 39 | 77.78 Hz |
| 2B | F♯ major / G♭ major | 2A D♯ minor | F♯2 = 42 | 92.50 Hz |
| 3A | A♯ minor / B♭ minor | 3B D♭ major | A♯2 = 46 | 116.54 Hz |
| 3B | D♭ major / C♯ major | 3A B♭ minor | C♯2 = 37 | 69.30 Hz |
| 4A | F minor | 4B A♭ major | F2 = 41 | 87.31 Hz |
| 4B | A♭ major / G♯ major | 4A F minor | A♭2 = 44 | 103.83 Hz |
| 5A | C minor | 5B E♭ major | C2 = 36 | 65.41 Hz |
| 5B | E♭ major | 5A C minor | E♭2 = 39 | 77.78 Hz |
| 6A | G minor | 6B B♭ major | G2 = 43 | 98.00 Hz |
| 6B | B♭ major | 6A G minor | B♭2 = 46 | 116.54 Hz |
| 7A | D minor | 7B F major | D2 = 38 | 73.42 Hz |
| 7B | F major | 7A D minor | F2 = 41 | 87.31 Hz |
| 8A | A minor | 8B C major | A2 = 45 | 110.00 Hz |
| 8B | C major | 8A A minor | C2 = 36 | 65.41 Hz |
| 9A | E minor | 9B G major | E2 = 40 | 82.41 Hz |
| 9B | G major | 9A E minor | G2 = 43 | 98.00 Hz |
| 10A | B minor | 10B D major | B2 = 47 | 123.47 Hz |
| 10B | D major | 10A B minor | D2 = 38 | 73.42 Hz |
| 11A | F♯ minor | 11B A major | F♯2 = 42 | 92.50 Hz |
| 11B | A major | 11A F♯ minor | A2 = 45 | 110.00 Hz |
| 12A | C♯ minor / D♭ minor | 12B E major | C♯2 = 37 | 69.30 Hz |
| 12B | E major | 12A C♯ minor | E2 = 40 | 82.41 Hz |

The key-name mapping above follows Mixed In Key’s current official Camelot table. Enharmonic spellings such as C♯/D♭ represent the same equal-tempered pitch class but can imply different theoretical spellings of scale degrees. ([Interactive Camelot Wheel](https://mixedinkey.com/camelot-wheel/))

**Physics/theory why.** Adjacent same-mode Camelot keys are adjacent on the circle of fifths. Diatonic scales a fifth apart share six of seven pitch classes; relative major/minor pairs share all seven. That high pitch-class overlap reduces, but does not eliminate, opportunities for simultaneous melodic dissonance. Actual compatibility still depends on chord voicing, bass notes, chromatic tones, melody, tuning, and which sections overlap. Mixed In Key therefore describes the wheel as a shortlist rather than a guarantee. ([Interactive Camelot Wheel](https://mixedinkey.com/camelot-wheel/0/), [How to Use the Camelot Wheel for Harmonic Mixing](https://mixedinkey.com/workflows/how-to-use-the-camelot-wheel/))

**Procedure and parameter ranges.** Analyze the track, verify the detected tonic by ear or instrument, and inspect any breakdown/drop that may imply a different key. For a bass sanity check, identify tonic and dominant fundamentals in approximately **30–150 Hz** and their harmonics through roughly **150–600 Hz**. Compare notes by MIDI number rather than octave label. For rendered tests, level-match candidate transitions within about **±1 LU short-term** before judging harmony; louder material is otherwise easily preferred for non-harmonic reasons. Treat ±1 LU as a suggested audition target rather than a standard. For output safety, a finished file intended for conventional distribution can be checked against **−1 dBTP maximum true peak**; EBU R128 uses −23 LUFS programme loudness and −1 dBTP for broadcast masters, although −23 LUFS is not a DJ-mastering target. ([EBU R128: Loudness Normalisation and Permitted Maximum Level of Audio Signals](https://tech.ebu.ch/publications/r128/), [EBU R128-2014 PDF](https://tech.ebu.ch/files/live/sites/tech/files/shared/r/r128-2014.pdf#page=4))

**Failure diagnosis.** If two nominally compatible tracks still sound wrong, solo the overlap and listen separately below **150 Hz**, at **150 Hz–2 kHz**, and above **2 kHz**. A low-frequency conflict usually indicates incompatible bass notes or simultaneous kick/bass fundamentals rather than failure of Camelot theory. A clash centered around sustained vocals, pads, or leads indicates chord/melody incompatibility despite scale overlap. A track that alternates tonal centers should be tagged by the section actually used for the transition, not merely by its global key estimate.

## Guaranteed Relationships Versus Conditional Creative Transitions

There are only a few Camelot moves that should be treated as **first-line harmonic candidates**: same key, same-letter ±1, and same-number A↔B. Current Mixed In Key documentation explicitly separates these from more dramatic “advanced” moves such as +2, −5, and −3. Even the first-line moves are not mathematically guaranteed to sound good because overlapping chords can still form undesirable interval structures; “guaranteed” here therefore means a guaranteed scale relationship, not a guaranteed perceptual result. ([Interactive Camelot Wheel](https://mixedinkey.com/camelot-wheel/0/), [Interactive Camelot Wheel: Compatible Keys](https://mixedinkey.com/camelot-wheel/))

| Move | Camelot rule | Pitch-class relationship | Shared diatonic pitch classes | Classification |
|---|---|---|---:|---|
| Same key | Nα → Nα | identical tonic/mode | 7/7 | strongest default |
| Adjacent clockwise | Nα → N+1 α | tonic +7 st modulo 12 | 6/7 | strong default |
| Adjacent counter-clockwise | Nα → N−1 α | tonic −7 st / +5 st | 6/7 | strong default |
| Relative mode | NA ↔ NB | different tonic, same scale | 7/7 | strong default |
| Current “Energy Boost” | Nα → N+2 α | tonic +2 st modulo 12 | 5/7 | conditional |
| Correct diagonal | NA → N−1 B; NB → N+1 A | closely related scale/chord | typically 6/7 | conditional |
| Parallel/mood flip | NA → N+3 B; NB → N−3 A | same tonic, mode changes | 4/7 diatonic notes | strongly conditional |
| Jaws / chromatic lift | Nα → N−5 α = N+7 α | tonic +1 st | distant keys | effect/cut, not blend default |

Here α means retain A or B and all wheel arithmetic wraps 12→1. Mixed In Key’s documented diagonal is directional: **B→A: add 1**, for example 8B C major→9A E minor; **A→B: subtract 1**, for example 8A A minor→7B F major. The opposite diagonals contain less favorable scale/chord relationships and should not be conflated with the documented diagonal technique. ([Use Advanced Harmonic Mixing Techniques](https://mixedinkey.com/Book/Use-Advanced-Harmonic-Mixing-Techniques/))

The important terminology ambiguity concerns “energy boost.” Current Mixed In Key material defines **Energy Boost = +2 Camelot positions, same letter**, e.g. 8A A minor→10A B minor. Because each clockwise wheel step advances a fifth, two steps advance 14 semitones, which is **+2 semitones modulo the octave**: a whole-tone tonic lift. ([Change DJ Set Energy With the Camelot Wheel](https://mixedinkey.com/workflows/change-energy-with-camelot-wheel/), [Energy Boost Mixing Tutorial](https://mixedinkey.com/harmonic-mixing-guide/energy-boost-dj-mixing-tutorial/)) Older Mixed In Key educational material used “energy-boosting” more broadly for chromatic upward modulation by one or two semitones and explicitly said that **adding seven Camelot numbers produces a +1-semitone tonic change**. Mixed In Key’s present checklist also labels a +7-keycode relationship “Jaws,” while its current wheel expresses the same modular move as **−5**. Therefore:

\[
+2\ \mathrm{Camelot}=+2\ \mathrm{chromatic\ semitones},
\]

whereas

\[
+7\ \mathrm{Camelot}\equiv-5\ \mathrm{Camelot}=+1\ \mathrm{chromatic\ semitone}.
\]

A phrase such as “+7 semitone mix” is therefore ambiguous and should not be used. Specify **“+7 Camelot positions / +1 semitone tonic lift”** or **“+2 Camelot positions / +2-semitone whole-tone lift.”** ([Use Advanced Harmonic Mixing Techniques](https://mixedinkey.com/book/use-advanced-harmonic-mixing-techniques/), [DJs Checklist](https://mixedinkey.com/djs-checklist/))

**Physics/theory why.** The +2 move changes two notes of a seven-note major/minor collection rather than one, so a sustained melodic overlap has more opportunities for semitone or tritone conflicts than ±1. The parallel major/minor “mood flip” retains the tonic but changes the third, sixth, and seventh scale degrees—for example A minor→A major changes C→C♯, F→F♯, and G→G♯—so it is a tonal-color effect rather than a conventional compatible-scale blend. The documented diagonal sits between those extremes because its scales differ by only one pitch in the favored direction. ([Use Advanced Harmonic Mixing Techniques](https://mixedinkey.com/Book/Use-Advanced-Harmonic-Mixing-Techniques/), [Harmonic Mixing Guide: Camelot Key Chart for All 24 Keys](https://www.digtracks.com/guide/harmonic-mixing?locale=en))

**Exact procedure.** For same-key, relative, or ±1 transitions, begin the incoming track on a phrase-aligned downbeat and audition **16 or 32 bars** of overlap. Serato explicitly notes that beatgrids facilitate alignment of 16- or 32-bar musical structures; Algoriddim’s Phrase Sync gives the concrete example of bar 9 of a 16-bar outro aligning with bar 9 of a 16-bar intro. ([Introduction to Beatgrids](https://support.serato.com/hc/en-us/articles/202523390-Introduction-to-Beatgrids), [Phrase Sync](https://help.algoriddim.com/user-manual/djay-pro-windows/mixing/song-sections/phrase-sync)) At 120 BPM in 4/4, one beat = 500 ms, one bar = 2.000 s, 16 bars = 32.0 s, and 32 bars = 64.0 s. At 128 BPM those durations are 468.75 ms, 1.875 s, 30.0 s, and 60.0 s respectively. For +2, diagonal, parallel, or chromatic-lift effects, start with **4–8 bars** of pitched overlap rather than 16–32; this is a suggested test protocol, not a universal musical rule.

**Failure diagnosis.** If an advanced move sounds good during drums but fails when the vocal enters, the transition was conditionally successful rather than globally compatible. Mark the exact cue-point window. If dissonance appears only when basses coexist, shorten the bass overlap to **0–1 bar** or hand off the low band independently. If a +1 Camelot move sounds like a semitone modulation, the wheel-number/pitch-class distinction has been misunderstood.

## Complete Transition Matrix for All Twenty-Four Camelot Keys

The following matrix applies the verified rules to every Camelot code. “Adj.” gives the standard same-letter ±1 candidates. “Rel.” is the same-number relative major/minor. “+2” is the current Mixed In Key Energy Boost. “Diag.” is the favored directional diagonal from Mixed In Key: A→previous-number B, B→next-number A. “Mood” means the **parallel key with the same tonic**, which requires A→B +3 or B→A −3. “+1 st” is the chromatic tonic lift obtained by **+7/−5 wheel positions**, currently associated with the Jaws-type advanced move rather than a standard long-blend relationship. ([Use Advanced Harmonic Mixing Techniques](https://mixedinkey.com/Book/Use-Advanced-Harmonic-Mixing-Techniques/), [Interactive Camelot Wheel](https://mixedinkey.com/camelot-wheel/0/), [Change DJ Set Energy With the Camelot Wheel](https://mixedinkey.com/workflows/change-energy-with-camelot-wheel/))

| From | Same | Adjacent −1 / +1 | Relative | +2 Energy Boost | Favored diagonal | Parallel “mood flip” | +7/−5 wheel = +1 st |
|---|---|---|---|---|---|---|---|
| 1A G♯m | 1A | 12A / 2A | 1B B | 3A B♭m | 12B E | 4B A♭ | 8A Am |
| 1B B | 1B | 12B / 2B | 1A G♯m | 3B D♭ | 2A E♭m | 10A Bm | 8B C |
| 2A E♭m | 2A | 1A / 3A | 2B F♯ | 4A Fm | 1B B | 5B E♭ | 9A Em |
| 2B F♯ | 2B | 1B / 3B | 2A E♭m | 4B A♭ | 3A B♭m | 11A F♯m | 9B G |
| 3A B♭m | 3A | 2A / 4A | 3B D♭ | 5A Cm | 2B F♯ | 6B B♭ | 10A Bm |
| 3B D♭ | 3B | 2B / 4B | 3A B♭m | 5B E♭ | 4A Fm | 12A C♯m | 10B D |
| 4A Fm | 4A | 3A / 5A | 4B A♭ | 6A Gm | 3B D♭ | 7B F | 11A F♯m |
| 4B A♭ | 4B | 3B / 5B | 4A Fm | 6B B♭ | 5A Cm | 1A G♯m | 11B A |
| 5A Cm | 5A | 4A / 6A | 5B E♭ | 7A Dm | 4B A♭ | 8B C | 12A C♯m |
| 5B E♭ | 5B | 4B / 6B | 5A Cm | 7B F | 6A Gm | 2A E♭m | 12B E |
| 6A Gm | 6A | 5A / 7A | 6B B♭ | 8A Am | 5B E♭ | 9B G | 1A G♯m |
| 6B B♭ | 6B | 5B / 7B | 6A Gm | 8B C | 7A Dm | 3A B♭m | 1B B |
| 7A Dm | 7A | 6A / 8A | 7B F | 9A Em | 6B B♭ | 10B D | 2A E♭m |
| 7B F | 7B | 6B / 8B | 7A Dm | 9B G | 8A Am | 4A Fm | 2B F♯ |
| 8A Am | 8A | 7A / 9A | 8B C | 10A Bm | 7B F | 11B A | 3A B♭m |
| 8B C | 8B | 7B / 9B | 8A Am | 10B D | 9A Em | 5A Cm | 3B D♭ |
| 9A Em | 9A | 8A / 10A | 9B G | 11A F♯m | 8B C | 12B E | 4A Fm |
| 9B G | 9B | 8B / 10B | 9A Em | 11B A | 10A Bm | 6A Gm | 4B A♭ |
| 10A Bm | 10A | 9A / 11A | 10B D | 12A C♯m | 9B G | 1B B | 5A Cm |
| 10B D | 10B | 9B / 11B | 10A Bm | 12B E | 11A F♯m | 7A Dm | 5B E♭ |
| 11A F♯m | 11A | 10A / 12A | 11B A | 1A G♯m | 10B D | 2B F♯ | 6A Gm |
| 11B A | 11B | 10B / 12B | 11A F♯m | 1B B | 12A C♯m | 8A Am | 6B B♭ |
| 12A C♯m | 12A | 11A / 1A | 12B E | 2A E♭m | 11B A | 3B D♭ | 7A Dm |
| 12B E | 12B | 11B / 1B | 12A C♯m | 2B F♯ | 1A G♯m | 9A Em | 7B F |

The table is exhaustive for the requested transition families, but its columns do **not** have equal status. Same, relative, and adjacent relationships are first-line harmonic candidates. The +2 column is a deliberate modulation that Mixed In Key itself says is less closely related and should be auditioned. The diagonal is a documented advanced relationship. Parallel major/minor changes three scale degrees and should usually be executed as a phrase change, bass swap, breakdown, or short melodic handoff. The +1-semitone column is the most chromatically dramatic and is better understood as a modulation/effect than ordinary harmonic mixing. ([Use Advanced Harmonic Mixing Techniques](https://mixedinkey.com/Book/Use-Advanced-Harmonic-Mixing-Techniques/), [Harmonic Mixing Explained: Keys & Camelot Notation](https://mixedinkey.com/wiki/harmonic-mixing-explained-everything-you-need-to-know/))

**Step-by-step use.** First choose the source row. Second decide whether the goal is continuity, mode change, or explicit modulation. For continuity, search Same/Adjacent/Relative first. Third align the downbeats and phrases; most steady electronic dance music uses four beats per bar, and DJ applications explicitly support bar- and phrase-level synchronization. ([BPM and Beat Sync](https://help.algoriddim.com/user-manual/djay-pro-mac/dj-tools/beatgrids-bpm-sync/sync), [Beatgrids](https://help.algoriddim.com/user-manual/djay-android/dj-tools/beatgrids-bpm-sync/beatgrids)) Fourth, audition the **exact performance window** rather than two arbitrary full-track excerpts. Fifth, separately audition bass coexistence, lead/vocal coexistence, and the drop handoff.

A robust frequency-domain handoff for two harmonically related dance tracks is to avoid sustaining both low-frequency arrangements simultaneously. As a **suggested engineering starting point**, exchange the bass region around **70–120 Hz** using a 12–24 dB/oct high-pass or low-shelf transition over **1–4 bars**; retain kick attack and upper bass harmonics if they remain compatible. This is not part of Camelot theory and should be tuned to the tracks. If both kicks peak around 50–80 Hz and both bass fundamentals occupy 40–120 Hz, a full-band crossfade can add several dB of low-frequency energy even before any harmonic conflict is considered. Peak and loudness metering should therefore accompany harmonic auditioning; true-peak metering is specifically intended to reveal possible inter-sample overload. ([AES Loudness Project: Learn More](https://aes.org/resources/audio-topics/loudness-project/learn-more/))

For level control, assume that two fully coherent, equal-amplitude signals can theoretically sum by **+6.02 dB in peak amplitude**; less-correlated musical signals often sum less predictably. A useful test workflow is therefore to leave approximately **6 dB peak headroom per deck/bus before a full-overlap audition**, then trim after measuring the real sum. That is an engineering precaution, not a distribution standard. Keep short-term loudness difference between candidates roughly **≤1 LU** during A/B comparison. For a dense club render, a crest factor test band of approximately **6–12 dB** can be used as a diagnostic target; it is not a universally correct mastering specification. AES defines crest factor as the peak-to-RMS ratio and emphasizes that it constrains achievable level rather than prescribing one correct value. ([AES Pro Audio Reference](https://aes.org/resources/par/))

**Failure modes.** A correct Camelot transition may fail because one track uses non-diatonic chords, because the key detector tagged the relative key rather than the perceived tonic, because a bass pedal conflicts with the incoming chord, or because the track modulates internally. A transition that sounds acceptable at −20 dB monitoring but harsh when loud may involve dense midrange beating rather than a theoretical key error. Diagnose by reducing the overlap to 1–2 bars: if the problem disappears, the relationship is probably usable as a handoff but not as a long blend.

## Pitch-Shifting Physics and Algorithm Families

Pitch shifting without changing duration requires breaking the natural link between playback rate and pitch. Ordinary resampling by a factor \(r\) multiplies every frequency by \(r\) but divides duration by the same factor. A modern pitch shifter compensates that duration change using time-scale modification. Both zplane élastique Pro and Rubber Band document this basic architecture: resampling is combined with a time-stretch engine so that the final signal returns to its original duration at the new pitch. ([Élastique Pro 3.3.7 SDK Documentation](https://licensing.zplane.de/uploads/SDK/ELASTIQUE-PRO/V3/manual/elastique_pro_v3_sdk_documentation.pdf#page=7), [Rubber Band Technical Notes](https://www.breakfastquay.com/rubberband/technical.html))

For \(s\) semitones,

\[
r=2^{s/12}.
\]

Exact useful ratios are:

| Shift | Frequency ratio | Example A4 |
|---:|---:|---:|
| −3 st | 0.840896 | 369.99 Hz |
| −2 st | 0.890899 | 392.00 Hz |
| −1 st | 0.943874 | 415.30 Hz |
| 0 | 1.000000 | 440.00 Hz |
| +1 st | 1.059463 | 466.16 Hz |
| +2 st | 1.122462 | 493.88 Hz |
| +3 st | 1.189207 | 523.25 Hz |
| +7 st | 1.498307 | 659.26 Hz |
| +12 st | 2.000000 | 880.00 Hz |

Do not confuse the +7-semitone line in this table with **+7 Camelot numbers**. +7 musical semitones is a perfect fifth; +7 Camelot positions, because Camelot itself advances in fifths, produces a net tonic movement of only +1 chromatic semitone modulo 12.

The classic frequency-domain implementation is the **phase vocoder**. Audio is segmented into overlapping short-time Fourier transform frames; spectral magnitudes and phases are manipulated; phase propagation reconstructs an output at a different temporal scale. Basic phase vocoders preserve horizontal sinusoidal continuity but can destroy vertical phase relationships among frequency bins, producing “phasiness,” loss of presence, and transient smearing. Reviews report analysis windows on the order of **~100 ms** as common for obtaining adequate frequency resolution, although modern commercial algorithms use adaptive and proprietary strategies rather than one fixed window. ([A Review of Time-Scale Modification of Music Signals](https://www.mdpi.com/2076-3417/6/2/57))

Rubber Band’s documented R2 engine is a block-based phase vocoder augmented with **percussive transient phase resets, adaptive stretch ratios, and phase “lamination” intended to improve vertical phase coherence**. Its developers recommend the finer engine and channels-together processing when CPU permits; for fixed high-quality pitch changes they recommend the high-quality pitch mode, and for dynamically varying pitch they recommend high-consistency mode. ([Rubber Band Technical Notes](https://www.breakfastquay.com/rubberband/technical.html), [Rubber Band Integration Recommendations](https://www.breakfastquay.com/rubberband/integration.html)) zplane élastique Pro similarly combines time stretching and resampling and provides formant-preserved processing for both monophonic and polyphonic signals. ([Élastique SDK: Time Stretching & Pitch Shifting Technology](https://licensing.zplane.de/technology/elastique))

Time-domain methods such as synchronized overlap-add and pitch-synchronous overlap-add can work especially well when a waveform has a reliably measurable periodic structure. Phase-vocoder variants are more naturally suited to complex polyphonic mixtures, but modern commercial systems are hybrids and should not be reduced to a single textbook category. Research literature consistently identifies transient preservation and vertical phase coherence as central design problems in high-quality time-scale modification. ([A Review of Time-Scale Modification of Music Signals](https://www.mdpi.com/2076-3417/6/2/57), [14th International Conference on Digital Audio Effects, DAFx-11](https://www.dafx.de/paper-archive/2011/Papers/57_e.pdf#page=1))

**Exact procedure.** For a fixed DJ-key correction, convert the desired key delta to the **smallest signed chromatic shift**, normally within ±6 semitones. Set the shifter to high-quality/offline mode where available. With Rubber Band, that means the finer engine, channels-together processing for stereo material, and high-quality pitch processing for a fixed ratio; use formant preservation when vocals are present. ([Rubber Band Integration Recommendations](https://www.breakfastquay.com/rubberband/integration.html)) With élastique, select the Pro-quality mode and keep formants independent when natural vocal identity matters. Render once rather than cascading multiple pitch-shift passes.

Then compare the source and output at matched loudness. Inspect transient bands roughly **2–12 kHz** for softened attacks, vocal intelligibility around **1–5 kHz**, low fundamentals around **30–150 Hz**, and stereo correlation. Those bands are diagnostic regions, not algorithm specifications. Test at least a 10–20 s exposed section containing consonants, cymbals, sustained vowels, bass, and reverb tails.

**Failure modes.** Metallic or reverberant “phasiness” indicates damaged phase coherence; softened kick/snare attacks indicate transient smearing; unstable stereo imaging indicates channel-phase divergence; periodic flutter indicates frame/transient handling problems; and audible glitches during moving pitch automation indicate an algorithm optimized for fixed rather than time-varying ratios. Rubber Band specifically provides its high-consistency pitch mode for continuously changing pitch to avoid discontinuities around dynamic changes. ([Rubber Band Library: RubberBandStretcher Class Reference](https://breakfastquay.com/rubberband/code-doc/classRubberBand_1_1RubberBandStretcher.html))

## Formants, Vocal Identity, and Practical Semitone Limits

A voiced human signal contains a fundamental frequency \(F_0\), harmonics of that fundamental, and a spectral envelope shaped strongly by vocal-tract resonances called formants. If a recording is naively resampled upward, both \(F_0\) and the spectral envelope rise together, shortening the apparent vocal tract and producing the familiar high, small-sounding “chipmunk/Mickey Mouse” effect. Resampling downward lowers both and creates the opposite “Darth Vader” effect. zplane’s own documentation explicitly identifies these effects and allows pitch and timbre/formant movement to be separated. ([Élastique Pitch User Manual](https://products.zplane.de/uploads/Installers-Manuals/ELASTIQUE-PITCH/ELASTIQUE-PITCH-User-Manual.pdf#page=10))

**Formant preservation** attempts to shift harmonic pitch while leaving the spectral envelope near its original frequency locations. In élastique Pro, the envelope factor can be controlled independently and a matching internal relationship is used for formant-preserved pitch shifting. In its user-facing plug-in, zplane instructs users to unlink pitch and timbre and return timbre to **0.00 st / 100%** when preserving the original formants. ([Élastique Pro 3.3.7 SDK Documentation](https://licensing.zplane.de/uploads/SDK/ELASTIQUE-PRO/V3/manual/elastique_pro_v3_sdk_documentation.pdf#page=23), [Élastique Pitch V2 User Manual](https://products.zplane.de/uploads/Installers-Manuals/ELASTIQUE-PITCH/ElastiquePitchV2_User_Manual.pdf#page=27)) Rubber Band likewise distinguishes `OptionFormantShifted` from `OptionFormantPreserved`; the latter preserves the unshifted spectral envelope while note frequencies move. ([Rubber Band Library: RubberBandStretcher Class Reference](https://breakfastquay.com/rubberband/code-doc/classRubberBand_1_1RubberBandStretcher.html))

Formant preservation is not automatically “more natural” at every shift. Singing-voice research notes that real singers change aspects of the spectral envelope with pitch, and one study found that rigid preservation of the first formant during upward singing transformations could make vowels lose thickness; its authors therefore modeled pitch-dependent envelope changes rather than simply freezing all formants. ([Spectral Envelope Transformation in Singing Voice for Advanced Pitch Shifting](https://www.researchgate.net/publication/310664414_Spectral_Envelope_Transformation_in_Singing_Voice_for_Advanced_Pitch_Shifting)) The engineering objective is therefore **plausible spectral-envelope behavior**, not mathematical invariance.

There is **no validated universal safe semitone ceiling** for vocals, instruments, full mixes, élastique Pro, or Rubber Band. Neither manufacturer publishes a rule that “±2 semitones is always transparent” or “±3 is always safe.” Perceptual quality depends on source material, algorithm mode, transient density, polyphony, shift direction, sample rate, vocal formants, reverberation, and whether the output is exposed or masked. Rubber Band’s documentation provides processing-mode recommendations rather than a semitone guarantee, while research emphasizes that artifact severity is signal-dependent. ([Rubber Band Integration Recommendations](https://www.breakfastquay.com/rubberband/integration.html), [A Review of Time-Scale Modification of Music Signals](https://www.mdpi.com/2076-3417/6/2/57))

Accordingly, the following limits should be read as **conservative production heuristics and QA gates**, not scientific thresholds:

| Source | Green-zone test target | Yellow zone | Red-zone default |
|---|---:|---:|---:|
| Exposed lead vocal | ±1 st | ±2 st | >±2 st |
| Vocal inside dense full mix | ±1–2 st | ±3 st | >±3 st |
| Polyphonic instrumental mix | ±1–2 st | ±3 st | >±3 st |
| Single clean monophonic instrument | ±1–3 st | ±4–5 st | >±5 st without detailed QA |
| Special-effect processing | unrestricted by “naturalness” | — | — |

These zones implement the requested **±1–2 st vocal / approximately ±3 st instrumental** ceilings as practical guardrails. They are deliberately labeled test targets because no authoritative source establishes them as universal limits.

**Exact vocal procedure.** Start with formant preservation enabled and pitch shift at the minimum signed interval. For +1 st, set ratio 1.059463; +2 st, 1.122462. Render an exposed passage. Loudness-match source/output to within **±0.5–1 LU**. Listen to sustained /a/, /e/, /i/, /o/, /u/ vowels, sibilants around **4–10 kHz**, plosives/transients around **1–8 kHz**, and breath/noise. Next bypass formant preservation: if the non-preserved version immediately sounds smaller/brighter when shifted up or larger/darker when shifted down, preservation is performing useful work. Then compare preserved output against a partially shifted-formant version if the software permits; a rigid formant freeze can itself sound artificial at large intervals. zplane explicitly supports independent formant movement for this reason. ([Élastique Pitch User Manual](https://products.zplane.de/uploads/Installers-Manuals/ELASTIQUE-PITCH/ELASTIQUE-PITCH-User-Manual.pdf#page=10))

For dynamic pitch automation, use a mode designed for varying ratios. Rubber Band recommends its high-consistency option; fixed-pitch high-quality mode is intended for fixed shifts. ([Rubber Band Library: RubberBandStretcher Class Reference](https://breakfastquay.com/rubberband/code-doc/classRubberBand_1_1RubberBandStretcher.html), [Rubber Band Integration Recommendations](https://www.breakfastquay.com/rubberband/integration.html)) Avoid instantaneous discontinuities in a DAW parameter unless the intended effect is a hard digital jump. As a suggested automation target, ramp ordinary corrective moves over **20–100 ms**; musical glides should instead follow the desired note rhythm.

**Failure diagnosis.** “Chipmunk” or “Darth Vader” coloration means the formant envelope is moving too far with \(F_0\). A hollow or phasey vocal with apparently correct formants points instead to STFT/phase reconstruction. Blurred /t/, /k/, /p/, or drum attacks indicate transient smearing. A vowel that sounds unnaturally breathy after a large upward shift may indicate that perfectly fixed formants are themselves implausible; pitch-dependent envelope adjustment can then outperform strict preservation. ([Spectral Envelope Transformation in Singing Voice for Advanced Pitch Shifting](https://www.researchgate.net/publication/310664414_Spectral_Envelope_Transformation_in_Singing_Voice_for_Advanced_Pitch_Shifting)) If artifacts remain obvious at ±1 st, do not assume the interval is “safe”: change algorithm, process the vocal stem separately, or choose another transition.

## Bass, Stems, Re-Synthesis, and Frequency-Aware Key Changes

Bass requires special treatment because semitone transposition changes not only musical identity but the absolute location of energy relative to loudspeaker bandwidth, kick fundamentals, room modes, and masking. The equal-tempered ratio applies directly: lowering a 40 Hz bass fundamental by 3 semitones yields \(40\times0.840896=33.64\) Hz; raising it by 3 yields 47.57 Hz. A 30 Hz fundamental shifted −3 st falls to **25.23 Hz**, a region many playback systems reproduce poorly. The arithmetic follows the same equal-tempered MIDI-frequency relation used above. ([MIDI/Frequency Conversion](https://caml.music.mcgill.ca/~gary/307/week1/node11.html))

Useful low-note references are E1 MIDI 28 = **41.20 Hz**, F1 29 = **43.65 Hz**, G1 31 = **49.00 Hz**, A1 33 = **55.00 Hz**, B1 35 = **61.74 Hz**, and C2 36 = **65.41 Hz**. In club-oriented material, those fundamentals and their harmonics can place substantial energy from roughly **30–150 Hz**, while character and audibility often extend through **150–500 Hz**. The latter ranges are practical mix-analysis bands, not fixed definitions of “bass.”

**Physics/theory why.** Pitch-shifting a rendered bass also shifts its attack, distortion products, filter movement, saturation harmonics, room/reverb components, and any embedded kick bleed. Re-synthesizing only the musical note lets the producer place a clean oscillator or instrument exactly at the target fundamental while retaining control of envelope, phase, harmonic content, and sidechain behavior. The choice is therefore not simply “how many semitones”; it is whether the recorded bass sound remains physically and musically appropriate after its entire spectrum is moved.

Use the following **suggested decision thresholds**, not universal rules. Re-pitch the existing bass first when the change is **≤±2 st**, the source is clean, the target fundamental remains approximately **30–120 Hz**, and no obvious transient or stereo artifact appears. Test ±3 st rather than assuming it is transparent. Prefer re-synthesis when a downward shift drives the intended fundamental below roughly **28–30 Hz**, when the bass contains strong kick bleed, when a distorted/saturated spectrum acquires audible phase or alias-like artifacts, or when the bass part must change mode-specific notes rather than merely transpose by a constant interval. These boundaries are workflow targets, not AES or manufacturer standards.

**Exact stem procedure.** Separate or retrieve vocal, harmonic, bass, and drum stems. Leave unpitched drums unchanged unless their tuned resonances matter. Transpose harmonic and vocal material by the required smallest signed interval. For vocals, start with formant preservation. For bass, determine the actual MIDI target note rather than blindly applying the full-mix pitch shift. If a C1 fundamental at MIDI 24 = **32.70 Hz** must move down 3 st to A0/MIDI 21 = **27.50 Hz**, audition the PA/subwoofer implication before committing. If that note is too low, revoice one octave higher, use a harmonic-rich synthesized layer, or redesign the progression rather than merely forcing the waveform downward.

When replacing a bass, align the synthesized envelope to the groove. For tightly quantized 4/4 electronic material, place MIDI note-on events relative to the verified beatgrid; beatgrids are specifically designed to represent beat/bar timing for synchronization. ([Beatgrids](https://help.algoriddim.com/user-manual/djay-pro-windows/dj-tools/beatgrids-bpm-sync/beatgrids), [Mixing Tracks](https://help.algoriddim.com/user-manual/djay-pro-windows/mixing/mixing-basics/mixing-tracks)) As suggested synthesis starting points, use **0–10 ms attack** for a tight electronic sub, **40–200 ms decay** depending on note length, and release around **30–150 ms** so tails do not overlap unintended harmonic changes. Those values are production starting points, not physical constants.

If kick and bass collide, sidechain gain reduction can be tested with approximately **1–6 dB** peak reduction, **1–10 ms attack**, and **50–180 ms release**, adjusted to BPM. At 128 BPM one quarter note is 468.75 ms; an eighth is 234.38 ms and a sixteenth is 117.19 ms, so a 100–150 ms release often clears before the next 1/16–1/8 rhythmic event. These settings are suggested test values rather than standards.

**Failure diagnosis.** If the shifted bass loses impact despite unchanged peak level, inspect its fundamental relative to the monitoring system and compare RMS/crest factor in the **30–120 Hz** band. If bass notes become indistinct, inspect release overlap and pitch-shifter transient handling. If the low end becomes much louder during a DJ transition, mute one bass: if the problem disappears, it is summation/masking rather than harmonic incompatibility. If the fundamental is correct but the note sounds “wrong,” inspect upper harmonics between roughly **100–800 Hz**, because saturation may emphasize an implied pitch or chord tone differently after transposition.

## Integrated DJ Workflow, Quantitative QA, and RAG-Ready Operating Rules

A reliable harmonic-mixing workflow should separate **key relationship**, **temporal alignment**, **spectral overlap**, **pitch-shift quality**, and **level management**. Camelot solves only the first of those. Mixed In Key itself says phrasing, BPM, vocals, basslines, and the actual overlap still determine whether a candidate works, while DJ software documentation treats beat/bar/phrase alignment as an independent problem. ([Interactive Camelot Wheel](https://mixedinkey.com/camelot-wheel/0/), [Introduction to Beatgrids](https://support.serato.com/hc/en-us/articles/202523390-Introduction-to-Beatgrids))

**Preparation.** Analyze key and BPM, then manually verify high-value transitions. Mark downbeats, 16-bar boundaries, 32-bar boundaries, breakdowns, bass exits, vocal entries, and drops. Serato’s grid system explicitly supports alignment to 16- and 32-bar structures, and contemporary DJ software can synchronize at beat, bar, or phrase level. ([Introduction to Beatgrids](https://support.serato.com/hc/en-us/articles/202523390-Introduction-to-Beatgrids), [BPM and Beat Sync](https://help.algoriddim.com/user-manual/djay-pro-mac/dj-tools/beatgrids-bpm-sync/sync)) For a 4/4 track, timing is

\[
t_{\mathrm{beat}}=60/BPM,\quad
t_{\mathrm{bar}}=240/BPM.
\]

At 100 BPM, a 16-bar phrase is 38.4 s; at 120 BPM, 32.0 s; at 128 BPM, 30.0 s; at 140 BPM, 27.43 s. A 32-bar phrase is twice those durations.

**Candidate hierarchy.** Search in this order for a long melodic blend: same Camelot code; same-number relative A/B; same-letter ±1; then audition the favored diagonal. Treat +2 Energy Boost, parallel mood flip, and +7/−5 wheel chromatic lift as **creative modulations**, not guaranteed compatible blends. Current Mixed In Key guidance explicitly says +2 is less closely related than adjacent movement and may clash in a long melodic overlap. ([Harmonic Mixing Explained: Keys & Camelot Notation](https://mixedinkey.com/wiki/harmonic-mixing-explained-everything-you-need-to-know/))

For current terminology, write the transition mathematically. “8A→10A, +2 Camelot = A minor→B minor = +2 chromatic semitones” is unambiguous. “8A→3A, −5/+7 Camelot = A minor→B♭ minor = +1 chromatic semitone” is also unambiguous. Avoid the naked phrase “+7 semitone energy boost”: it conflates wheel displacement with pitch displacement. Mixed In Key’s historical and current documentation uses overlapping branding, so explicit units are necessary. ([Use Advanced Harmonic Mixing Techniques](https://mixedinkey.com/book/use-advanced-harmonic-mixing-techniques/), [Change DJ Set Energy With the Camelot Wheel](https://mixedinkey.com/workflows/change-energy-with-camelot-wheel/), [DJs Checklist](https://mixedinkey.com/djs-checklist/))

**Transition execution.** For first-line compatible keys, begin with a **16–32 bar phrase-aligned audition**. For +2, diagonal, or parallel effects, begin with **4–8 bars** of pitched overlap. For +1-semitone/Jaws-style modulation, initially test a **0–4 bar melodic overlap**, preferably across a breakdown, cut, fill, or drop where the old harmony releases before the new one asserts itself. These overlap lengths are suggested operational targets, not properties of music theory.

Manage low frequencies separately. A practical first-pass DJ crossover is around **80–120 Hz**, with 12–24 dB/oct filtering or equivalent mixer-EQ attenuation, swapping the dominant bass over **1–4 bars**. Avoid two full-level sub/bass arrangements unless measurement confirms sufficient headroom. Keep candidate tracks within roughly **±1 LU short-term** during comparison. Before final limiting, preserve several dB of mix-bus headroom; two perfectly coherent equal-amplitude waveforms can sum by approximately 6 dB, so a temporary **~6 dB peak margin** is a conservative overlap-test condition.

If pitch correction is required, compute the smallest shift. Use **±1 st as the preferred transparent-vocal target**, treat ±2 st as a careful-vocal QA zone, and treat ±3 st as a practical upper test target for many instrumental/full-mix corrections—not an entitlement to artifact-free audio. Use formant preservation on vocals or vocal-containing mixes when avoiding chipmunk coloration; Rubber Band specifically recommends it for that purpose. ([Rubber Band Integration Recommendations](https://www.breakfastquay.com/rubberband/integration.html)) Render with a high-quality fixed-pitch mode rather than a low-CPU realtime mode when preparing material offline. zplane likewise recommends performing pitch/formant manipulation before downstream dynamics processing because pitch processing can alter peaks that had previously been limited. ([Élastique Pitch V2 User Manual](https://products.zplane.de/uploads/Installers-Manuals/ELASTIQUE-PITCH/ElastiquePitchV2_User_Manual.pdf#page=27))

**Quantitative QA.** Compare input/output at matched loudness. Check true peak after processing; pitch shifting can create new peaks, which is one reason post-shift limiting should occur after the transformation. ([Élastique Pitch V2 User Manual](https://products.zplane.de/uploads/Installers-Manuals/ELASTIQUE-PITCH/ElastiquePitchV2_User_Manual.pdf#page=27)) A distribution render can be constrained to **≤−1 dBTP** as a conservative inter-sample safety target; that value is explicitly used in EBU R128, although the associated −23 LUFS broadcast target should not be misrepresented as a club-master requirement. ([EBU R128-2014 PDF](https://tech.ebu.ch/files/live/sites/tech/files/shared/r/r128-2014.pdf#page=4)) Measure crest factor before and after processing; an unexplained drop of **>2–3 dB** in a matched passage is a useful diagnostic flag for transient loss or extra limiting, though this delta is a suggested QA threshold rather than a standard.

Listen specifically for transient smearing, phasiness, stereo-image changes, sibilant deformation, formant mismatch, unstable bass, and reverberant tails. Phase-vocoder research identifies phasiness and transient smearing as canonical failure modes, while both Rubber Band and élastique use specialized mechanisms to mitigate them. ([A Review of Time-Scale Modification of Music Signals](https://www.mdpi.com/2076-3417/6/2/57), [Rubber Band Technical Notes](https://www.breakfastquay.com/rubberband/technical.html))

The resulting operating rule is concise: **Camelot same/±1/relative selects candidates; the favored diagonal is conditionally close; +2 is a deliberate whole-tone modulation; +7/−5 wheel positions produce a one-semitone chromatic lift; parallel same-tonic major/minor is a mood change, not a relative-key transition; and pitch-shift ceilings are QA heuristics, not universal DSP limits.** Current manufacturer documentation supports the relationships and algorithm behavior, but no credible source establishes ±2 st for vocals or ±3 st for instrumentals as guaranteed transparency limits. Those numbers are therefore best stored in a RAG system as **recommended test ceilings requiring audition**, not factual laws. ([Interactive Camelot Wheel](https://mixedinkey.com/camelot-wheel/), [Harmonic Mixing Explained: Keys & Camelot Notation](https://mixedinkey.com/wiki/harmonic-mixing-explained-everything-you-need-to-know/), [Rubber Band Integration Recommendations](https://www.breakfastquay.com/rubberband/integration.html))

For RAG chunking, the report has deliberately been divided into seven self-contained H2 units. Each section is materially below the requested **1,400-word maximum** and above or close to the requested minimum for substantive sections, while tables keep lookup-heavy material localized with its governing definitions rather than separating rules from their numerical mappings.