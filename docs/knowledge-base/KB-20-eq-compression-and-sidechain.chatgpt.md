# Mixing Processors Manual: Quantitative EQ, Compression, Sidechain, Saturation, and Clipping

## Measurement Conventions, Reference Math, and Decision Rules

This manual separates **physical/DSP relationships** from **recommended starting settings**. A physical relationship is mathematically defined or standardized; a starting setting is an engineering heuristic that must be validated against the actual waveform, arrangement, monitoring level, and downstream processing. Dynamic-range compressors are nonlinear systems with memory, so two compressors displaying the same threshold, ratio, attack, and release can behave differently because detector topology, envelope smoothing, knee implementation, program dependence, and feed-forward/feedback architecture differ. ([Digital Dynamic Range Compressor Design—A Tutorial and Analysis](https://aes.org/publications/elibrary/elibrary-page/?id=16354), [Full PDF](https://eecs.qmul.ac.uk/~josh/documents/2012/GiannoulisMassbergReiss-dynamicrangecompression-JAES2012.pdf#page=1))

**Level conventions.** `dBFS` refers to digital sample amplitude relative to full scale; `dBTP` refers to reconstructed continuous-time true peak rather than merely the largest stored sample. ITU-R BS.1770 explicitly distinguishes sample peaks from true peaks and specifies oversampled true-peak measurement; compliant meters report dBTP. ([ITU-R BS.1770](https://www.itu.int/rec/R-REC-BS.1770/en), [ITU-R BS.1770-5 Technical Specification](https://www.itu.int/dms_pubrec/itu-r/rec/bs/R-REC-BS.1770-5-202311-I%21%21PDF-E.pdf#page=21)) `LUFS` refers to loudness measured according to the BS.1770 family of algorithms. EBU Mode uses 400 ms Momentary, 3 s Short-Term, and start-to-stop Integrated loudness measurements. ([EBU Loudness](https://tech.ebu.ch/loudness), [EBU Tech 3341](https://tech.ebu.ch/files/live/sites/tech/files/shared/tech/tech3341.pdf#page=1)) EBU R128's `−23 LUFS` programme target and `−1 dBTP` production ceiling are broadcast-production standards, **not universal music-mastering targets**. ([EBU R128](https://tech.ebu.ch/publications/r128/), [EBU Tech 3343](https://tech.ebu.ch/docs/tech/tech3343.pdf#page=43))

For this manual, **crest factor** means:

\[
CF_{dB}=20\log_{10}(A_{peak}/A_{RMS})
\]

or, when both quantities already use the same dB reference, approximately `peak level − RMS level`. Use crest factor locally on kick, snare, drum bus, bass bus, or premaster to determine whether clipping/compression is reducing transients rather than relying only on LUFS.

**Suggested level checkpoints — engineering starting points, not standards:**

| Stage | Suggested working target | Diagnostic purpose |
|---|---:|---|
| Individual channel pre-processing | peaks `−18 to −6 dBFS` | avoids needless internal level buildup |
| Drum/bass bus before clipping | peaks `−10 to −4 dBFS`; CF `6–14 dB` | establishes peak reserve |
| Premaster before final limiter | peaks `−6 to −3 dBFS`; typically `−18 to −11 LUFS-I` | preserves limiter headroom |
| Dense electronic final master | often `−14 to −8 LUFS-I`, genre-dependent | **suggested range only**, not a standard |
| Conservative PCM true-peak ceiling | `≤−1 dBTP` | reduces inter-sample-over risk; matches EBU PCM production ceiling ([EBU Tech 3343](https://tech.ebu.ch/docs/tech/tech3343.pdf#page=43)) |

A useful gain-matching rule is to compare every processor bypassed versus active within approximately `±0.2–0.5 dB` perceived level. Otherwise, louder output can bias the evaluation toward the processed version.

**Tempo math is physical.** One quarter note lasts:

\[
T_q=\frac{60000}{BPM}\text{ ms}
\]

Then `1/8 = Tq/2`, `1/16 = Tq/4`, dotted `1/8 = 0.75Tq`, and `1/8-triplet = Tq/3`.

| BPM | Quarter | Eighth | Sixteenth | Dotted eighth |
|---:|---:|---:|---:|---:|
| 120 | 500.0 ms | 250.0 | 125.0 | 375.0 |
| 128 | 468.8 | 234.4 | 117.2 | 351.6 |
| 140 | 428.6 | 214.3 | 107.1 | 321.4 |
| 150 | 400.0 | 200.0 | 100.0 | 300.0 |
| 174 | 344.8 | 172.4 | 86.2 | 258.6 |

These values are **musical grid references**, not mandatory compressor release times. Envelope followers are program-dependent in many compressor designs, and manufacturer time constants may represent different points on the detector's exponential response. ([Digital Dynamic Range Compressor Design—A Tutorial and Analysis](https://aes.org/publications/elibrary/elibrary-page/?id=16354), [FabFilter Pro-C 3 Help - Time controls](https://www.fabfilter.com/help/pro-c/using/timecontrols))

For pitched low-frequency work, MIDI note numbers give an unambiguous pitch index even though octave labels differ among DAWs. MIDI specifies Middle C as note `60`, and A440 is note `69`; in 12-TET,

\[
f=440\cdot2^{(n-69)/12}.
\]

([MIDI Octave and Note Numbering Standard](https://midi.org/community/midi-specifications/midi-octave-and-note-numbering-standard), [Creating a MIDI Collaboration App using Express.js & Socket.io](https://midi.org/creating-a-midi-collaboration-app-using-express-js-socket-io))

Useful bass references are therefore approximately: C1/MIDI 24 = `32.70 Hz`, C2/36 = `65.41 Hz`, A1/33 = `55.00 Hz`, A2/45 = `110.00 Hz`, and C3/48 = `130.81 Hz`. Because octave naming is software-dependent, specify **MIDI number plus Hz** when documenting production settings. ([MIDI Octave and Note Numbering Standard](https://midi.org/community/midi-specifications/midi-octave-and-note-numbering-standard))

Camelot notation is similarly unambiguous for harmonic organization: `8A = A minor`, `8B = C major`, `9A = E minor`, `9B = G major`; same-number A/B pairs are relative minor/major, while ±1 with the same letter moves to neighboring compatible wheel positions. ([Interactive Camelot Wheel: Compatible Keys](https://mixedinkey.com/camelot-wheel/0/), [Interactive Camelot Wheel](https://mixedinkey.com/camelot-wheel/)) These keys do not determine processor settings directly, but knowing the root pitch prevents an HPF, sidechain detector, or saturation stage from accidentally destroying or exaggerating the fundamental—for example, a 55 Hz A1 sub in `8A`.

**Global failure-mode rule.** Diagnose in this order: level-match → bypass → solo detector/control signal where possible → inspect waveform/GR meter → check mono compatibility → compare at low monitoring level. A change that disappears after loudness matching was probably a level preference rather than a processing improvement.

## EQ Strategy: Corrective Notches, Broad Tone Shaping, HPF Discipline, Dynamic EQ, and M/S

**Physics/Theory Why.** A parametric bell is defined by center frequency, gain, and bandwidth/Q. Q is inversely related to bandwidth; Rane defines it as center frequency divided by the bandwidth between the filter's −3 dB points. A 1 kHz one-third-octave band is approximately 232 Hz wide and therefore `Q≈4.31`. ([Operator Adjustable Equalizers: An Overview](https://www.ranecommercial.com/legacy/note122.html), [Constant-Q Graphic Equalizers](https://www.ranecommercial.com/legacy/note101.html)) This supports the practical distinction between **narrow corrective cuts** and **wide tonal shaping**: narrow Q affects a smaller spectral region; low-Q boosts or cuts reshape broader portions of the spectrum.

**Recommended EQ operating ranges — starting settings, not laws:**

| Function | Gain | Q / slope | Typical use |
|---|---:|---:|---|
| Resonance notch | `−2 to −9 dB` | `Q 4–15` | ringing modes, whistles |
| Surgical extreme notch | `−6 to −15 dB` | `Q 10–30` | only when clearly verified |
| Musical bell boost | `+0.5 to +3 dB` | `Q 0.4–1.2` | broad tone |
| Broad corrective bell | `−1 to −4 dB` | `Q 0.5–2` | spectral balance |
| HPF cleanup | — | `12–24 dB/oct` normally | remove nonmusical LF |
| Aggressive HPF | — | `36–48 dB/oct` | only with phase/time-domain check |
| Dynamic corrective band | max GR `1–6 dB` | `Q 1–10` | intermittent excess |

**Subtractive narrow-Q procedure.** First bypass all boosts. Sweep a temporary `+6 to +10 dB`, `Q≈8–12` bell only long enough to identify a persistent resonance, then reverse to a cut of roughly `−2 to −6 dB`. Tighten or widen Q while listening in the full mix. If the resonance appears only on selected notes or consonants, convert the band to dynamic operation rather than permanently cutting it. Dynamic EQ is specifically intended for frequency problems that occur conditionally; FabFilter documents narrow dynamic bells for transient or sibilance suppression and per-band dynamic ranges up to ±30 dB, although such extremes are rarely appropriate in transparent mixing. ([FabFilter Pro-Q 4 Help - Dynamic EQ](https://prod.fabfilter.com/help/pro-q/using/dynamic-eq), [FabFilter Pro-Q 4 Help - Band controls](https://www.fabfilter.com/help/pro-q/using/bandcontrols))

**Failure modes:** a `Q>15` notch that solves one note but makes neighboring notes hollow; notching analyzer peaks that are simply harmonics of the desired source; applying `−10 dB` static cuts to events that occur only 10% of the time. Diagnose by automating bypass around the problem event: if the notch improves only occasional moments, use dynamic EQ.

**Wide-Q boost procedure.** Set `Q≈0.5–1.0`, gain initially `+0.5 to +1.5 dB`, and sweep the center slowly. Increase only until the desired tonal region remains perceptibly improved after output level is matched. Broad boosts of `+3 to +5 dB` are usually arrangement/sound-design decisions rather than small corrective moves.

**Suggested HPF discipline:**

| Instrument group | Starting HPF region | Slope | Important exception |
|---|---:|---:|---|
| Sub-bass | `20–30 Hz` | `12–24 dB/oct` | preserve root if near 30 Hz |
| Kick | `20–35 Hz` | `12–24 dB/oct` | do not cut fundamental |
| Bass with separate sub | `30–60 Hz` | `12–24 dB/oct` | depends on crossover role |
| Male lead vocal | `60–100 Hz` | `12–18 dB/oct` | low fundamentals may matter |
| Female lead vocal | `80–130 Hz` | `12–18 dB/oct` | do not remove body blindly |
| Guitar / keys | `60–150 Hz` | `12–24 dB/oct` | arrangement dependent |
| Snare | `60–120 Hz` | `12–24 dB/oct` | preserve shell/body if required |
| Hats / cymbals | `150–500 Hz` | `12–24 dB/oct` | low metallic content can matter |
| FX / ambience | `100–400 Hz` | `12–24 dB/oct` | automate if tonal FX descend |

These frequencies are **suggested starting windows**, not acoustical boundaries. Verify against fundamentals using MIDI number/Hz rather than arbitrary octave labels. ([MIDI Octave and Note Numbering Standard](https://midi.org/community/midi-specifications/midi-octave-and-note-numbering-standard), [Creating a MIDI Collaboration App using Express.js & Socket.io](https://midi.org/creating-a-midi-collaboration-app-using-express-js-socket-io))

**Dynamic versus static EQ.** Use static EQ when the imbalance exists across most of the performance. Use dynamic EQ when excess energy is level- or event-dependent: `5–8 kHz` vocal sibilance, `2–5 kHz` guitar pick attack, `40–100 Hz` kick resonance, or `200–500 Hz` intermittent low-mid buildup. Begin with dynamic range `−2 to −4 dB`, threshold such that the band moves only on problem events, and release roughly `40–200 ms` for mid/high-frequency events or `80–300 ms` for low-frequency energy. FabFilter's implementation confirms that dynamic bands can react only when the selected spectral region requires change rather than imposing permanent static attenuation. ([FabFilter Pro-Q 4 Help - Dynamic EQ](https://prod.fabfilter.com/help/pro-q/using/dynamic-eq))

**M/S EQ theory.** Mid/Side processing transforms stereo L/R into sum-like Mid and difference-like Side components; EQ applied only to Side changes stereo spectral balance, while Mid-only processing primarily changes center-compatible information. FabFilter explicitly supports independent per-band Mid/Side processing and notes that side boosts or mid cuts can increase the apparent prominence of stereo elements. ([FabFilter Pro-Q 4 Help - Stereo options](https://prod.fabfilter.com/help/pro-q/using/stereo), [FabFilter Pro-Q Help](https://www.fabfilter.com/downloads/pdf/help/ffproq-manual.pdf#page=10))

**M/S procedure:** keep `20–80 Hz` mostly Mid unless the source intentionally contains stereo low-frequency information; start with a Side HPF around `80–150 Hz`, `12 dB/oct`, then verify mono. For width, prefer `+0.5 to +1.5 dB`, `Q 0.5–1`, on Side above `2–8 kHz` rather than large broadband Side boosts. For center harshness, try Mid-only `−1 to −3 dB`, `Q 1–3`.

**Failure modes:** mono becomes thin; kick/sub level changes drastically; stereo ambience swells unnaturally; cymbals migrate outward. Diagnose with correlation/mono checks and by bypassing only the M/S bands, not the entire EQ.

## Compression Mechanics: Threshold, Ratio, Knee, Attack, Release, Parallel Compression, and Bus Glue

**Physics/Theory Why.** Compression maps input level to output gain according to a static curve, then smooths the resulting gain change through attack/release behavior. In simplified hard-knee compression above threshold, a ratio `R:1` means an `R dB` increase at the input produces approximately `1 dB` increase at the output after the compressor reaches steady state. Real implementations differ because feed-forward versus feedback topology, peak versus RMS detection, knee curvature, envelope filters, and attack/release definitions vary. The AES compressor-design literature explicitly treats compressors as nonlinear systems with memory and documents these implementation differences. ([Digital Dynamic Range Compressor Design—A Tutorial and Analysis](https://aes.org/publications/elibrary/elibrary-page/?id=16354), [Full PDF](https://eecs.qmul.ac.uk/~josh/documents/2012/GiannoulisMassbergReiss-dynamicrangecompression-JAES2012.pdf#page=1))

A **soft knee** begins the transition progressively around threshold; a hard knee transitions more abruptly. Ableton's reference manual similarly describes higher knee values as making compression begin more gradually as the signal approaches threshold. ([Live Audio Effect Reference — Ableton Reference Manual Version 12](https://www.ableton.com/en/manual/live-audio-effect-reference/))

**Core starting table:**

| Goal | Ratio | Attack | Release | Knee | Typical GR |
|---|---:|---:|---:|---:|---:|
| Transient preservation | `2:1–4:1` | `10–30 ms` | `60–250 ms` | `3–12 dB` soft | `1–4 dB` |
| Transient control | `4:1–10:1` | `0.5–5 ms` | `30–150 ms` | `0–6 dB` | `3–8 dB` |
| Vocal leveling | `2:1–4:1` | `3–15 ms` | `50–200 ms` | `6–18 dB` | `2–6 dB` |
| Bass leveling | `3:1–6:1` | `5–25 ms` | `80–300 ms` | `3–12 dB` | `2–6 dB` |
| Drum parallel | `6:1–20:1` | `0.5–10 ms` | `30–150 ms` | `0–12 dB` | `8–20 dB` on wet path |
| Mix-bus glue | `1.5:1–2.5:1` | `10–30 ms` | `100–500 ms/Auto` | soft | `0.5–2 dB` |

These are **suggested engineering ranges**. Manufacturer manuals show compressor attack controls extending below and above this manual's `0.5–30 ms` working zone; for example Steinberg specifies `0.1–100 ms` attack and `10–1000 ms` release on some compressor modules. ([Compressor - WaveLab Elements - 13.0](https://www.steinberg.help/r/wavelab-elements/wavelabplugref/13.0/en/_shared/topics/plug_ref/master_rig/master_rig_compressor_r.html?contentId=qhGoZchjnwKeDCN7iUqGgw), [Compressor - WaveLab Pro - 13.0](https://www.steinberg.help/r/wavelab-pro/wavelabplugref/13.0/en/_shared/topics/plug_ref/master_rig/master_rig_compressor_r.html))

**Exact procedure.** Set ratio first, then lower threshold until the gain-reduction meter reaches the intended range. Set attack to `30 ms`, then shorten it while listening to the first `10–50 ms` of percussion or plucked-note transients. Stop when peaks are controlled without erasing the desired onset. Next shorten release until gain reduction recovers before the next important event, then lengthen until distortion/pumping disappears. Finally level-match output.

Attack changes **when attenuation develops**, so a longer attack can allow a transient through while compressing its sustain; a faster attack suppresses more of that transient. FabFilter explicitly notes that attack/release shape the gain-reduction curve and that its compressor's attack behavior is program-dependent. ([FabFilter Pro-C 3 Help - Overview](https://prod.fabfilter.com/help/pro-c/using/overview), [FabFilter Pro-C 3 Help - Time controls](https://www.fabfilter.com/help/pro-c/using/timecontrols))

**Tempo-derived release procedure.** Calculate quarter-note duration using `60000/BPM`. At `140 BPM`, quarter=`428.6 ms`, eighth=`214.3 ms`, sixteenth=`107.1 ms`. For rhythmic pumping, test release near `107`, `214`, or `321 ms` rather than assuming one value is correct. Then move ±`20–40%` while watching whether GR returns to roughly `0–1 dB` immediately before the next intended hit. A release that has not recovered creates continuous level suppression; one that recovers too rapidly can generate audible envelope modulation.

**Parallel/New York compression.** Create a parallel bus, send drums or the desired source unity/post-fader, compress the return heavily at `6:1–20:1`, attack `0.5–10 ms`, release `30–150 ms`, and target `8–20 dB` GR. Blend the compressed return approximately `−20 to −8 dB` below the dry bus, then raise it until sustain/body increases without flattening the dry transients. If the compressor has a wet/dry control, equivalent parallel processing can be performed internally, but latency compensation must remain correct.

**Failure modes:** cymbals become splashy because the parallel return over-emphasizes decay; snare ambience surges because release is too fast; low-end causes excessive GR because the detector follows kick/sub energy. Diagnose using a sidechain HPF in the `60–150 Hz` range when available. Sidechain-filter capability is implemented in mainstream compressors precisely so detector sensitivity can be frequency-selective. ([FabFilter Pro-C 3 Help - Side chain section](https://www.fabfilter.com/help/pro-c/using/sidechainsection), [Compressor - Cubase Pro - 16.0](https://www.steinberg.help/r/cubase-pro/cubaseplugref/16.0/en/_shared/topics/plug_ref/compressor_r.html?contentId=rMmrjIUC~VRyiI_rXrE5hg))

**Bus glue.** Start `2:1`, attack `20–30 ms`, release `100–300 ms` or program-dependent Auto, and threshold for `0.5–2 dB` peak GR. Preserve at least several milliseconds of attack unless intentionally softening drum transients. If the kick makes the entire mix audibly duck, raise the sidechain HPF toward `60–120 Hz` or reduce threshold/ratio. Auto release may combine multiple time constants rather than a single fixed release; Ableton documents such behavior in Glue Compressor. ([Live Audio Effect Reference — Ableton Reference Manual Version 12](https://www.ableton.com/en/manual/live-audio-effect-reference/))

## Sidechain Ducking Architectures: Kick-to-Sub, Volume Shaping, Compressor Ducking, and Half-Time Bass Control

**Physics/Theory Why.** Sidechain compression separates the signal being controlled from the signal driving the detector. A compressor inserted on bass can therefore use kick as its external sidechain, reducing bass only when the kick occurs; Ableton documents this exact architecture for resolving conflicting low-frequency energy. ([Live Audio Effect Reference — Ableton Reference Manual Version 11](https://www.ableton.com/en/live-manual/11/live-audio-effect-reference/)) A deterministic volume shaper differs because its attenuation envelope is triggered or sequenced directly rather than inferred from the amplitude detector. Therefore, a volume envelope gives repeatable timing; a compressor gives **program-dependent** timing and depth.

### Kick-to-sub volume shaper

**Exact procedure.** For 4/4 dance material, place the kick on beats `1, 2, 3, 4`; trigger a bass-volume envelope at exactly those grid positions. Begin attenuation `0–2 ms` before the kick transient if the device/DAW permits compensated lookahead. Ramp down over `2–5 ms`, hold or remain near minimum for `20–60 ms`, then recover over `40–180 ms` depending on kick length and groove.

| Parameter | Suggested range |
|---|---:|
| Maximum attenuation | `−3 to −12 dB` |
| Down-ramp | `2–5 ms` |
| Hold | `0–60 ms` |
| Recovery | `40–180 ms` |
| Total duck window | `50–220 ms` |
| Lookahead/pre-trigger | `0–5 ms` |

The `2–5 ms` ramp is not a physical constant; it is a practical anti-click starting point. An instantaneous gain discontinuity contains very wideband spectral energy because abrupt time-domain edges require high-frequency components. A short ramp smooths the discontinuity.

At `140 BPM`, a sixteenth note is `107.1 ms`; therefore a `70–120 ms` duck occupies roughly two-thirds to one sixteenth note. At `128 BPM`, one sixteenth is `117.2 ms`. Use these values as grid references rather than fixed release prescriptions.

**Failure modes:** audible click at duck onset → increase ramp from `0–1 ms` to `2–5 ms`; bass disappears rhythmically → reduce depth or recovery time; kick still sounds masked → either increase depth by `2–3 dB` or lengthen the hold to cover the kick's low-frequency tail.

### Kick-to-sub compressor

Route kick into the bass compressor's external sidechain. Start ratio `4:1–10:1`, attack `2–5 ms`, release `50–180 ms`, knee `3–12 dB`, and threshold for `3–8 dB` gain reduction. Faster than `≈2 ms` may be appropriate when the sub must clear immediately, but it increases the chance of abrupt envelope modulation. Many modern compressors also provide lookahead; FabFilter, for example, supports adjustable lookahead and notes that lookahead changes how the processor handles fast transients. ([FabFilter Pro-C 3 Help - About FabFilter Pro-C 3](https://www.fabfilter.com/help/pro-c), [FabFilter Pro-C 3 Help - Time controls](https://www.fabfilter.com/help/pro-c/using/timecontrols))

**Volume shaper versus compressor.** Prefer a shaper when every kick must produce the same exact `−6 dB`, `100 ms` hole regardless of kick velocity. Prefer compression when softer kicks should produce less ducking and harder kicks more. Diagnose inconsistent clearance by examining gain reduction: if similar kick hits create widely different GR because their amplitudes vary, a deterministic shaper may be superior.

### Kick-plus-snare to bass for half-time dubstep

For a common `140 BPM` half-time framework, treat the bar as `1 & 2 & 3 & 4 &`, with the primary snare frequently centered on beat `3`; the perceived half-time pulse is effectively `70 BPM`, while the project grid remains `140 BPM`. A 140-BPM quarter is `428.6 ms`; a half note is `857.1 ms`.

Construct a dedicated **ghost sidechain trigger bus** containing short kick and snare pulses rather than feeding long raw drum tails into the detector. Suggested architecture:

| Trigger | Duck depth | Attack | Hold | Release |
|---|---:|---:|---:|---:|
| Kick → sub `20–100 Hz` | `4–10 dB` | `2–5 ms` | `20–60 ms` | `50–140 ms` |
| Snare → full bass | `2–6 dB` | `2–5 ms` | `10–40 ms` | `40–120 ms` |
| Snare → mid-bass `100 Hz–2 kHz` only | `2–5 dB` | `2–5 ms` | `0–30 ms` | `50–120 ms` |

A multiband or dynamic-EQ version can leave the sub untouched by the snare while ducking only bass harmonics that mask the snare's body/crack. Dynamic EQ supports exactly this kind of frequency-selective gain control. ([FabFilter Pro-Q 4 Help - Dynamic EQ](https://prod.fabfilter.com/help/pro-q/using/dynamic-eq), [FabFilter Pro-MB Help](https://www.fabfilter.com/downloads/pdf/help/ffpromb-manual.pdf#page=11))

**Lookahead.** Use `0 ms` when latency or groove feel is critical and the sidechain begins early enough naturally. Use approximately `1–5 ms` lookahead when the kick transient still overlaps the bass before gain reduction develops. Lookahead necessarily adds processing latency because the controlled audio must be delayed relative to the detector; commercial compressors expose this explicitly. ([FabFilter Pro-C 3 Help - About FabFilter Pro-C 3](https://www.fabfilter.com/help/pro-c))

**Diagnosing clicks versus pumping.** Clicks are usually sub-millisecond gain discontinuities; increase attack/release ramps. Pumping is slower level modulation; shorten recovery, reduce GR, or change detector filtering. If bass remains suppressed into the next sixteenth at `140 BPM`, inspect whether release is significantly above `107 ms`; this is not automatically wrong, but it explains the rhythmic overlap.

## Saturation and Clipping Before the Master Limiter

**Physics/Theory Why.** Saturation and clipping are nonlinear waveshaping processes. A waveshaper applies a nonlinear transfer function to the incoming waveform, generating harmonic content not present in the input. JUCE's DSP documentation demonstrates hard clipping with a bounded transfer function and soft clipping using `tanh()`, explaining that smoother nonlinear curves round the waveform while hard clipping produces sharper transitions. ([Add distortion through waveshaping and convolution - JUCE](https://juce.com/tutorials/tutorial_dsp_convolution/)) Softube likewise describes saturation as waveform clipping/squashing that introduces additional harmonic content. ([Saturation knob for Modular - Softube](https://www.softube.com/jp/user-manuals/saturation-knob))

The purpose of pre-limiter saturation/clipping in a loud mix is **not merely loudness**; it can reduce the amplitude of isolated peaks before they reach the final limiter. If the clipper removes `2 dB` from a snare peak while changing average level very little, the downstream limiter needs approximately 2 dB less instantaneous attenuation for that event.

**Recommended bus sequence:**

`corrective EQ → bus compression → saturation → clipper → final limiter`

The order is not a law. Compression before clipping usually controls macro-dynamics while clipping then catches residual short peaks. Reversing them makes the compressor react to the clipped waveform and can change groove.

**Saturation procedure.** Insert the saturator and level-match input/output. Increase drive until harmonic enrichment is visible/audible, then back off until the difference at matched loudness is subtle. Suggested bus starting point: drive sufficient to increase RMS/loudness by roughly `0.5–2 dB` before output trim, with output trimmed back to match bypass. If the plugin exposes a wet control, begin at `10–40%` on a full mix bus or `20–60%` on drum/bass buses.

Use oversampling when available for nonlinear processors because distortion produces harmonics above Nyquist that can alias back into the audible band. This is an implementation-quality consideration, not permission to overdrive indiscriminately.

**Clipping procedure.**

1. Measure the unclipped bus peak and crest factor.
2. Lower the clip ceiling or raise input until the tallest transient loses only `0.5–1 dB`.
3. Compare at matched output gain.
4. Increase clipping in `0.5 dB` steps.
5. Stop when transient timbre, cymbal texture, stereo imaging, or low-frequency shape changes more than desired.
6. Re-measure crest factor and true peak downstream.

Suggested amounts:

| Source | Transparent starting clip | Aggressive upper working area |
|---|---:|---:|
| Individual kick/snare | `0.5–2 dB` | `2–5 dB` |
| Drum bus | `0.5–2 dB` | `2–4 dB` |
| Bass bus | `0.25–1.5 dB` | `1.5–3 dB` |
| Mix bus/premaster | `0.25–1 dB` | `1–2 dB` |
| Total clipping across several stages | `1–3 dB` distributed | arrangement-dependent |

These are **suggested starting values**, not standardized limits.

A useful quantitative test: if a drum bus moves from `12 dB` crest factor to `9.5 dB` after clipping while integrated loudness remains approximately gain-matched, about `2.5 dB` of peak-to-average excursion has been removed. Whether that is desirable depends on whether the transient character survives.

**Hard versus soft clip.** Hard clipping more abruptly limits excursions and therefore tends to generate more high-order harmonic content; smoother saturation curves transition progressively into nonlinearity. JUCE's documented signum/bounded-clipping versus tanh examples illustrate this distinction directly. ([Add distortion through waveshaping and convolution - JUCE](https://juce.com/tutorials/tutorial_dsp_convolution/)) For transparent peak shaving, try a clean oversampled clipper first; for deliberate tone, use saturation before the clipper so the harmonic signature is controllable independently from peak ceiling.

**Low-frequency failure mode.** Saturating a strong `30–80 Hz` waveform can generate harmonics at multiples of the fundamental. A 55 Hz A1 sub can therefore generate energy around `110, 165, 220 Hz`, etc., depending on the transfer function and symmetry. The MIDI reference A1/MIDI 33=`55 Hz` follows directly from the A440 equal-tempered relation. ([MIDI Octave and Note Numbering Standard](https://midi.org/community/midi-specifications/midi-octave-and-note-numbering-standard), [Creating a MIDI Collaboration App using Express.js & Socket.io](https://midi.org/creating-a-midi-collaboration-app-using-express-js-socket-io)) Diagnose excessive bass thickness by comparing a sine-like sub before/after saturation on a spectrum analyzer and by bypassing only the nonlinear stage.

**Inter-sample peaks.** A clipped sample sequence whose stored samples do not exceed 0 dBFS can still reconstruct above that level between samples; ITU-R BS.1770 therefore specifies true-peak rather than sample-peak measurement. ([ITU-R BS.1770-5 Technical Specification](https://www.itu.int/dms_pubrec/itu-r/rec/bs/R-REC-BS.1770-5-202311-I%21%21PDF-E.pdf#page=21)) After clipping, measure **dBTP**, not merely sample peak. For conservative PCM delivery, keep final true peak at or below roughly `−1 dBTP`; EBU explicitly recommends this ceiling for generic linear audio production and `−2 dBTP` where certain lossy data-reduction stages require additional margin. ([EBU Tech 3343](https://tech.ebu.ch/docs/tech/tech3343.pdf#page=43))

**Failure modes and diagnosis:** gritty hi-hats after clipping → aliasing/high-order distortion; enable oversampling or reduce clipping. Kick becomes flat → too much peak shave; compare first `10–30 ms` of waveform. Bass becomes audibly brighter → nonlinear harmonics; lower drive or high-pass the saturation path. Limiter still performs `4–6 dB` GR after `2 dB` clipping → macro-dynamics rather than isolated peaks are the problem; clipping cannot substitute for balance or compression.

## Integrated Processor Workflow and Quantitative Validation

A defensible mixing chain should assign **one measurable job per processor** rather than stacking processors whose effects are indistinguishable. The following workflow is a recommended system, not a standard.

**Stage A — source cleanup.** Apply HPF only below information the arrangement does not need. On an A-minor/C-major-related production (`8A/8B`), for example, check whether the lowest intended bass note is A1/MIDI 33=`55 Hz`, C2/MIDI 36≈`65.4 Hz`, or something lower before choosing a `60 Hz` HPF. Camelot identifies key relationships, while MIDI number/Hz identifies the actual physical pitch. ([Interactive Camelot Wheel](https://mixedinkey.com/camelot-wheel/), [MIDI Octave and Note Numbering Standard](https://midi.org/community/midi-specifications/midi-octave-and-note-numbering-standard)) Begin with `12 dB/oct`; move to `24 dB/oct` only when the shallower slope leaves unwanted energy.

Then remove persistent resonances with `Q 4–15`, usually `−2 to −6 dB`; use broad tonal moves around `Q 0.4–1.2`, usually within `±0.5–3 dB`. If a problem exists only intermittently, switch to dynamic EQ and constrain maximum movement to approximately `1–6 dB`. Dynamic EQ is explicitly designed to make frequency-dependent changes conditional on signal level or event behavior. ([FabFilter Pro-Q 4 Help - Dynamic EQ](https://prod.fabfilter.com/help/pro-q/using/dynamic-eq), [FabFilter Pro-Q 4 Help - Band controls](https://www.fabfilter.com/help/pro-q/using/bandcontrols))

**Stage B — channel dynamics.** Establish target GR before adjusting attack/release. For most leveling, begin `2:1–4:1`, `2–4 dB` GR. For transient preservation start attack near `20–30 ms`; for transient suppression, begin near `0.5–5 ms`. Tune release around musical subdivisions calculated from `60000/BPM`, then deviate until the meter and groove agree. Because compressor implementations are nonlinear and program-dependent, identical displayed times are not guaranteed to produce identical envelope trajectories. ([Digital Dynamic Range Compressor Design—A Tutorial and Analysis](https://aes.org/publications/elibrary/elibrary-page/?id=16354), [FabFilter Pro-C 3 Help - Time controls](https://www.fabfilter.com/help/pro-c/using/timecontrols))

**Stage C — conflict management.** Use sidechain ducking only where simultaneous events conflict. For kick/sub, first attempt `3–6 dB` attenuation over `60–140 ms`; escalate toward `8–12 dB` only when an intentional pumping effect or extremely dense low end requires it. Use a `2–5 ms` ramp to avoid discontinuities. In half-time 140-BPM bass music, evaluate the duck against the `107.1 ms` sixteenth-note grid and `214.3 ms` eighth-note grid.

**Stage D — buses.** Drum bus glue: ratio `1.5:1–3:1`, attack `10–30 ms`, release `80–300 ms`, GR `1–3 dB`. Mix bus: ratio `1.5:1–2:1`, attack `20–30 ms`, release `100–500 ms` or Auto, GR `0.5–2 dB`. These are starting points. Soft-knee behavior and program-dependent release differ by implementation. ([Live Audio Effect Reference — Ableton Reference Manual Version 12](https://www.ableton.com/en/manual/live-audio-effect-reference/), [Digital Dynamic Range Compressor Design—A Tutorial and Analysis](https://aes.org/publications/elibrary/elibrary-page/?id=16354))

**Stage E — nonlinear peak management.** Saturate for tone, then clip `0.25–1 dB` on the mix bus. If more than approximately `1–2 dB` mix-bus clipping is required for every transient, move peak control upstream: individual kick/snare clipping, drum-bus clipping, or arrangement-level gain changes. Waveshaping necessarily produces new harmonic content, so repeated saturation stages should be monitored spectrally and by ear. ([Add distortion through waveshaping and convolution - JUCE](https://juce.com/tutorials/tutorial_dsp_convolution/), [Saturation knob for Modular - Softube](https://www.softube.com/jp/user-manuals/saturation-knob))

**Stage F — final limiter.** The limiter should receive a waveform whose worst short peaks have already been controlled. Measure limiter GR, LUFS-I, short-term LUFS, and dBTP simultaneously. ITU-R BS.1770 supplies the true-peak/loudness measurement framework, while EBU defines standardized Momentary, Short-Term, and Integrated windows for compatible metering. ([ITU-R BS.1770](https://www.itu.int/rec/R-REC-BS.1770/en), [EBU Tech 3341](https://tech.ebu.ch/files/live/sites/tech/files/shared/tech/tech3341.pdf#page=1))

A useful validation sheet is:

| Metric | Before processing | After processing | Warning condition |
|---|---:|---:|---|
| Channel peak | record | record | >3–6 dB unexplained gain |
| Compressor GR | 0 | target-dependent | continuously pinned |
| Drum-bus crest factor | e.g. `10–14 dB` | e.g. `7–12 dB` | transient loss audible |
| Premaster peak | target `−6 to −3 dBFS` | — | near 0 dBFS before limiter |
| Premaster LUFS-I | often `−18 to −11` suggested | — | not a standard |
| Final true peak | — | `≤−1 dBTP` conservative | > ceiling |
| Final LUFS-I | genre-dependent | document value | do not chase number alone |

**Final diagnostic hierarchy.** If low end is unclear, do not immediately add more EQ. First determine whether kick and bass overlap in **time**, **frequency**, or both. Frequency overlap suggests EQ/dynamic EQ; time overlap suggests sidechain envelope shaping; excessive peak-to-average ratio suggests compression/clipping; sustained tonal imbalance suggests static EQ. If the mix sounds smaller after processing despite better meters, check M/S mono compatibility, attack times, and clip depth before increasing loudness.

The most robust processor chain is therefore measurable: each EQ band has a frequency/Q/gain purpose; each compressor has a target GR and envelope timing; each duck has a defined depth and millisecond window; each saturation/clip stage has documented crest-factor reduction; and the output is checked with standardized LUFS/dBTP metering rather than sample peak alone. ([ITU-R BS.1770-5 Technical Specification](https://www.itu.int/dms_pubrec/itu-r/rec/bs/R-REC-BS.1770-5-202311-I%21%21PDF-E.pdf#page=21), [Digital Dynamic Range Compressor Design—A Tutorial and Analysis](https://aes.org/publications/elibrary/elibrary-page/?id=16354))