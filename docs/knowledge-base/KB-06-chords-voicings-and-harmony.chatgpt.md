# Producer-Focused Guide to Harmony, Chord Voicings, and Basslines

## Measurement conventions, notation, and evidence boundaries

This report uses **12-tone equal temperament, A4 = 440 Hz**, and the explicit octave convention **MIDI 60 = C4 (middle C)**. MIDI itself standardizes middle C as note number 60 but does **not** standardize whether software labels it C3, C4, or C5; different DAWs therefore display different octave names for the same MIDI note number. The MIDI note number is the unambiguous reference. ([Why 12 Notes?](https://midi.org/why-12-notes); [MIDI Octave and Note Numbering Standard](https://midi.org/community/midi-specifications/midi-octave-and-note-numbering-standard); [Microtuning and Alternative Intonation Systems](https://midi.org/microtuning-and-alternative-intonation-systems)) Pitch frequency is calculated as \(f=440\times2^{(n-69)/12}\), where \(n\) is MIDI note number; the same logarithmic pitch mapping appears explicitly in Tymoczko's formal treatment of voice leading. ([The Geometry of Musical Chords](https://www.brainmusic.org/EducationalActivitiesFolder/Tymoczko_chords2006.pdf#page=2)) Under the convention used here:

| Note | MIDI | Frequency |
|---|---:|---:|
| C1 | 24 | 32.70 Hz |
| D1 | 26 | 36.71 Hz |
| C2 | 36 | 65.41 Hz |
| D2 | 38 | 73.42 Hz |
| A2 | 45 | 110.00 Hz |
| C3 | 48 | 130.81 Hz |
| D3 | 50 | 146.83 Hz |
| E3 | 52 | 164.81 Hz |
| F3 | 53 | 174.61 Hz |
| G3 | 55 | 196.00 Hz |
| A3 | 57 | 220.00 Hz |
| C4 | 60 | 261.63 Hz |
| A4 | 69 | 440.00 Hz |

Three kinds of numbers appear throughout the guide. **Empirical numbers** come from psychoacoustic experiments or standards—for example, auditory-filter behavior, the relation of roughness to critical bandwidth, and ITU/EBU loudness measurements. **Music-theoretical numbers** are exact structural facts—for example, a minor triad is root +3 +7 semitones, a minor seventh is +10, and D minor maps to Camelot **7A**. **Production heuristics** are deliberately labeled as such: a recommended 150–350 Hz cut, a 10–20 ms compressor attack, or an 8–14 dB crest-factor window is not a psychoacoustic law. This distinction matters because the often-repeated rule that "close chords below C3 are muddy" is useful but is **not an experimentally established C3 threshold**. The underlying physics is continuous: auditory filters broaden in absolute Hz with frequency, nearby partials interact, masking increases, and roughness changes with spectral spacing. Plomp and Levelt's experiments found maximum sensory dissonance when simple-tone separation was roughly one quarter of a critical bandwidth, with perceived consonance increasing as separation approached/exceeded the bandwidth. ([Tonal Consonance and Critical Bandwidth](https://www.mpi.nl/world/materials/publications/levelt/Plomp_Levelt_Tonal_1965.pdf#page=1); [Tonal Consonance and Critical Bandwidth, Conclusions](https://www.mpi.nl/world/materials/publications/levelt/Plomp_Levelt_Tonal_1965.pdf#page=13)) Moore and Glasberg subsequently quantified auditory-filter bandwidths and showed that frequency selectivity remains frequency-dependent well into the low-frequency region. ([Suggested Formulae for Calculating Auditory-Filter Bandwidths and Excitation Patterns](https://pubs.aip.org/asa/jasa/article-abstract/74/3/750/793872/Suggested-formulae-for-calculating-auditory-filter?redirectedFrom=fulltext); [Derivation of Auditory Filter Shapes from Notched-Noise Data](https://www.sciencedirect.com/science/article/pii/037859559090170T))

For loudness, **LUFS** in this guide means ITU-R BS.1770 loudness measurement; **dBTP** means true-peak level measured according to the same family of standards. ([ITU-R BS.1770](https://www.itu.int/rec/R-REC-BS.1770/en); [ITU-R BS.1770-5 Technical Specification](https://www.itu.int/dms_pubrec/itu-r/rec/bs/R-REC-BS.1770-5-202311-I%21%21TOC-HTM-E.htm)) EBU R128's **−23 LUFS** target is a broadcast-program recommendation, not a requirement for electronic-music masters. ([EBU R128](https://tech.ebu.ch/publications/r128); [EBU Loudness](https://tech.ebu.ch/loudness)) Accordingly, later figures such as “−18 to −14 LUFS while arranging” are workflow heuristics, not EBU targets. A useful working reference is:

- **Arrangement-stage stereo bus:** approximately **−18 to −14 LUFS integrated**, peaks **≤ −6 dBFS**, crest factor roughly **10–16 dB**. This preserves enough headroom that chord density and bass masking can be judged before limiting.
- **Premaster:** peaks around **−6 to −3 dBFS/dBTP** are operationally convenient but not a standard.
- **Final master verification:** measure true peak with a BS.1770-compatible meter; **≤ −1 dBTP** is a conservative delivery heuristic and is also the maximum true-peak recommendation associated with common R128 workflows. ([EBU Loudness Working Group PLoud](https://tech.ebu.ch/groups/ploud-old))
- **Chord-bus crest factor:** typically test **8–14 dB** for sustained electronic harmony. Below roughly **6 dB** often indicates heavy compression/clipping; above roughly **16 dB** can indicate transient-heavy plucks that do not maintain harmonic density. These are production heuristics, not perceptual thresholds.

Tempo examples use **4/4**. At **124 BPM**, one quarter note is **483.9 ms**, an eighth is **241.9 ms**, a sixteenth is **121.0 ms**, and one 4/4 bar is **1.935 s**. At **128 BPM**, the corresponding values are **468.75, 234.38, 117.19, and 1,875 ms**. These values matter when choosing envelope releases, chord-gate lengths, bass note lengths, and harmonic rhythm.

Camelot notation follows the Mixed In Key system, in which **A = minor**, **B = major**, adjacent numbers indicate closely related keys, and switching between the same number's A/B side gives the relative minor/major pairing. ([Interactive Camelot Wheel: Compatible Keys](https://mixedinkey.com/camelot-wheel/0/); [Harmonic Mixing Explained: Keys & Camelot Notation](https://mixedinkey.com/wiki/harmonic-mixing-explained-everything-you-need-to-know/)) Thus D minor = **7A**, F major = **7B**, G minor = **6A**, A minor = **8A**, and C major = **8B**.

The six H2 sections in this report are intentionally designed as self-contained retrieval units. They are kept approximately within the requested **600–1,400-word** range; exact token count depends on the tokenizer, but this corresponds approximately to the requested sub-1,800-token chunking target for typical English technical prose.

## Chord vocabulary, extensions, inversions, and smooth voice leading

### Physics/Theory Why

A chord is not merely a pitch-class set; its **register, inversion, doubling, spacing, timbre, and connection to adjacent chords** strongly determine perception. Tymoczko formalizes voice leading as mappings between the individual tones of successive chords and notes that many Western styles favor connections that move voices short distances while preserving common tones and avoiding unnecessary crossings. ([The Geometry of Musical Chords](https://pubmed.ncbi.nlm.nih.gov/16825563/); [The Geometry of Musical Chords, Full PDF](https://www.brainmusic.org/EducationalActivitiesFolder/Tymoczko_chords2006.pdf#page=2)) In jazz-oriented harmony, thirds and sevenths often function as “guide tones” because they identify chord quality and frequently connect to the next harmony by common tone, semitone, or whole tone; one published analytical definition calls a two-note guide-tone connection smooth when each voice moves no more than **2 semitones** and total displacement is no more than **4 semitones**. ([Guide-Tone Space: Navigating Voice-Leading Syntax in Tonal Jazz](https://mtosmt.org/issues/mto.19.25.2/mto.19.25.2.smither.php); [Guide-Tone Space, HTML Version](https://mtosmt.org/issues/mto.19.25.2/mto.19.25.2.smither.html)) That is a useful measurable criterion for electronic voicing even though it is not a universal compositional law.

The core interval formulas are:

| Chord type | Semitones above root | D-root example |
|---|---|---|
| Minor triad | 0, 3, 7 | D–F–A |
| Major triad | 0, 4, 7 | D–F♯–A |
| sus2 | 0, 2, 7 | D–E–A |
| sus4 | 0, 5, 7 | D–G–A |
| Power chord | 0, 7 | D–A |
| minor 7 | 0, 3, 7, 10 | D–F–A–C |
| dominant 7 | 0, 4, 7, 10 | D–F♯–A–C |
| major 7 | 0, 4, 7, 11 | D–F♯–A–C♯ |
| minor 9 | 0, 3, 7, 10, 14 | D–F–A–C–E |
| minor 11 | 0, 3, 7, 10, 14, 17 | D–F–A–C–E–G |

Extensions do not need to be placed literally one third above the previous chord tone. Electronic and jazz voicings often omit roots/fifths from the chord instrument because the bass establishes the root and the fifth adds little chord-quality information; thirds and sevenths are structurally more diagnostic. ([Guide-Tone Space: Navigating Voice-Leading Syntax in Tonal Jazz](https://mtosmt.org/issues/mto.19.25.2/mto.19.25.2.smither.php))

### Exact Step-by-Step Procedure

Use **D minor / Camelot 7A** as a working example. Begin with a close D-minor triad above the muddy region: **D3–F3–A3 = MIDI 50–53–57**. To create inversions without changing pitch classes:

First inversion: **F3–A3–D4 = 53–57–62**.
Second inversion: **A3–D4–F4 = 57–62–65**.

For a sustained electronic pad, compare each candidate next chord against the current voicing. Keep common notes fixed. Move each remaining voice by the smallest musically valid interval. For Dm → B♭, instead of jumping all voices downward to B♭2–D3–F3, use:

Dm: **D3–F3–A3 = 50–53–57**
B♭: **D3–F3–B♭3 = 50–53–58**

Two voices remain fixed; one moves **+1 semitone**. This is far smoother than three parallel root-position voices and strongly satisfies short-distance voice-leading principles. ([The Geometry of Musical Chords](https://www.brainmusic.org/EducationalActivitiesFolder/Tymoczko_chords2006.pdf#page=2))

For Dm7 → Gm7, try:

Dm7: **F3–A3–C4–D4 = 53–57–60–62**
Gm7: **F3–G3–B♭3–D4 = 53–55–58–62**

The voice movements are **0, −2, −2, 0 semitones** after optimal correspondence. Maximum individual movement = **2 semitones**.

For sus harmony, do not treat “sus” as automatically unresolved. Modern popular/electronic harmony frequently uses suspended structures as stable sonorities. A Dsus2 pad can be **A2–D3–E3–A3 = 45–50–52–57**, while Dsus4 can be **A2–D3–G3–A3 = 45–50–55–57**. Add the third only when you want to disambiguate major/minor.

Power chords are especially useful under distorted or spectrally dense timbres because eliminating the third removes one important source of mode specification. For a D5 chord, use **D2–A2–D3 = 38–45–50** rather than D1–A1 if a dense kick/sub occupies 35–70 Hz.

### Parameter Ranges

For pad/chord voicings, a practical heuristic is to place the **lowest non-bass chord voice around C3–A3 (130.8–220 Hz)** and most thirds, sevenths, ninths, and suspensions between **C3 and C5 (130.8–523.3 Hz)**. If the bass independently carries D1 or D2, the chord root can be omitted.

Use **0–2 semitones per inner voice** wherever smoothness is desired; **3–5 semitones** deliberately increases harmonic motion; larger parallel shifts produce a more block-like effect. These are arrangement heuristics, though short voice-leading paths are supported theoretically and analytically. ([The Geometry of Musical Chords](https://pubmed.ncbi.nlm.nih.gov/16825563/); [Guide-Tone Space: Navigating Voice-Leading Syntax in Tonal Jazz](https://mtosmt.org/issues/mto.19.25.2/mto.19.25.2.smither.html))

At **124 BPM**, sustained hypnotic chords can change every **1 bar = 1.935 s**, every **2 bars = 3.871 s**, or every **2 beats = 967.7 ms**. For plucks, note lengths of **1/8–1/4 note = 242–484 ms** give enough pitch duration for chord quality to register while leaving rhythmic gaps.

### Common Failure Modes & Diagnosis

If extensions sound “wrong,” first inspect **semitone clusters**, not the chord label. A minor ninth whose 9th is voiced one semitone above a chord tone can create strong local roughness depending on timbre. Move the extension up **12 semitones** before deleting it.

If every chord sounds disconnected, calculate voice displacement. A progression whose voices repeatedly jump **5–12 semitones** can often be revoiced to hold one or two common tones and move the others **0–2 semitones**.

If the progression loses its root identity after smooth revoicing, the upper voices may be excellent while the bass is under-defining the harmony. Restore explicit bass roots, or deliberately embrace slash/pedal harmony as described next.

## Bass-root locking, slash chords, and why low close voicings become muddy

### Physics/Theory Why

“Bass root locking” means the bass plays the chord's harmonic root when the upper harmony changes: D under Dm, B♭ under B♭, C under C, and so forth. This maximizes agreement between the bass layer and chord symbol. A **slash chord** intentionally separates them: Dm/A means a D-minor harmony with A in the bass; B♭/D places D under a B♭ triad. Contemporary popular-music theory explicitly treats bass and harmony as partially separable perceptual layers, particularly in pedal-point passages. ([Chord Tone or Harmonic-Bass Divorce? An Enactive Approach to Hearing Pedals in Popular Music](https://mtosmt.org/issues/mto.25.31.4/mto.25.31.4.hudson_wang.html); [Alternate HTML Version](https://www.mtosmt.org/issues/mto.25.31.4/mto.25.31.4.hudson_wang.html))

The physical reason low chords become congested is not “bass frequencies are bad”; it is that the **absolute Hz spacing between equal-tempered notes becomes smaller as pitch descends**, while auditory filtering and interactions among fundamentals and partials create stronger spectral crowding. Plomp and Levelt linked sensory dissonance to interactions of partials within critical bandwidths. ([Tonal Consonance and Critical Bandwidth](https://www.mpi.nl/world/materials/publications/levelt/Plomp_Levelt_Tonal_1965.pdf#page=1); [Conclusions](https://www.mpi.nl/world/materials/publications/levelt/Plomp_Levelt_Tonal_1965.pdf#page=13)) Moore/Glasberg auditory-filter research gives the more modern frequency-selectivity framework. ([Suggested Formulae for Calculating Auditory-Filter Bandwidths and Excitation Patterns](https://pubs.aip.org/asa/jasa/article-abstract/74/3/750/793872/Suggested-formulae-for-calculating-auditory-filter?redirectedFrom=fulltext); [Derivation of Auditory Filter Shapes from Notched-Noise Data](https://www.sciencedirect.com/science/article/pii/037859559090170T))

Consider a close C-major chord:

**C2 = 65.41 Hz, E2 = 82.41 Hz, G2 = 98.00 Hz.**

The adjacent fundamental spacings are only **17.00 Hz** and **15.59 Hz**. Move exactly the same chord one octave higher:

**C3 = 130.81 Hz, E3 = 164.81 Hz, G3 = 196.00 Hz.**

Now the separations are **34.00 Hz** and **31.19 Hz**. The musical intervals are identical, but their physical spacing in Hz doubled. Since complex synth notes also contain harmonics at integer-related multiples of their fundamentals, numerous partial pairs compete within overlapping auditory filters. That produces masking/roughness and reduces the perceptual independence of inner voices.

Therefore, **C3 = 130.81 Hz is not a scientific cliff**. It is a useful production landmark. Calling it a “low-interval limit” is a heuristic extrapolation from psychoacoustic behavior. The evidence supports register-dependent roughness and auditory filtering; it does not establish “all close thirds below C3 are muddy.” Experimental work comparing chord registers likewise finds lower-register chord consonance can decrease in ways predicted partly by roughness. ([Register Impacts Perceptual Consonance Through Roughness and Sharpness](https://www.researchgate.net/publication/357144418_Register_impacts_perceptual_consonance_through_roughness_and_sharpness))

### Exact Step-by-Step Procedure

For a D-minor track, begin with the bass root at **D1 = MIDI 26 = 36.71 Hz** or **D2 = MIDI 38 = 73.42 Hz**, depending on whether the sound is sub-dominant or mid-bass dominant.

Do **not** initially stack D–F–A immediately above D1. Instead:

Bass: **D1 = 26 / 36.71 Hz**
Chord: **A2–D3–F3–A3 = 45–50–53–57 / 110–146.8–174.6–220 Hz**

The lowest chord interval above the bass is now **19 semitones**, leaving spectral space between the sub fundamental and harmony.

For B♭ in the same progression:

Bass-root locked: **B♭1 = MIDI 34 = 58.27 Hz**
Upper chord: **F3–B♭3–D4 = 53–58–62**

For a slash version B♭/D:

Bass: **D1 = 26**
Upper chord: **F3–B♭3–D4 = 53–58–62**

The second version creates pedal-like continuity because D remains the low anchor while the upper structure changes.

### Parameter Ranges

For bass fundamentals in club-oriented electronic production, **~35–80 Hz** is a practical sub/bass-root range; exact audibility depends strongly on playback system and timbre. Keep most independent upper-chord fundamentals **above ~130–180 Hz** if the patch is harmonically rich.

If a chord still masks the bass, use a high-pass filter on the chord bus around **80–160 Hz**, typically **12–24 dB/octave**. The exact cutoff is arrangement-dependent: filtering a D3 fundamental at 146.8 Hz with a 150-Hz HPF obviously alters the voicing itself, so use spectrum + listening rather than a fixed number.

A dynamic-EQ alternative is a **1–4 dB** reduction in roughly **120–300 Hz**, Q around **0.7–2**, attack **5–30 ms**, release **80–250 ms**, triggered by bass activity. These are production heuristics, not psychoacoustic constants.

For kick-to-bass or kick-to-chord ducking at 124–128 BPM, start at **0–10 ms attack** and **80–180 ms release**. At 124 BPM, a sixteenth note is **121 ms**; at 128 BPM it is **117 ms**, making that range rhythmically meaningful rather than arbitrary.

### Common Failure Modes & Diagnosis

If the mix is muddy only when chords enter, soloing the bass is misleading. Analyze **bass + chord together**. Look for sustained energy simultaneously occupying roughly **60–250 Hz**. Bypass all master compression before diagnosing.

If root motion disappears, you may have overused slash chords. Compare the bass MIDI against chord roots. If D remains under Dm → B♭ → C for four bars, you are creating **pedal harmony**, not root-locked triadic harmony; that can be intentional and is analytically recognized as a separate bass/harmony layer. ([Chord Tone or Harmonic-Bass Divorce? Full PDF, Page 16](https://www.mtosmt.org/issues/mto.25.31.4/mto.25.31.4.hudson_wang.pdf#page=16); [Page 4](https://www.mtosmt.org/issues/mto.25.31.4/mto.25.31.4.hudson_wang.pdf#page=4))

If opening the voicing fixes mud without EQ, the problem was primarily **register/spacing**. If opening it does not, inspect oscillator unison, distortion, and long release tails: a 7–12-voice saw patch can create much more 100–500 Hz spectral density than the same MIDI chord played by three sine-like partial structures.

## Dark and hypnotic electronic progressions, modal mixture, and pedal harmony

### Physics/Theory Why

Dark/hypnotic harmony often depends less on “minor = dark” than on **restricted pitch collections, repetitive harmonic rhythm, common tones, semitone relations, and ambiguous bass/harmony hierarchy**. Popular-music scholarship shows that modal organization—including Aeolian, Phrygian, Dorian, Mixolydian, and mixtures among them—can function without common-practice dominant–tonic syntax. ([Making Sense of Rock's Tonal Systems](https://www.mtosmt.org/classic/mto.04.10.4/mto.04.10.4.w_everett.html); [Scalar Shift in Popular Music](https://www.mtosmt.org/issues/mto.11.17.4/mto.11.17.4.temperley.php)) Modal mixture can be understood as importing pitch/chord material from another scalar collection while retaining a pitch center. ([Scale Systems and Large-Scale Form in the Music of Yes](https://www.mtosmt.org/issues/mto.15.21.1/mto.15.21.1.clement.html); [Alternate Web Version](https://mtosmt.org/issues/mto.15.21.1/mto.15.21.1.clement.php)) Pedal points allow upper structures to change while the low pitch continues as an independent perceptual layer. ([Chord Tone or Harmonic-Bass Divorce? An Enactive Approach to Hearing Pedals in Popular Music](https://mtosmt.org/issues/mto.25.31.4/mto.25.31.4.hudson_wang.html); [Full PDF](https://www.mtosmt.org/issues/mto.25.31.4/mto.25.31.4.hudson_wang.pdf#page=16))

### Exact Step-by-Step Procedure: i–VI–VII

In **D minor, Camelot 7A**, use:

**Dm → B♭ → C → Dm**
Roman numerals: **i–VI–VII–i**
MIDI roots: **D = 26/38, B♭ = 34/46, C = 36/48**

At **124 BPM**, program one chord per bar:

Bar 1 beats 1–4: Dm
Bar 2 beats 1–4: B♭
Bar 3 beats 1–4: C
Bar 4 beats 1–4: Dm

Total loop = **4 × 1.935 = 7.742 s**.

Use smooth upper voicings:

Dm: **F3–A3–D4 = 53–57–62**
B♭: **F3–B♭3–D4 = 53–58–62**
Cadd9: **E3–G3–D4 = 52–55–62**
Dm: **F3–A3–D4 = 53–57–62**

Notice that D4 is held for the entire loop; upper displacement is small. Tonal ambiguity in cyclic popular progressions can be strongly influenced by melodic emphasis rather than chord sequence alone. ([Tonal Ambiguity in Popular Music’s Axis Progressions](https://www.mtosmt.org/ojs/index.php/mto/article/view/308))

### Exact Step-by-Step Procedure: i–♭II Phrygian

In D Phrygian, the defining pitch is **E♭ (♭2)**:

**Dm → E♭ → Dm**

Use a two-bar alternation at **126 BPM**:

Bar 1: Dm
Bar 2 beats 1–2: E♭
Bar 2 beats 3–4: Dm

At 126 BPM, quarter = **476.19 ms**, half-note = **952.38 ms**, bar = **1.905 s**.

Voicings:

Dm: **A2–D3–F3 = 45–50–53**
E♭: **B♭2–E♭3–G3 = 46–51–55**

Bass can alternate **D2 73.42 Hz → E♭2 77.78 Hz**, producing only a **1-semitone** root shift. Phrygian ♭II is an established modal resource in popular/rock harmony rather than merely a cinematic cliché. ([Scale Systems and Large-Scale Form in the Music of Yes, Supplementary Examples](https://mtosmt.org/issues/mto.15.21.1/clement_examples.pdf#page=2); [Scalar Shift in Popular Music](https://www.mtosmt.org/issues/mto.11.17.4/mto.11.17.4.temperley.php))

### Exact Step-by-Step Procedure: i–iv–v

In natural minor:

**Dm → Gm → Am → Dm**

At 120 BPM, use two beats per chord:

Bar 1 beats 1–2: Dm
Bar 1 beats 3–4: Gm
Bar 2 beats 1–2: Am
Bar 2 beats 3–4: Dm

This preserves a minor v rather than using A major/A7, avoiding the C♯ leading tone and maintaining Aeolian color. Everett notes that genuinely Aeolian procedures characteristically permit a minor dominant rather than requiring major V. ([Making Sense of Rock’s Tonal Systems](https://www.mtosmt.org/issues/mto.04.10.4/mto.04.10.4.w_everett.html))

### Modal interchange

Start in D minor and borrow a D-major or D-Dorian color only when the melody supports it. Example:

**Dm → G → B♭ → Dm**

G major introduces **B natural**, giving Dorian coloration against a D center. Keep the B natural away from a simultaneously sustained B♭ vocal unless the semitone clash is intentional.

A second option is:

**Dm → B♭ → Gm → A**

The A-major chord introduces **C♯**, borrowing harmonic-minor dominant function. That one chromatic pitch produces much stronger directional pull than the natural-minor Am.

### Pedal-point bass

Hold **D1 = 36.71 Hz** for four bars while upper harmony moves:

Dm/D → B♭/D → C/D → Gm/D.

This is not “wrong bass.” Popular-music theory explicitly models pedal passages as harmony changing over a held bass, and recent work emphasizes that listeners can perceptually prioritize either layer. ([Chord Tone or Harmonic-Bass Divorce? An Enactive Approach to Hearing Pedals in Popular Music](https://www.mtosmt.org/issues/mto.25.31.4/mto.25.31.4.hudson_wang.html); [Full PDF](https://www.mtosmt.org/issues/mto.25.31.4/mto.25.31.4.hudson_wang.pdf#page=16))

### Parameter Ranges

Hypnotic harmonic rhythm: **0.5–4 bars per chord** at **110–135 BPM**. Faster changes of **1–2 beats** create forward motion; slower **2–8-bar pedals** increase stasis.

Pad attack: **20–150 ms**. Release: **250–2,000 ms**, but keep the release under roughly one full chord duration unless intentional overlap is desired. At 124 BPM, one bar is **1,935 ms**.

Keep bass notes **0.5–1.5 dB** perceptually below where they obscure the kick rather than enforcing a fixed fader offset; spectral balance matters more than raw fader position. For objective staging, maintain the combined bass/chord bus peak roughly **−12 to −6 dBFS** before mastering.

### Common Failure Modes & Diagnosis

If i–VI–VII sounds major rather than minor, inspect the melody. Axis-like loops can acquire tonal meaning from melodic emphasis, and tonal center is not guaranteed by chord labels alone. ([Consonance and Dissonance of Simultaneous Trichords in Western Music: A Listening Experiment to Test Models of Harmonicity and Roughness](https://www.researchgate.net/publication/370566899_Consonance_and_Dissonance_of_Simultaneous_Trichords_in_Western_Music_A_Listening_Experiment_to_Test_Models_of_Harmonicity_and_Roughness); [Tonal Ambiguity in Popular Music’s Axis Progressions](https://www.mtosmt.org/ojs/index.php/mto/article/view/308))

If i–♭II sounds merely “wrong,” check whether E♭ is being contradicted by an E-natural vocal or synth line. A sustained simultaneous E/E♭ pair is a semitone collision; move one line, revoice it by an octave, or exploit it deliberately.

If a pedal becomes harmonically static, change the **upper guide tones**, not necessarily the bass. A static D1 under moving thirds/sevenths can produce strong harmonic motion without sub-bass retriggering.

## Harmonizing an acapella whose melody implies chord changes

### Physics/Theory Why

The wrong way to harmonize an acapella is to select a scale, choose any diatonic loop, and force the vocal through it. Melody can establish or contradict tonal interpretation, and popular-music analysis documents cases where the melody and accompaniment form partly independent harmonic layers. ([An Idiom of Melodic-Harmonic Divorce: Sub-Circle Motion in Popular Music](https://mtosmt.org/issues/mto.22.28.2/mto.22.28.2.reed.php); [Consonance and Dissonance of Simultaneous Trichords in Western Music](https://www.researchgate.net/publication/370566899_Consonance_and_Dissonance_of_Simultaneous_Trichords_in_Western_Music_A_Listening_Experiment_to_Test_Models_of_Harmonicity_and_Roughness)) A vocal note can function as a chord root, third, fifth, seventh, ninth, suspension, passing tone, neighbor tone, or genuinely conflicting pitch. The critical producer task is therefore **time-local classification**: which vocal notes are structurally accented and long enough to constrain the chord?

The more metrically accented and longer a melody note is, the more cautiously it should be harmonized. This is a production rule derived from tonal/harmonic practice, not a hard psychoacoustic threshold. Short passing notes can tolerate temporary non-chord status; a 600-ms sustained note on beat 1 usually deserves more harmonic weight than a 90-ms pickup.

### Exact Step-by-Step Procedure

First determine the vocal's tuning and pitch center. Do not infer the key from the first note. Extract or manually label sustained notes at phrase starts, phrase ends, long syllables, and metrically strong positions.

At **124 BPM**, use the following duration categories:

**<120 ms:** approximately a sixteenth note or shorter; often treat as ornamental.
**120–240 ms:** sixteenth-to-eighth region; inspect context.
**240–500 ms:** eighth-to-quarter; meaningful harmonic candidate.
**>500 ms:** quarter note or longer; treat as structurally important unless clearly a suspension.

Next create a bar/beat map. Example:

Bar 1 beat 1: vocal F4, 720 ms
Bar 1 beat 3: vocal A4, 410 ms
Bar 2 beat 1: vocal B♭4, 680 ms
Bar 3 beat 1: vocal C5, 900 ms
Bar 4 beat 1: vocal A4, 600 ms

Candidate harmonies in D minor:

F4 can be **3rd of Dm**, **5th of B♭**, root of F.
A4 can be **5th of Dm**, **3rd of F**, root of Am.
B♭4 can be **root of B♭**, **3rd of Gm**, or ♭6 color over Dm.
C5 can be **root of C**, **minor 7th of Dm**, or 11th of Gm.

Build the progression that makes the **strongest vocal notes chord tones or controlled extensions**, while allowing weak notes to function as passing/neighbor tones.

For the melody above, Dm → B♭ → C → Dm works naturally:

Bar 1 F/A over Dm.
Bar 2 B♭ over B♭.
Bar 3 C over C.
Bar 4 A over Dm.

Now test voice-leading. Instead of placing root-position triads under the singer, choose upper chord notes around the vocal register carefully. If the singer is around **F4–C5 = 349–523 Hz**, keep accompaniment voicing either distinctly below, e.g. **F3–D4**, or above, e.g. **A4–D5**, rather than clustering multiple sustained synth tones within a semitone or whole tone of the lead unless intended.

For an F4 vocal over Dm, try chord voices **D3–A3–D4** and let the vocal supply F. That removes a doubled F and reduces spectral masking around **349 Hz**.

### Parameter Ranges

Treat sustained accented melody notes as preferred chord members using this priority:

**Root / 3rd / 5th:** lowest harmonic risk.
**7th / 9th:** moderate color; verify resolution/context.
**11th / sus4:** potentially stable in modal/electronic textures, but inspect collisions with a major 3rd.
**♭9 or simultaneous chromatic semitone:** high tension; use intentionally.

The hierarchy is contextual, not universal. Contemporary popular music frequently allows melodic-harmonic “divorce,” where melody and nominal chord layer imply somewhat different structures. ([An Idiom of Melodic-Harmonic Divorce: Sub-Circle Motion in Popular Music](https://mtosmt.org/issues/mto.22.28.2/mto.22.28.2.reed.php); [Chord Tone or Harmonic-Bass Divorce? An Enactive Approach to Hearing Pedals in Popular Music](https://mtosmt.org/issues/mto.25.31.4/mto.25.31.4.hudson_wang.html))

When retuning is necessary, keep manual pitch correction of expressive sustained notes conservative: roughly **±10–25 cents** often preserves natural variation; larger corrections may be required for genuinely mistuned material, but there is no universal cents threshold for “in tune.” Avoid using pitch correction to force a vocal note into a chord that contradicts the melodic phrase.

For chord changes, start by testing **one chord per bar**, then split only where accented melody notes require it. At 124 BPM, changing on beats **1 and 3** means harmonic events every **967.7 ms**.

### Common Failure Modes & Diagnosis

**Failure: the chord fits the scale but fights the vocal.** Inspect the exact sustained melody note. If a vocalist holds F over an A-major chord containing C♯, F is ♭6/♯5 relative to A and may create unintended tension. Change A to Am, Dm/F, or another chord whose third/seventh relationship matches the phrase.

**Failure: every vocal note is being harmonized.** This creates excessive chord changes. Ignore short unaccented passing notes first; preserve changes around long/strong notes.

**Failure: a sustained vocal note disappears when the pad enters.** This may be spectral masking rather than harmonic conflict. Dynamic-EQ the pad around the vocalist's fundamental/strong harmonic region by **1–3 dB**, Q **1–3**, attack **5–20 ms**, release **60–200 ms**. Diagnose in the full mix, not by chord labels.

**Failure: melody seems to imply a different tonic than the loop.** Do not automatically “correct” it. Research on popular harmony documents tonal ambiguity and melodic-harmonic stratification as legitimate organizing principles. ([Tonal Ambiguity in Popular Music’s Axis Progressions](https://www.mtosmt.org/ojs/index.php/mto/article/view/308); [An Idiom of Melodic-Harmonic Divorce: Sub-Circle Motion in Popular Music](https://www.mtosmt.org/issues/mto.22.28.2/mto.22.28.2.reed.html)) Test whether the apparent clash repeats consistently across phrases; repeated structural divergence may be the musical identity of the acapella rather than an error.

## Production validation, mix targets, and a repeatable diagnostic workflow

Harmony decisions should survive four tests: **pitch-class compatibility, register spacing, temporal articulation, and spectral audibility**. A theoretically valid B♭maj9 can still fail if its lowest voices occupy 58–150 Hz alongside the bass; an acoustically clean voicing can still fail if its C♯ contradicts a sustained C-natural vocal.

### Physics/Theory Why

The auditory system does not parse MIDI notes independently. Components interact through frequency selectivity, beating/roughness, masking, and stream segregation. The Plomp–Levelt results show that spectral spacing matters to consonance, while auditory-filter research formalizes frequency-dependent selectivity. ([Tonal Consonance and Critical Bandwidth](https://www.mpi.nl/world/materials/publications/levelt/Plomp_Levelt_Tonal_1965.pdf#page=1); [Suggested Formulae for Calculating Auditory-Filter Bandwidths and Excitation Patterns](https://pubs.aip.org/asa/jasa/article-abstract/74/3/750/793872/Suggested-formulae-for-calculating-auditory-filter?redirectedFrom=fulltext)) Voice-leading research independently shows that short note-to-note motion and common tones provide strong structural continuity. ([The Geometry of Musical Chords](https://pubmed.ncbi.nlm.nih.gov/16825563/); [Voice Leadings as Generalized Key Signatures: A Rational Reconstruction of Western Musical Notation](https://www.mtosmt.org/classic/mto.05.11.4/mto.05.11.4.tymoczko.pdf#page=2)) Consequently, the most effective fix for a muddy progression may be neither EQ nor chord substitution: it may be moving one chord voice up an octave.

Loudness measurements must also be interpreted correctly. ITU-R BS.1770 specifies methods for program loudness and true peak; it does not prescribe an electronic-music artistic loudness target. ([ITU-R BS.1770](https://www.itu.int/rec/R-REC-BS.1770/en); [ITU-R BS.1770-5](https://www.itu.int/rec/R-REC-BS.1770-5-202311-I/en)) EBU R128's −23 LUFS recommendation serves broadcast normalization and should not be misrepresented as a streaming-mastering requirement. ([EBU R128](https://tech.ebu.ch/publications/r128))

### Exact Step-by-Step Procedure

**Pitch pass:** Disable effects with strong pitch consequences—chorus, frequency shifting, resonant delay feedback—and listen to vocal + dry chords + bass. Mark every sustained vocal/chord semitone.

**Register pass:** Note the lowest pitch in every chord. If more than two independent pitched voices are below **C3/MIDI 48/130.81 Hz**, open the voicing. As a first attempt, transpose the middle chord tone **+12 semitones**. This is a heuristic trigger, not an empirical threshold.

**Bass pass:** Choose explicitly between root-locked and pedal/slash behavior. Write the intended bass notes on paper or MIDI: e.g. D1–B♭1–C2–D1 versus D1–D1–D1–D1. If the emotional result differs, the problem is harmonic hierarchy, not mixing.

**Voice-leading pass:** Compute semitone movement for each upper voice. For smooth electronic pads, target most voices at **0–2 semitones** per change and preserve common tones. If every voice moves **5–7 semitones**, test inversions.

**Timing pass:** At 124 BPM, compare pad release against **121 ms sixteenth, 242 ms eighth, 484 ms quarter, 968 ms half-note, 1.935 s bar**. If the release exceeds the interval between chord changes, previous-chord tones overlap the next chord. That can turn a clean progression into momentary 7ths, ♭9s, or clusters.

**Spectrum pass:** Inspect 20–500 Hz. If bass definition disappears, first mute chord voices below C3. If clarity returns, revoice rather than immediately EQ.

**Dynamics pass:** With limiting disabled, aim heuristically for chord/bass subgroup peaks around **−12 to −6 dBFS** and leave the stereo mix comfortably below clipping. Evaluate loudness only after arrangement balance is stable.

### Parameter Ranges

For harmonic-bus compression, begin conservatively: ratio **1.5:1–3:1**, attack **10–40 ms**, release **80–300 ms**, gain reduction **1–4 dB**. Very fast attack (**<2–5 ms**) can suppress pluck transients and decrease apparent articulation; this effect depends on compressor topology.

For chord-bus cleanup, HPF **60–160 Hz**, slope **12–24 dB/oct**. Do not remove fundamentals merely to match a preset number.

For mud control, test broad attenuation of **1–3 dB at 150–350 Hz**, Q **0.5–1.5** only after voicing changes. If the EQ needs **6–10 dB** to make the harmony intelligible, suspect arrangement/register first.

For stereo pads, maintain mono compatibility below roughly **80–150 Hz** as a practical production heuristic; root bass and kick generally benefit from stable low-frequency summation.

For final monitoring comparisons, loudness-match alternatives to within roughly **0.5 LU**; otherwise the louder version can bias subjective preference. Use a BS.1770-compatible loudness meter for repeatable comparison. ([ITU-R BS.1770](https://www.itu.int/rec/R-REC-BS.1770/en))

### Common Failure Modes & How to Diagnose Them

**“The bass is muddy.”** Mute chords. If bass becomes clear, the bass patch is not necessarily the problem. Restore chords one voice at a time and identify the first note that masks it.

**“The chord is too dark.”** Determine whether “dark” means low spectral centroid, minor/modal pitch content, or reduced transient energy. Move one chord voice +12 semitones before boosting treble.

**“The progression lacks movement.”** Check harmonic rhythm and voice-leading separately. A four-bar pedal with 0–1 semitone upper movement is intentionally static; changing chords every half-bar with large root movement produces a different perceptual regime.

**“The vocal clashes only occasionally.”** Find exact timestamps and durations. A 90-ms passing clash is different from a 900-ms accented sustained clash. Resolve the latter first.

**“The master sounds harmonically smeared.”** Bypass the limiter. Excessive limiting reduces crest factor and can increase low-mid density through intermodulation/saturation behavior. Compare at equal LUFS before blaming harmony.

The core producer rule is therefore measurable: **place independent low voices farther apart in register; keep sustained upper voices close in voice-leading distance; let the bass root change only when you want root motion; use slash/pedal bass intentionally; and treat long, accented vocal notes as stronger harmonic constraints than brief passing notes.** The psychoacoustic basis for low-register caution is empirical, but the exact C3 boundary, EQ values, compressor time constants, loudness windows, and spacing rules above are explicitly **production heuristics**, not falsely precise laws.