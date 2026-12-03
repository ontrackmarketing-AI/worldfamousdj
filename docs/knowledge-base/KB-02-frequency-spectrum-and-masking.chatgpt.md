# Psychoacoustic Reference for Electronic and Bass-Music Production: 20 Hz–20 kHz

## Measurement conventions, evidence hierarchy, and quantitative reference frame

This reference separates **physical/standardized quantities** from **production starting points**. That distinction matters because there is no scientifically correct “kick at 55 Hz,” “vocal cut at 3.2 kHz,” or “master at −8 LUFS.” ISO, ITU, and psychoacoustic research define measurable quantities and perceptual relationships; mix settings remain source-, arrangement-, monitoring-, genre-, and listener-dependent. ISO 226:2023, for example, specifies equal-loudness relationships for *pure continuous tones* in a frontal free field, heard binaurally by otologically normal listeners aged 18–25; its numerical contours cover preferred one-third-octave frequencies from 20 Hz to 12.5 kHz. It is therefore evidence for frequency-dependent hearing sensitivity, not a mastering EQ curve. ([ISO](https://www.iso.org/standard/83117.html))

**Frequency and pitch convention.** Frequencies are in hertz. Musical pitches use 12-tone equal temperament with A4 = 440 Hz and MIDI note 69 = A4. The conversion used throughout is

\[
f(n)=440\cdot2^{(n-69)/12}
\]

where \(n\) is MIDI note number. MIDI number is more reliable than octave labels because software vendors disagree about octave numbering; this report uses scientific pitch notation, where MIDI 60 = C4. ([AMEI](https://amei.or.jp/midistandardcommittee/MIDI2.0/MIDI2.0-DOCS/M2-104-UM_v1-0_UMP_and_MIDI_2-0_Protocol_Specification.pdf#page=34), [Librosa](https://librosa.org/doc/main/auto_tutorials/01-intro/08-notation.html))

Useful bass references are: MIDI 16 E0 = 20.60 Hz; 17 F0 = 21.83; 18 F♯0 = 23.12; 19 G0 = 24.50; 20 G♯0 = 25.96; 21 A0 = 27.50; 22 A♯0 = 29.14; 23 B0 = 30.87; 24 C1 = 32.70; 25 C♯1 = 34.65; 26 D1 = 36.71; 27 D♯1 = 38.89; 28 E1 = 41.20; 29 F1 = 43.65; 30 F♯1 = 46.25; 31 G1 = 49.00; 32 G♯1 = 51.91; 33 A1 = 55.00; 34 A♯1 = 58.27; 35 B1 = 61.74; 36 C2 = 65.41; 40 E2 = 82.41; 43 G2 = 98.00; 45 A2 = 110.00; 48 C3 = 130.81; and 50 D3 = 146.83 Hz. These are calculated from the MIDI standard relationship above. ([AMEI](https://amei.or.jp/midistandardcommittee/MIDI2.0/MIDI2.0-DOCS/M2-104-UM_v1-0_UMP_and_MIDI_2-0_Protocol_Specification.pdf#page=34), [UNSW](https://www.phys.unsw.edu.au/jw/notes.html))

**Level convention.** dBFS is digital full-scale level. LUFS means programme loudness measured using the ITU-R BS.1770 algorithm; dBTP means true-peak level, which estimates inter-sample peaks rather than merely reporting sampled maxima. ITU-R BS.1770-5 is the current ITU recommendation specifying programme-loudness and true-peak algorithms. EBU R 128 applies that framework to broadcast and specifies −23 LUFS programme loudness and a −1 dBTP maximum; those values are **broadcast delivery requirements, not universal music-mastering targets**. ([ITU](https://www.itu.int/rec/R-REC-BS.1770-5-202311-I/en), [EBU R 128](https://tech.ebu.ch/publications/r128/), [EBU R 128-2014](https://tech.ebu.ch/files/live/sites/tech/files/shared/r/r128-2014.pdf#page=4))

For this report, **crest factor** means peak level minus RMS level, in dB, over the same signal and time interval. Different meters use different RMS windows and weighting, so crest-factor numbers are meaningful only when meter settings are held constant. As production starting points—not standards—unlimited percussion often measures roughly 10–18 dB crest factor, processed drums roughly 6–12 dB, sustained bass roughly 3–10 dB, and dense final bass-music masters often fall lower than unmastered mixes. Do not treat these ranges as quality targets; use them diagnostically to detect transient destruction or excessive density.

**Timing convention.** Beat duration is \(60,000/BPM\) ms. At 128 BPM: quarter = 468.75 ms, eighth = 234.38 ms, sixteenth = 117.19 ms, thirty-second = 58.59 ms. At 140 BPM: 428.57, 214.29, 107.14, and 53.57 ms. At 174 BPM: 344.83, 172.41, 86.21, and 43.10 ms. These values are useful for release times, kick/sub envelopes, delay placement, and transient masking. A compressor release of 100 ms therefore lasts about one sixteenth note at 140 BPM but more than a sixteenth at 174 BPM.

**Spectral measurement convention.** When diagnosing collisions, use an FFT with enough frequency resolution for the band of interest. A 65,536-sample FFT at 48 kHz yields bin spacing of about 0.73 Hz; a 4,096-sample FFT yields about 11.72 Hz. Long windows give better low-frequency discrimination but poorer temporal localization. This is an unavoidable time-frequency trade-off rather than a plugin limitation. For sub-bass decisions, combine a long-window spectrum with waveform/envelope inspection rather than attempting to read a 30–50 Hz tonal structure from a very short FFT.

**Production gain moves.** Unless a problem is severe, a practical starting range is ±0.5–3 dB for broad tonal EQ and 1–6 dB for dynamic collision control. Narrow static cuts exceeding roughly 6 dB should trigger a diagnostic check: wrong sound choice, phase cancellation, excessive resonance, or arrangement overlap may be the actual problem. These numbers are workflow starting points, not perceptual constants.

Finally, **Camelot notation describes musical-key relationships, not frequency separation**. For example, 8A = A minor and 8B = C major; the same-number A/B pair is a relative minor/major relationship. A track in 8A can place its sub fundamental at A0 = 27.50 Hz or A1 = 55.00 Hz; key notation does not determine octave. In bass production, choosing the octave is often more consequential for spectral translation than the Camelot label itself. ([Mixed In Key: Camelot Wheel](https://mixedinkey.com/camelot-wheel-/), [Harmonic Mixing](https://mixedinkey.com/workflows/how-to-use-the-camelot-wheel/))

## Infrasonic through low-mid spectrum: below 20 Hz to 800 Hz

The boundaries in this section are **production categories**, not anatomical divisions of hearing. Auditory-filter bandwidth changes continuously with frequency; Bark and ERB models discussed later describe that continuum more faithfully. The bands are nevertheless useful because loudspeakers, rooms, instruments, and mix roles show predictable practical behavior across them. ([Basic Auditory Processes](https://pmc.ncbi.nlm.nih.gov/articles/PMC2606789/), [ISO 532-1](https://www.iso.org/standard/63077.html))

**Infrasonic: below 20 Hz.** Frequencies below 20 Hz are outside the conventional nominal audible band but can consume substantial excursion and headroom. At 48 kHz, a 10 Hz waveform lasts 100 ms per cycle; at 20 Hz, one cycle lasts 50 ms. That means DC drift, synthesis offsets, pitch envelopes, poorly controlled kicks, and nonlinear processing can create energy that is slow relative to musical transients. The practical role of this region is usually *mechanical/headroom management*, not intentional pitch.

Physics/theory: loudspeaker displacement demand rises rapidly toward low frequency for a given acoustic output, while human sensitivity also falls dramatically at low frequencies. ISO 226’s threshold parameter at 20 Hz is about 78 dB SPL under its specified conditions, illustrating how insensitive normal hearing is there relative to the midband. ([ISO 226:2023 PDF](https://cdn.standards.iteh.ai/samples/83117/6afa5bd94e0e4f32812c28c3b0a7b8ac/ISO-226-2023.pdf#page=10), [ISO](https://www.iso.org/standard/83117.html))

Procedure: inspect the spectrum below 20–25 Hz after nonlinear processing and before final limiting. If there is sustained energy unrelated to intended fundamentals, try a high-pass filter around 15–25 Hz. Start with 12 dB/oct; increase to 18–24 dB/oct only when needed. Compare peak level, limiter gain reduction, sub translation, and polarity. Do not automatically high-pass every bass source: a 24 dB/oct filter near the fundamental can rotate phase substantially and alter kick/sub summation.

Failure diagnosis: if adding a high-pass filter unexpectedly *increases* peaks, filter phase rotation has changed waveform addition. If the mix loses weight when cutting 15–20 Hz despite monitors not reproducing that band, check whether the filter is also affecting 25–50 Hz or whether the limiter was responding differently.

**Sub-bass: 20–60 Hz.** This band contains the fundamental of many bass lines: E0–A♯1 spans 20.60–58.27 Hz. In practical bass music, fundamentals around 30–55 Hz are common because they combine physical extension with more reliable reproduction than 20–30 Hz. C1 = 32.70 Hz, D1 = 36.71, E1 = 41.20, F1 = 43.65, F♯1 = 46.25, G1 = 49.00, A1 = 55.00. These values follow the MIDI/A440 relation. ([AMEI](https://amei.or.jp/midistandardcommittee/MIDI2.0/MIDI2.0-DOCS/M2-104-UM_v1-0_UMP_and_MIDI_2-0_Protocol_Specification.pdf#page=34), [UNSW](https://www.phys.unsw.edu.au/jw/notes.html))

Roles: sine/triangle sub fundamental; kick fundamental in low-tuned designs; lowest tom/resonance tails; room modes; and the first harmonic of infrasonic or ultra-low fundamentals. The kick and sub often compete for the same auditory filter and for the same electrical/acoustic headroom.

Procedure: choose one dominant low-frequency event at any instant. A useful starting hierarchy is kick-dominant 45–70 Hz with sub emphasis 28–45 Hz, or sub-dominant 40–60 Hz with kick body 70–110 Hz. Do not force those splits if the samples naturally work elsewhere. Use 2–6 dB of sidechain attenuation when kick and sub overlap, with attack 0–10 ms and release typically 50–180 ms depending on tempo. At 140 BPM, 54 ms is approximately a 1/32 note, 107 ms a 1/16, and 214 ms an 1/8; those references make envelope tuning musically interpretable.

Failure modes: level meters show strong bass but the track sounds weak on smaller systems—likely insufficient harmonics above 60–100 Hz. Sub sounds powerful solo but disappears under the kick—likely simultaneous masking or phase cancellation. Low end changes radically note-to-note—likely room modes, inconsistent oscillator phase, or octave choice.

**Upper bass: 60–150 Hz.** MIDI B1 = 61.74 Hz through D3 = 146.83 Hz occupies this band. Here sit kick body/punch, bass first and second harmonics, tom fundamentals, low male-vocal fundamentals, and much of the “audible bass” on speakers unable to reproduce 30–50 Hz.

Procedure: high-pass non-bass elements only when their low-frequency content is musically unnecessary. For kick/sub separation, test broad bell moves of 1–3 dB with Q ≈ 0.7–1.5 before attempting narrow surgical cuts. Dynamic EQ can reduce 2–5 dB only when the conflicting source is present. If the sub fundamental is 49 Hz (G1), its second harmonic is 98 Hz and third is 147 Hz; cutting 90–150 Hz aggressively from the bass can therefore remove pitch identity even while preserving the “sub.” The harmonic relationship follows integer multiples of fundamental frequency.

**Low-mids/mud: 150–400 Hz.** This region contains bass harmonics, kick shell/body, snare low body, piano/guitar lower harmonics, synthesizer body, and lower vocal energy. Because many sources produce meaningful energy here, density accumulates quickly.

Procedure: do not apply a global “mud cut.” Identify the masker by muting sources and watching 1/3-octave or FFT energy. Use broad −1 to −3 dB moves first. For transient collisions, dynamic EQ with 20–80 ms attack and 80–250 ms release can preserve body between hits. If the whole arrangement becomes hollow after a 250 Hz cut, the diagnosis was wrong.

**Boxiness/body: 400–800 Hz.** This band transitions from low-frequency fullness to midrange identity. Snare shell, bass growl, synth resonance, vocal chest/body, guitars, and room coloration often occupy it. Broad excess can make arrangements congested; broad deficiency creates a disconnected “sub + treble” mix.

Procedure: compare in context at matched loudness. Search using modest +3 to +6 dB temporary boosts, then replace the search boost with a smaller corrective move, typically −1 to −3 dB. Failure mode: narrow notching every resonance creates comb-like tonal thinning. If five or more deep notches appear necessary, first change synthesis, microphone/source selection, arrangement, or room correction.

## Midrange through air: 800 Hz to 20 kHz

**Midrange: 800 Hz–2 kHz.** This band carries a large fraction of timbral identity and intelligibility for vocals, synths, guitars, snares, and distorted bass. Human frequency selectivity around 1 kHz is much narrower in absolute hertz than at high frequencies: the Glasberg–Moore normal-hearing ERB formula,

\[
ERB_N=24.7(0.00437f+1),
\]

gives about 132 Hz at 1 kHz. Thus several sources concentrated between roughly 900 Hz and 1.1 kHz may interact perceptually even when their FFT peaks are not identical. ([Basic Auditory Processes](https://pmc.ncbi.nlm.nih.gov/articles/PMC2606789/), [Cambridge Loudness Models](https://pmc.ncbi.nlm.nih.gov/articles/PMC4227665/))

Roles include vocal vowel structure and articulation transition, snare crack/body transition, distorted-bass harmonics, synth leads, guitars, piano, and many reverb tails. In bass music, this is frequently where a heavily distorted bass becomes audible on phones while the true 30–60 Hz fundamental is absent.

Physics/theory: masking depends on level and auditory-filter overlap, not simply “two tracks share a frequency.” A quiet pad at 1 kHz may be irrelevant beneath a louder vocal; a narrow, high-level synth partial close to the vocal’s strongest band can raise the detection threshold much more strongly. Auditory filters are level-dependent and nonlinear, so an EQ move that works quietly may not behave perceptually identically at high playback SPL. ([Psychoacoustic Consequences of Compression](https://pubmed.ncbi.nlm.nih.gov/9450373/), [Auditory-Filter Bandwidths and Excitation Patterns](https://pubs.aip.org/asa/jasa/article-abstract/74/3/750/793872/Suggested-formulae-for-calculating-auditory-filter?redirectedFrom=fulltext))

Procedure: designate the foreground source for each section. If the vocal is foreground, reduce competing sustained sources by roughly 1–4 dB dynamically in the 800 Hz–2 kHz region when the vocal is active. Start with Q 0.7–2; attack 5–30 ms; release 50–180 ms. Use spectral ducking only as much as necessary. Failure mode: if consonants remain obscured despite large 1 kHz cuts, the actual collision may be at 2–5 kHz or temporal rather than spectral.

**Presence/harshness: 2–5 kHz.** This region is perceptually important because human sensitivity is high here. ISO 226’s equal-loudness contours show that around 2.5–4 kHz, less SPL is required than at many lower or higher frequencies to achieve the same loudness. For a 60-phon contour, ISO’s 2023 table gives about 57.4 dB SPL at 2.5 kHz, 56.4 dB at 3.15 kHz, and 57.7 dB at 4 kHz, versus 60 dB at 1 kHz. ([ISO 226 Numerical Data](https://standards.iteh.ai/catalog/standards/iso/29732326-85b6-4a3d-817b-88584f147762/iso-226), [ISO](https://www.iso.org/standard/83117.html))

Roles: vocal consonant clarity, snare crack, clap attack, bass distortion edge, lead synth presence, guitar bite, and the attack component of many percussion sounds. Because multiple foreground cues coexist here, a few decibels can strongly alter hierarchy.

Procedure: use dynamic rather than permanent cuts when harshness appears only on peaks. Starting ranges: dynamic reduction 1–4 dB, Q 1–4, attack 0.5–10 ms, release 30–120 ms. For vocals, target the actual offending resonance rather than automatically cutting 3 kHz. For a distorted mid-bass that masks vocal presence, sidechain a 2–5 kHz dynamic band from the vocal rather than reducing the bass globally.

Failure modes: vocal becomes distant—the cut is too broad/deep or centered too low. Snare loses impact—the 2–4 kHz transient has been over-controlled. Mix sounds smooth at loud level but aggressive at low level—monitoring-level bias may have encouraged excessive upper-mid reduction.

**Brilliance/sibilance: 5–10 kHz.** Roles include vocal sibilants, hi-hats, cymbal metal, clap noise, snare wires, oscillator noise, distortion fizz, and transient “edge.” ISO 226 shows rising SPL requirements above the most sensitive 3–4 kHz region: at 60 phon, about 61.0 dB is required at 5 kHz, 66.4 dB at 6.3 kHz, 71.5 dB at 8 kHz, and 73.2 dB at 10 kHz under the standard’s test conditions. ([ISO 226 Numerical Data](https://standards.iteh.ai/catalog/standards/iso/29732326-85b6-4a3d-817b-88584f147762/iso-226))

Procedure for sibilance: locate the dominant band, usually somewhere within roughly 5–10 kHz but source-dependent. Apply 2–6 dB dynamic attenuation only on offending phonemes; attack 0.1–5 ms; release 20–100 ms. If using a split-band de-esser, audition for lisping. For hats against vocals, first try level and arrangement: 1–3 dB lower hat level can solve more than a complicated notch network.

Failure modes: excessive de-essing removes consonant intelligibility; bright hats remain painful despite high-frequency cuts because the aggressive component is actually around 3–5 kHz; distortion oversampling/aliasing creates broadband high-frequency energy not solved by one narrow EQ.

**Air: 10–20 kHz.** This range contributes upper cymbal energy, noise, breath, reverberant “air,” and the top octave of many nonlinear processes. ISO 226 only tabulates standard equal-loudness data through 12.5 kHz, so claims above that frequency should not be presented as ISO-226 contour values. ([ISO](https://www.iso.org/standard/83117.html))

Procedure: high shelves of ±0.5–2 dB are usually enough for broad tonal shaping. If boosting 12–20 kHz causes true peak to rise unexpectedly, re-check dBTP after EQ because filtering can create inter-sample peaks; ITU-R BS.1770 explicitly treats true-peak measurement separately from sample peak for this reason. ([ITU-R BS.1770-5 PDF](https://www.itu.int/dms_pubrec/itu-r/rec/bs/R-REC-BS.1770-5-202311-I%21%21PDF-E.pdf#page=3), [ITU-R BS.1770-5 Contents](https://www.itu.int/dms_pubrec/itu-r/rec/bs/R-REC-BS.1770-5-202311-I%21%21TOC-HTM-E.htm))

Failure modes: “air” boost merely amplifies hiss; wide high shelf increases limiter activity; cymbals become spatially impressive in solo but dominate the master. Diagnose by level-matched bypass, not louder-is-better comparison.

Across 800 Hz–20 kHz, the governing rule is therefore not “carve a slot everywhere.” Identify the perceptual foreground, test the smallest level move first, then use spectral control only where masking remains demonstrable.

## Auditory masking, critical bands, Bark/ERB, and temporal interaction

**Simultaneous masking** occurs when a masker and target overlap in time and sufficiently in frequency that the target’s detection threshold rises. The auditory system does not analyze frequency with infinitely narrow FFT bins; cochlear filtering groups nearby energy into overlapping auditory filters. ISO 532-1 explicitly defines critical bands/auditory filters as descriptors of human frequency resolution estimated largely from masking experiments. ([ISO 532-1](https://www.iso.org/standard/63077.html), [Zwicker Method for Loudness Calculation](https://standards.iteh.ai/catalog/standards/iso/4b1ae786-7030-41f2-a9c4-da3f3db639be/iso-532-1-2017))

The classic **Bark scale** divides the auditory range into roughly 24 critical bands. Representative Bark boundaries are approximately 100, 200, 300, 400, 510, 630, 770, 920, 1,080, 1,270, 1,480, 1,720, 2,000, 2,320, 2,700, 3,150, 3,700, 4,400, 5,300, 6,400, 7,700, 9,500, 12,000, and 15,500 Hz. ISO 532 describes 1 Bark as one critical-band-rate increment and gives the example that the critical bandwidth around 1 kHz is about 160 Hz, approximately 920–1,080 Hz. ([HEAD Acoustics Glossary](https://cdn.head-acoustics.com/fileadmin/data/global/Application-Notes/SVP/Acoustics-Glossary_e.pdf#page=11), [ISO 532-1](https://standards.iteh.ai/catalog/standards/iso/4b1ae786-7030-41f2-a9c4-da3f3db639be/iso-532-1-2017))

The **ERB scale** is a later auditory-filter formulation. For normal-hearing listeners at moderate levels,

\[
ERB_N=24.7(0.00437f+1)
\]

with \(f\) in Hz. The corresponding ERB-number scale is

\[
ERB_N\text{-number}=21.4\log_{10}(0.00437f+1).
\]

At 1 kHz, ERB is about 132 Hz; at 100 Hz, about 35.5 Hz; at 50 Hz, about 30.1 Hz; at 5 kHz, about 565 Hz; at 10 kHz, about 1.10 kHz. The increasing absolute bandwidth at high frequency explains why “100 Hz apart” is a large perceptual separation in the low bass but a small one in the treble. ([Basic Auditory Processes](https://pmc.ncbi.nlm.nih.gov/articles/PMC2606789/), [Cambridge Loudness Models](https://pmc.ncbi.nlm.nih.gov/articles/PMC4227665/))

**Physics/theory why.** A kick centered near 50 Hz and a sub centered near 55 Hz are only 5 Hz apart, far inside a single low-frequency auditory filter; mere peak-frequency separation therefore does little. A 50 Hz sub and a 100 Hz kick body are much more separable in both auditory-filter terms and harmonic structure. Conversely, two high-frequency elements 200 Hz apart at 8 kHz are still extremely close perceptually. This is why EQ decisions should scale with frequency rather than use a fixed-Q or fixed-Hz doctrine.

**Upward spread of masking.** Simultaneous masking is asymmetric and level-dependent. Zwicker and Jaroszewski found that at higher masker levels masking spread more strongly toward frequencies above the masker; at low levels, the pattern could reverse, and around 40 dB SPL the masking pattern was approximately symmetrical in their experiment. “Low frequencies always mask high frequencies more” is therefore an oversimplification; the widely observed upward spread is particularly associated with higher masker levels and cochlear nonlinearity. ([Inverse Frequency Dependence of Simultaneous Tone-on-Tone Masking Patterns at Low Levels](https://pubmed.ncbi.nlm.nih.gov/7108025/))

Production consequence: a very loud 60–150 Hz bass with dense harmonics can perceptually obscure higher bass detail even when the spectrum analyzer shows separate peaks. The first fix should often be **level**, not more EQ. Reduce the masker 1–3 dB and reassess before carving both sounds.

**Temporal masking** means masking persists outside exact temporal overlap. Forward masking occurs when a masker precedes a target; backward masking occurs when a masker follows a target. Laboratory results show that the amount depends strongly on masker level, frequency, duration, target duration, and delay; there is no universal “50 ms masking constant.” Forward-masking studies demonstrate frequency- and level-dependent behavior, while backward and forward masking can show substantially different temporal patterns. ([Forward Masking](https://pubmed.ncbi.nlm.nih.gov/7085983/), [Temporal Factors and Suppression Effects](https://pubmed.ncbi.nlm.nih.gov/744839/), [Temporal Course of Masking](https://pubmed.ncbi.nlm.nih.gov/3611508/))

For production, therefore, use the following **starting-point diagnostic windows**, not physiological constants: 0–20 ms = immediate transient overlap; 20–80 ms = short post-transient masking zone; 80–200 ms = possible perceptual carryover plus envelope overlap; beyond 200 ms, arrangement and sustained energy usually dominate over simple transient masking. Psychoacoustic temporal-integration research shows meaningful effects over tens to hundreds of milliseconds, but also rejects the idea of one fixed long “integration time constant.” ([Short-Term Temporal Integration](https://pure.tue.nl/ws/files/1586746/622045.pdf#page=2))

**Exact procedure for a suspected masking collision:** first, level-match solo/bypass conditions. Second, inspect whether target and masker coincide in time. Third, compare their centers in Bark or ERB terms, not only FFT bins. Fourth, reduce masker level by 2 dB. If the target becomes clear, the issue is ordinary level dominance. Fifth, if level reduction is unacceptable, dynamically attenuate the overlapping spectral region by 1–4 dB. Sixth, if the collision is transient, alter envelope timing by 10–100 ms or move the note/event on the beat grid. Seventh, if nothing works, change timbre or octave.

**Failure modes and diagnosis.** If spectral ducking pumps audibly, release is too long or reduction too deep. If the target is still obscured after a 6 dB notch, the problem is probably temporal, broadband, or arrangement-level. If EQ separation works on headphones but not speakers, room modes and low-frequency phase may be dominating. If a bass loses pitch after “making room,” harmonics within its auditory filters have been over-removed.

The main engineering implication is that masking is an **energy, frequency, level, and time** problem simultaneously. A static spectrum alone cannot fully diagnose it.

## Equal-loudness contours, monitoring SPL, and why monitoring level changes mix decisions

The historical phrase **“Fletcher–Munson curves”** is often used colloquially, but the relevant modern standard is ISO 226:2023. It specifies normal equal-loudness-level contours for pure frontal free-field tones judged binaurally by normal-hearing young adults. The phon scale is anchored so that a tone’s loudness level in phons equals the SPL in dB of an equally loud 1 kHz reference tone. ([ISO 226:2023 PDF](https://cdn.standards.iteh.ai/samples/83117/6afa5bd94e0e4f32812c28c3b0a7b8ac/ISO-226-2023.pdf#page=8), [ISO](https://www.iso.org/standard/83117.html))

The central production fact is that auditory sensitivity is strongly frequency- and level-dependent. At a **60-phon** loudness level, ISO 226 gives approximately 60 dB SPL at 1 kHz, but about 78.7 dB at 100 Hz, 90.0 dB at 50 Hz, 56.4 dB at 3.15 kHz, 71.5 dB at 8 kHz, and 73.2 dB at 10 kHz. Thus a 50 Hz sine requires roughly 30 dB more SPL than a 1 kHz sine to be judged equally loud at that contour under ISO test conditions. ([ISO 226 Numerical Data](https://standards.iteh.ai/catalog/standards/iso/29732326-85b6-4a3d-817b-88584f147762/iso-226))

As level increases, the contours become flatter in important portions of the spectrum. This is why monitoring quietly tends to make bass and extreme treble seem disproportionately weak relative to the midrange. An engineer compensating by boosting lows and highs at very low monitor level may produce a mix that becomes bass-heavy or bright when replayed loudly. Conversely, working very loudly can make a bass balance seem sufficiently full even when it translates weakly at ordinary listening level. ISO 226 supports the perceptual basis for this behavior, although real programme material is broadband and time-varying rather than pure-tone steady-state stimuli. ([ISO 226 Numerical Data](https://standards.iteh.ai/catalog/standards/iso/29732326-85b6-4a3d-817b-88584f147762/iso-226), [ISO](https://www.iso.org/standard/83117.html))

**Physics/theory why.** The ear’s transfer from SPL to loudness is not linear or spectrally uniform. Cochlear filtering and compression also change with level. Modern loudness models such as ISO 532-1 explicitly incorporate frequency-dependent hearing behavior and, for time-varying sounds, temporal processing. ([ISO 532-1](https://www.iso.org/standard/63077.html), [Psychoacoustic Consequences of Compression](https://pubmed.ncbi.nlm.nih.gov/9450373/))

**Monitoring procedure.** Establish one repeatable calibrated monitor position rather than mixing at arbitrary knob settings. A defensible professional reference is the EBU R128 production calibration: EBU specifies 73 dBC SPL per main loudspeaker using its 500 Hz–2 kHz reference noise at −23 LUFS for the referenced production setup. Bob Katz’s K-System instead uses 83 dBC SPL per speaker with its reference signal. These systems use different reference signals and workflows, so their SPL numbers should not be interchanged casually. ([EBU Reference Test Signal](https://tech.ebu.ch/news/2016/03/new-ebu-test-signal-sets-the-lou), [K-Meter User Guide](https://www.meterplugs.com/files/kmeter-guide.pdf#page=8))

For a small nearfield electronic-music room, a practical **starting** monitoring range is 70–80 dBC at the listening position for sustained work, with brief checks lower and higher. This is not an ISO mixing standard. Calibrate one marked reference setting, then perform three checks: low-level 55–65 dB SPL to test vocal/lead hierarchy; reference level around 70–80 dB SPL to judge overall balance; brief 80–85 dB SPL checks to evaluate low-frequency weight and harshness. The exact weighting and programme measurement must be stated when documenting these values.

**Why not simply monitor at 85 dB all day?** A calibration level is not a recommendation for continuous exposure. Long-duration safe-listening guidance uses exposure-dependent limits; for example ITU safe-listening work derives weekly exposure models from 80 or 75 dBA reference levels depending on mode. Hearing-safety exposure and mix-reference calibration are separate engineering questions. ([ITU-T H.872 Safe Listening](https://www.itu.int/epublications/publication/itu-t-h-872-2024-10-safe-listening-for-video-gameplay-and-esports))

**Quantitative diagnostic.** If a bass balance changes dramatically between 60 and 80 dB SPL playback, suspect that part of the apparent problem is equal-loudness behavior rather than mix EQ. Do not immediately add 6 dB at 50 Hz because the low-level playback sounds thin. Instead: check the mix at calibrated reference; compare to a level-matched reference track; inspect 30–100 Hz objectively; then make a small 0.5–2 dB tonal change if warranted.

**Room interaction is separate from equal-loudness behavior.** A 10 dB dip at 50 Hz at the listening position may be a room cancellation, not the ear’s contour. Turning up the sub to compensate can create excessive 50 Hz everywhere else. If one note disappears only at one seat while another booms, investigate room modes and loudspeaker/listener placement before EQ.

**Failure modes.** Mixing consistently too quietly: excessive bass/treble, overcompressed transients, lead pushed too far forward. Mixing consistently too loudly: insufficient bass on consumer playback, understated vocal, premature fatigue, over-tolerance of upper-mid harshness. Constantly changing monitor volume: unstable tonal decisions because the perceptual transfer function changes every time. The diagnosis is simple: calibrate, document the SPL, and repeat decisions at the same reference setting.

The key rule is **never treat an equal-loudness contour as a corrective EQ curve**. It describes hearing under controlled conditions. Its production value is to explain why monitoring level changes what “balanced” sounds like.

## Collision-avoidance system for kick, sub, mid-bass, snare, vocals, and hats

A robust bass-music arrangement assigns **frequency, time, level, and stereo priority** rather than relying on EQ alone. The following values are production starting points synthesized from psychoacoustic principles, not standards.

**Kick versus sub.** Physics/theory: if both produce strong fundamentals within the same low-frequency auditory filter and strike simultaneously, masking and peak summation are likely. Around 50 Hz, the normal-hearing ERB is only about 30 Hz, so a 45 Hz kick and 50 Hz sub are perceptually very close. ([Basic Auditory Processes](https://pmc.ncbi.nlm.nih.gov/articles/PMC2606789/), [Cambridge Loudness Models](https://pmc.ncbi.nlm.nih.gov/articles/PMC4227665/))

Procedure: first decide the low-end anchor. Option A: kick fundamental 45–70 Hz, sub strongest at 28–45 Hz. Option B: sub fundamental 40–60 Hz, kick strongest around 70–110 Hz. Second, phase-check the overlap in mono. Third, shorten or delay one envelope if necessary. Fourth, use sidechain reduction of 2–6 dB; attack 0–10 ms; hold 0–30 ms; release 50–180 ms. Fifth, retune only if musical harmony permits.

At 140 BPM, a useful release grid is 54 ms ≈ 1/32 note, 107 ms ≈ 1/16, 214 ms ≈ 1/8. At 174 BPM those values are 43, 86, and 172 ms. A 150 ms release is therefore much more rhythmically invasive at 174 BPM than at 128 BPM.

Failure diagnosis: click at each kick = attack/release too fast or discontinuous gain change; bass audibly “breathes” long after kick = release too long; low end disappears on mono = phase/polarity problem, not masking alone; kick loses punch only after mastering = limiter is being driven by summed low-frequency peaks.

**Sub versus mid-bass.** Keep a clean fundamental layer roughly 25–80 Hz and let the mid-bass provide harmonics from roughly 80 Hz upward. A crossover is optional; if layering, inspect phase through the crossover region. Starting filters: sub low-pass 70–120 Hz, mid-bass high-pass 60–120 Hz, slopes 12–24 dB/oct. The overlap should be chosen by ear and phase response, not by matching numeric cutoff values.

If the song is A minor, Camelot 8A, A0 = 27.5 Hz and A1 = 55 Hz. A0 is difficult to reproduce and has little margin above 20 Hz; A1 gives a much more portable fundamental. C major, 8B, offers C1 = 32.70 Hz or C2 = 65.41 Hz. The Camelot relationship indicates harmonic compatibility, while octave choice determines the actual sub frequency. ([Mixed In Key](https://mixedinkey.com/camelot-wheel-/), [AMEI MIDI Specification](https://amei.or.jp/midistandardcommittee/MIDI2.0/MIDI2.0-DOCS/M2-104-UM_v1-0_UMP_and_MIDI_2-0_Protocol_Specification.pdf#page=34))

**Kick/snare relationship.** A snare commonly contributes low body somewhere around 120–250 Hz, shell/body through 250–800 Hz, crack roughly 1.5–5 kHz, and wires/noise above 5 kHz. These are source-dependent ranges. If kick and snare alternate rhythmically, spectral overlap may be harmless; if layered, dynamic control may be necessary.

Procedure: preserve snare body unless it masks bass harmonics. Use −1 to −3 dB broad shaping around 150–400 Hz before narrow cuts. For attack competition with vocals, dynamically attenuate snare 2–5 kHz by 1–3 dB when vocal intelligibility matters. Failure mode: snare sounds large solo but vanishes in mix—its low body may remain while its 2–5 kHz attack is masked.

**Vocals versus mid-bass.** Make the vocal the foreground in roughly 800 Hz–5 kHz during lyric-critical passages. Instead of static scooping the bass by 6 dB, sidechain dynamic EQ on the bass: 800 Hz–2 kHz reduction 1–3 dB for vowel/body separation; 2–5 kHz reduction 1–4 dB for articulation; attack 2–20 ms; release 40–150 ms. If the vocal still fails, reduce the competing source’s broadband level by 1–2 dB.

Failure mode: vocal becomes audible but bass loses identity between words—the detector or release is too slow. Use a faster release or narrower target band.

**Vocals versus hats/cymbals.** The main collision is typically 5–10 kHz. Use arrangement first: fewer hat hits during dense consonants, or velocity reduction of 2–6 MIDI velocity units as an initial test. Then try 1–3 dB level reduction. If necessary, use dynamic high-frequency ducking 1–4 dB, attack 0.5–5 ms, release 20–100 ms.

**Master-level diagnostics.** Do not use LUFS as a spectral-balance target. ITU-R BS.1770 defines measurement; EBU’s −23 LUFS and −1 dBTP are broadcast specifications, not a requirement that bass-music masters remain at those values. Whatever final loudness is chosen, measure true peak after limiting because inter-sample peaks can exceed sampled peaks. ([ITU-R BS.1770-5](https://www.itu.int/rec/R-REC-BS.1770-5-202311-I/en), [EBU R 128](https://tech.ebu.ch/publications/r128/))

A useful diagnostic sequence is: premaster peak no higher than roughly −6 to −3 dBFS **if that headroom simplifies your workflow**; inspect crest factor before and after limiting; then compare at matched LUFS. If drum crest factor collapses by 6–10 dB during mastering and kick/snare definition disappears, the limiter or clipping stage is likely doing too much. There is no universal correct crest-factor target.

**Final collision checklist:** below 60 Hz, usually allow one dominant event; 60–150 Hz, separate fundamental/body by octave, envelope, or dynamic gain; 150–800 Hz, manage cumulative body rather than indiscriminately cutting “mud”; 800 Hz–2 kHz, protect identity; 2–5 kHz, protect foreground articulation; 5–10 kHz, manage sibilance and percussion density; 10–20 kHz, treat as headroom/noise/air rather than a mandatory brightness zone. The auditory system’s critical-band behavior, level-dependent masking, and equal-loudness response support this hierarchy, but the exact numerical EQ and dynamics settings remain production decisions rather than psychoacoustic laws. ([ISO 532-1](https://standards.iteh.ai/catalog/standards/iso/4b1ae786-7030-41f2-a9c4-da3f3db639be/iso-532-1-2017), [Simultaneous Tone-on-Tone Masking](https://pubmed.ncbi.nlm.nih.gov/7108025/), [ISO 226:2023](https://www.iso.org/standard/83117.html))