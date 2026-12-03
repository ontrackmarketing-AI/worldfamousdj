# **KB-08: Rhythm, Groove, Subdivisions, Swing, and Micro-Timing in Electronic and Club Music**

Rhythmic engineering in club music relies on exact relationships among metrical grid durations, human beat-induction resonance, hardware clock resolution, psychoacoustic precedence windows, and frequency-selective dynamic control. Across standard electronic tempos of 126 BPM (house and tech house), 140 BPM (dubstep and half-time trap), and 150 BPM (fast techno and hard dance), a straight quarter note lasts 476.190 ms, 428.571 ms, and 400.000 ms, respectively, while a 16th note compresses to 119.048 ms, 107.143 ms, and 100.000 ms1. Because human beat perception peaks around a preferred tempo near 120 BPM (a 500 ms inter-onset interval), programming a 140 BPM track with a kick on beat 1 and a snare on beat 3 induces metrical level switching, causing listeners to entrain to a 70 BPM (857.143 ms) pulse identical in broad feel to 70 BPM rap while keeping 140 BPM hi-hat and modulation resolution intact2.  
Expressive club groove arises from systematic timing and velocity structuring rather than random humanization8. Using Roger Linn's swing scale (50% \= straight, 66.667% \= triplet shuffle), 16th-note swing delays even-numbered steps by 4.000–39.683 ms across 126–150 BPM, constrained by clock resolutions from 24 pulses per quarter note (PPQN) on the Roland TR-909 to 96 PPQN on the Akai MPC1. Micro-timing pocket shifts of 5–20 ms between spectrally distinct percussion layers modify transient fusion, comb filtering, and peak summation, reducing combined kick-plus-clap Crest Factor by up to 1.44 dB at 20 ms in synthetic 48 kHz testing while leaving RMS nearly constant1. Pairing these timing rules with GM-2 square-law velocity contours, 3/16 polymeters versus true 3-over-4 polyrhythms, Camelot sub-bass tuning, and BPM-timed sidechain ducking enables dense vocals and bass drops to coexist inside club masters targeting \-10 to \-6 LUFS1.

## **1\. Metrical Subdivisions and Exact Millisecond Timing at 126, 140, and 150 BPM**

Sequencers and digital audio workstations (DAWs) partition musical time into nested binary, ternary (triplet), and dotted subdivisions relative to the quarter-note beat1. Translating these musical ratios into exact millisecond durations and equivalent low-frequency oscillator (LFO) modulation frequencies in Hertz allows synthesis envelopes, delay lines, reverb pre-delays, and sidechain release curves to synchronize deterministically with the rhythmic grid1.

| Subdivision | Beat Multiplier | 126 BPM (ms) | 126 BPM (Hz) | 140 BPM (ms) | 140 BPM (Hz) | 150 BPM (ms) | 150 BPM (Hz) |
| :---- | :---- | :---- | :---- | :---- | :---- | :---- | :---- |
| Whole (1/1) | 4.000000 | 1904.762 | 0.5250 | 1714.286 | 0.5833 | 1600.000 | 0.6250 |
| Dotted Half (1/2.) | 3.000000 | 1428.571 | 0.7000 | 1285.714 | 0.7778 | 1200.000 | 0.8333 |
| Half (1/2) | 2.000000 | 952.381 | 1.0500 | 857.143 | 1.1667 | 800.000 | 1.2500 |
| Dotted Quarter (1/4.) | 1.500000 | 714.286 | 1.4000 | 642.857 | 1.5556 | 600.000 | 1.6667 |
| Quarter (1/4) | 1.000000 | 476.190 | 2.1000 | 428.571 | 2.3333 | 400.000 | 2.5000 |
| Dotted 8th (1/8.) | 0.750000 | 357.143 | 2.8000 | 321.429 | 3.1111 | 300.000 | 3.3333 |
| Quarter Triplet (1/4T) | 0.666667 | 317.460 | 3.1500 | 285.714 | 3.5000 | 266.667 | 3.7500 |
| 8th (1/8) | 0.500000 | 238.095 | 4.2000 | 214.286 | 4.6667 | 200.000 | 5.0000 |
| Dotted 16th (1/16.) | 0.375000 | 178.571 | 5.6000 | 160.714 | 6.2222 | 150.000 | 6.6667 |
| 8th Triplet (1/8T) | 0.333333 | 158.730 | 6.3000 | 142.857 | 7.0000 | 133.333 | 7.5000 |
| 16th (1/16) | 0.250000 | 119.048 | 8.4000 | 107.143 | 9.3333 | 100.000 | 10.0000 |
| 16th Triplet (1/16T) | 0.166667 | 79.365 | 12.6000 | 71.429 | 14.0000 | 66.667 | 15.0000 |
| 32nd (1/32) | 0.125000 | 59.524 | 16.8000 | 53.571 | 18.6667 | 50.000 | 20.0000 |
| 32nd Triplet (1/32T) | 0.083333 | 39.683 | 25.2000 | 35.714 | 28.0000 | 33.333 | 30.0000 |

A structural inversion separates dotted divisions from triplet divisions across every tempo1. Dotting a note multiplies its base duration by 1.5, whereas a triplet multiplies the parent note value by 2/3, fitting three equal events into the span of two1. Consequently, at 126 BPM a dotted 16th spans 178.571 ms (5.6000 Hz) whereas an 8th triplet spans 158.730 ms (6.3000 Hz)—a 19.841 ms difference that gives dotted-16th synth patterns a broader rhythmic stride than triplet fills1. At 140 BPM and 150 BPM, 32nd notes drop to 53.571 ms and 50.000 ms, while 32nd triplets fall to 35.714 ms and 33.333 ms, entering the same millisecond regime as low-frequency acoustic waveform periods1.  
Low-end waveform cycle lengths impose physical constraints on drum decay and bass note gating1. Studio engineering analyses of the Roland TR-909 note that its analog bass drum concentrates fundamental energy around 50–60 Hz with harmonic overtones up to roughly 200 Hz, while its 6-bit sampled closed hi-hat lasts roughly 40 ms and its open hi-hat extends to approximately 700 ms at full decay20. Sub-bass synthesizer pitches from D1 (MIDI 26, 36.708 Hz) through C\#2/Db2 (MIDI 37, 69.296 Hz) require 14.431–27.242 ms for one complete oscillation and 28.862–54.484 ms for two complete cycles1. At 150 BPM, a 32nd-triplet trigger (33.333 ms) is shorter than two cycles of any pitch from D1 through B1 (32.397–54.484 ms), meaning fast sub-bass triggers require smooth envelope release transitions to avoid mid-cycle discontinuity clicks1.

| Sub-Bass Note | MIDI Note | Fundamental Frequency (Hz) | 1 Cycle Period (ms) | 2 Cycle Periods (ms) |
| :---- | :---- | :---- | :---- | :---- |
| D1 | 26 | 36.708 | 27.242 | 54.484 |
| D\#1 / Eb1 | 27 | 38.891 | 25.713 | 51.426 |
| E1 | 28 | 41.203 | 24.270 | 48.540 |
| F1 | 29 | 43.654 | 22.907 | 45.815 |
| F\#1 / Gb1 | 30 | 46.249 | 21.622 | 43.244 |
| G1 | 31 | 48.999 | 20.409 | 40.817 |
| G\#1 / Ab1 | 32 | 51.913 | 19.263 | 38.526 |
| A1 | 33 | 55.000 | 18.182 | 36.364 |
| A\#1 / Bb1 | 34 | 58.270 | 17.161 | 34.323 |
| B1 | 35 | 61.735 | 16.198 | 32.397 |
| C2 | 36 | 65.406 | 15.289 | 30.578 |
| C\#2 / Db2 | 37 | 69.296 | 14.431 | 28.862 |

### **Technique: BPM-Locked Subdivision, Envelope, and Time-Constant Calibration**

**Physics and Theory Why.** Every subdivision maps deterministically to millisecond period and Hertz modulation rate via the quarter-note beat equation1:  
![][image1]  
Here, M is the beat multiplier (for example, 0.25 for a 16th note or 1/3 for an 8th triplet)1. Matching drum decays, reverb pre-delays, and LFO cutoffs to exact values of T\_ms and f\_Hz prevents sub-bass waveform truncation across 36.708–69.296 Hz and stops rhythmic tails from masking the next transient1.  
**Exact Step-by-Step Procedure.**

> 1. Calculate the quarter-note anchor for the session tempo: 476.190 ms at 126 BPM, 428.571 ms at 140 BPM, or 400.000 ms at 150 BPM1.  
> 2. Shape kick decay plus release so low-end energy subsides cleanly within the 1/16 to 1/8 subdivision window (100.00–238.10 ms across 126–150 BPM) ahead of off-beat bass entries1.  
> 3. Ensure fast sub-bass gates (MIDI 26–37) span at least two waveform periods (28.862–54.484 ms) or apply at least a 1.0–5.0 ms smooth envelope ramp to prevent square-wave click discontinuities1.  
> 4. Program drum and vocal reverb pre-delays to exact 1/128 or 1/64 grid fractions: 14.88 ms or 29.76 ms at 126 BPM, 13.39 ms or 26.79 ms at 140 BPM, and 12.50 ms or 25.00 ms at 150 BPM1.  
> 5. Dial free-running LFO filter modulations in Hertz using exact table equivalents (such as 7.0000 Hz for 1/8T or 9.3333 Hz for 1/16 at 140 BPM)1.

**Parameter Ranges.**

* Kick fundamental and harmonic body: 50–60 Hz fundamental extending up to \~200 Hz (per TR-909 studio analyses); total kick-tail window 100.00–238.10 ms (1/16 to 1/8 across 126–150 BPM)1.  
* Hi-hat decay bounds: \~40 ms closed hat up to \~700 ms open hat (per TR-909 studio analyses), or gated to 1/16–1/8 duration (100.00–238.10 ms) for dense 16th-note loops1.  
* Sub-bass minimum two-cycle gate: 28.862–54.484 ms across C\#2–D11.  
* BPM-locked reverb pre-delay: 12.50–29.76 ms (1/128 to 1/64), extending to 50.00–59.52 ms (1/32) for wide backbeats1.

**Common Failure Modes and Diagnosis.**

* Low-end clicks on rapid bass patterns: Caused by instantaneous amplitude steps or sub gates shorter than one cycle (14.431–27.242 ms) cutting off high-amplitude excursion1. Diagnose on a waveform display; lengthen release beyond 1.0–5.0 ms or extend gate past two waveform periods1.  
* Muddy kick-to-sub overlap: Caused by kick decays exceeding 1/8 duration (200.00–238.10 ms) colliding with off-beat sub-bass1. Diagnose via a low-frequency spectrum meter below 200 Hz between kick and bass strikes; tighten kick decay until a clear amplitude trough precedes the bass onset.  
* Rhythmic LFO phase drift: Caused by entering rounded Hertz rates (such as 8.0 Hz instead of 8.4000 Hz at 126 BPM) on un-synced modulators1. Diagnose by looping 16 bars; lock LFO rates to exact BPM-derived Hertz figures1.

## **2\. Half-Time and Double-Time Feel: Beat Induction and 140 BPM vs. 70 BPM Perception**

Although a DAW clocked at 140 BPM places quarter notes every 428.571 ms and spans a 4/4 bar in 1.714 seconds, listeners consistently feel classic dubstep and half-time trap at 70 BPM—matching the broad backbeat cadence of 70 BPM rap1. Half-time feel does not halve playback speed; rather, it shifts which metrical layer anchors the listener's bodily synchronization4.  
In psychoacoustic research, Van Noorden and Moelants (1999, *Journal of New Music Research* 28:43–66) modeled beat induction using a resonance function centered near a preferred tempo of 120 BPM (a 500 ms lag), while broader tempo-perception literature places preferred human tapping and tempo resonance around 100–120 BPM2. Subsequent studies—including McKinney and Moelants (2004, 2006\) and follow-up metrical research—demonstrated that perceived beat rate can dissociate from notated tempo, and that as nominal speeds rise beyond 120 BPM, listeners switch to lower metrical levels4. At 140 BPM (with 135–145 BPM cited in Ableton teaching materials as typical for dubstep), placing the kick on beat 1 and the snare on beat 3—rather than beats 2 and 4—stretches the snare period from 428.571 ms to 857.143 ms5. Two 140 BPM quarter notes fit inside each 70 BPM beat, meaning an 8th note at 70 BPM (428.571 ms) shares the exact physical duration of a quarter note at 140 BPM6.

| Metrical Parameter | 140 BPM Half-Time (Dubstep / Trap) | 70 BPM Native Grid (Slow Rap) | 280 BPM Double-Time Equivalent |
| :---- | :---- | :---- | :---- |
| Quarter Note (1/4) | 428.571 ms (2.3333 Hz) | 857.143 ms (1.1667 Hz) | 214.286 ms (4.6667 Hz) |
| Kick Placement (4/4 Bar) | Beat 1 (0.000 ms) | Beats 1 and 3 (0.000 ms, 1,714.286 ms) | Every 4 beats if matching half-time |
| Snare Backbeat Placement | Beat 3 (857.143 ms) | Beats 2 and 4 (857.143 ms, 2,571.429 ms) | Every 4 beats (857.143 ms spacing) |
| 16th-Note Resolution | 107.143 ms (16 steps/bar) | 214.286 ms (8th-equivalent at 140\) | 53.571 ms (32nd-equivalent at 140\) |
| 1-Bar Duration (4 Beats) | 1.714 seconds | 3.429 seconds | 0.857 seconds |
| 16-Bar Section Duration | 27.43 seconds | 54.86 seconds | 13.71 seconds |

Double-time feel works in the opposite direction: keeping the underlying tempo grid fixed while programming drum and hi-hat subdivisions at double density, whereas half-time drops the snare backbeat to once per bar while leaving hi-hats and LFOs moving at 140 BPM7. Production guides note three practical advantages to authoring half-time tracks at 140 BPM instead of 70 BPM: first, 16th notes at 140 BPM (107.143 ms) equal 32nd notes at 70 BPM, giving finer grid resolution for hi-hat rolls and ghost notes; second, tempo-synced LFO wobbles and delays remain on readable 1/8 and 1/16 labels; and third, DJ mixing software can transition smoothly across 140 BPM dubstep, trap, and higher-tempo club genres on a shared clock6.

### **Technique: Half-Time Grid Architecture and Metrical-Level Engineering**

**Physics and Theory Why.** Listener entrainment gravitates toward strong low- and mid-frequency periodicities near the 100–120 BPM human resonance region2. Programming a 70 BPM snare backbeat (857.143 ms alternation) beneath 140 BPM (107.143–214.286 ms) hi-hat and wobble subdivisions splits rhythmic perception across two simultaneous metrical strata without altering playback speed6.  
**Exact Step-by-Step Procedure.**

> 1. Set the DAW project tempo to 140 BPM (or 135–145 BPM for typical dubstep)6.  
> 2. Place the anchor kick on step 1 (beat 1, 0.000 ms) and optional syncopated kicks on off-beats such as step 11 (1,071.429 ms) rather than beat 37.  
> 3. Place the primary snare or clap exclusively on step 9 (beat 3, 857.143 ms) in every 16-step bar7.  
> 4. Program hi-hats and percussion at 1/8 (214.286 ms) or 1/16 (107.143 ms), using 1/16T (71.429 ms) or 1/32 (53.571 ms) subdivisions for trap-style rolls1.  
> 5. Standardize section labels across collaborators: 16 bars at 140 BPM lasts 27.43 seconds, corresponding to an 8-bar verse at 70 BPM (where 16 bars lasts 54.86 seconds)6.

**Parameter Ranges.**

* Session tempo grid: 135–145 BPM (140 BPM standard dubstep/half-time reference)6.  
* Perceived broad pulse / snare-to-snare period: \~70 BPM (857.143 ms half-bar kick-to-snare, 1,714.286 ms snare-to-snare)1.  
* Active hat and percussion grid: 53.571–214.286 ms (1/32 to 1/8 at 140 BPM)1.

**Common Failure Modes and Diagnosis.**

* Automated BPM halving or midpoint averaging: Beat analyzers frequently misread 140 BPM half-time intros as 70 BPM or average competing layers to 105 BPM6. Diagnose by looping a dense drop section and tapping manually over a 15-second window (multiplying by 4\) or aligning the 140 BPM grid directly to 16th-note hi-hats6.  
* Snare envelope-to-tempo mismatch: As noted in production curriculum comparisons, a snare tailored for 124 BPM house or 174 BPM drum and bass can sound rushed or sluggish when shifted into a 140 BPM half-time pocket22. Diagnose by auditioning snare decay across the 857.143 ms beat-1-to-beat-3 gap; lengthen transient tails or layer room ambience when beat-3 hits leave hollow silence.  
* Delay-label confusion: Setting a vocal delay to 1/4 at 140 BPM (428.571 ms) produces 8th-note echoes against a 70 BPM rap cadence6. Diagnose by verifying both division labels and exact millisecond values before committing effect sends6.

## **3\. Swing Percentages, MPC and TR-909 Groove Templates, and Clock Resolution**

Strict quantization forces every 16th note onto an equal 50% grid19. Swing—introduced by Roger Linn on the 1979 LM-1 Drum Computer and refined on the LinnDrum and Akai MPC60—creates a long-short lilt by keeping odd-numbered 16th steps (1, 3, 5, 7, 9, 11, 13, 15\) locked on the beat while delaying even-numbered 16th steps (2, 4, 6, 8, 10, 12, 14, 16\) within each 8th-note pair8.  
Sequencers and DAWs define swing on incompatible scales8. Under Roger Linn's convention—shared by Akai MPC units, the Oberheim DMX, and Apple Logic Pro's 16A–16F presets (50%, 54%, 58%, 62%, 66%, 71%)—the percentage specifies the share of an 8th-note pair allocated to the *first* 16th note: 50% is straight (1:1), 66.667% is a mathematical triplet shuffle (2:1), and 75% is an extreme 3:1 setting8. By contrast, Cubase, FL Studio, Studio One, and Ableton Live's Swing folder map straight time to 0% and a triplet to 100% (so Ableton's Swing 16-55, 16-75, and 16-99 convert to 59.2%, 62.5%, and 66.7% on the Linn scale), while Pro Tools uses 0%–300% with 100% as triplet8.  
Hardware clock resolution—measured in pulses per quarter note (PPQN)—governs how finely swing steps can be quantized11. Roland DIN sync (TR-606, TR-808, TR-909) and standard MIDI clock run at 24 PPQN (6 ticks per 16th note, 12 ticks per 8th note)11. At 24 PPQN, discrete integer offsets only yield 50% (6:6 pulses), 58.33% (7:5 pulses), and 66.67% (8:4 triplet pulses)1. Korg DIN sync and the LinnDrum operate at 48 PPQN (permitting \~4% increments: 50%, 54%, 58%, 62%, 66%), the Akai MPC and Oberheim DMX run at 96 PPQN (24 ticks per 16th note, yielding \~2% increments with 8 ticks for full triplet swing), and modern DAWs run at 384–960 PPQN10. Note that the original Roland TR-808 offered no shuffle control at all, whereas the 1984 TR-909 introduced stepped shuffle spanning 50% straight, \~66.7% triplet, and 75% hard21.

| Linn / MPC Swing % | Equivalent Cubase / FL % | Logic Q-Swing Preset | Exact Shift @ 24 PPQN (Ticks) | Exact Shift @ 96 PPQN (Ticks) | Shift @ 960 PPQN (Ticks) | Delay @ 126 BPM (ms) | Delay @ 140 BPM (ms) | Delay @ 150 BPM (ms) |
| :---- | :---- | :---- | :---- | :---- | :---- | :---- | :---- | :---- |
| 50.000% (Straight) | 0.0% | 16A | 0.00 | 0.00 | 0.0 | 0.000 | 0.000 | 0.000 |
| 52.000% | 12.0% | — | 0.24 | 0.96 | 9.6 | 4.762 | 4.286 | 4.000 |
| 54.000% (Subtle) | 24.0% | 16B | 0.48 | 1.92 | 19.2 | 9.524 | 8.571 | 8.000 |
| 56.000% | 36.0% | — | 0.72 | 2.88 | 28.8 | 14.286 | 12.857 | 12.000 |
| 58.000% (Boom-bap/House) | 48.0% | 16C | 0.96 | 3.84 | 38.4 | 19.048 | 17.143 | 16.000 |
| 60.000% | 60.0% | — | 1.20 | 4.80 | 48.0 | 23.810 | 21.429 | 20.000 |
| 62.000% (Laid-back) | 72.0% | 16D | 1.44 | 5.76 | 57.6 | 28.571 | 25.714 | 24.000 |
| 64.000% | 84.0% | — | 1.68 | 6.72 | 67.2 | 33.333 | 30.000 | 28.000 |
| 66.000% | 96.0% | 16E | 1.92 | 7.68 | 76.8 | 38.095 | 34.286 | 32.000 |
| 66.667% (Triplet) | 100.0% | 16E (exact) | 2.00 | 8.00 | 80.0 | 39.683 | 35.715 | 33.334 |

Note that hardware integer-pulse clocks snap the theoretical tick fractions in Table 3 to whole ticks (for instance, 2, 4, 6, and 8 ticks at 96 PPQN correspond closely to 54%, 58%, 62%, and 66.67%)1. Furthermore, perceived swing depends strongly on tempo12. Roger Linn noted that 54% loosens a straight groove without sounding overtly swung (9.524 ms at 126 BPM; 8.000 ms at 150 BPM), and that 62% feels looser at mid-tempos than mathematically exact 66.667%1. Supporting this tempo dependence in acoustic drumming, Friberg and Sundström (2002, *Music Perception* 19\[3\], as summarized in timing template documentation) observed that jazz ride-cymbal swing ratios decrease inversely with tempo—from roughly 3.5:1 (78% Linn equivalent) at 100–145 BPM, down to 2.24:1 (\~69%) at 160–210 BPM, and collapsing toward 52% at 240–300 BPM where the short note reaches a perceptual floor29.

### **Technique: Multi-Part Quantized Swing and Groove-Template Extraction**

**Physics and Theory Why.** Delaying even 16th steps by the swing offset formula preserves quarter-note and 8th-note phase stability while creating a predictable asymmetric cadence1:  
![][image2]  
Here, S is the Linn swing percentage (50–66.667%) and T\_{1/8} is the 8th-note duration1. Unlike random "humanize" timing jitter—which Roger Linn explicitly dismissed as ineffective8—systematic groove offsets drive repeatable physical entrainment8.  
**Exact Step-by-Step Procedure.**

> 1. Keep foundational anchors (four-on-the-floor kicks on steps 1, 5, 9, 13 and backbeat snares/claps on steps 5, 13\) locked at 0.000 ms12.  
> 2. Assign independent swing percentages per percussion layer—mirroring the original LinnDrum workflow where hi-hat, cabasa, and tambourine carry distinct swing settings27.  
> 3. Apply 54%–58% Linn swing (9.524–19.048 ms at 126 BPM) to house and techno 16th hats/shakers, or 60%–64% (23.810–33.333 ms at 126 BPM) for swung bass house and garage1.  
> 4. Shorten the note length of each delayed even 16th step by its forward shift (the method implemented in uClock shuffle engines) so bass or synth triggers do not overlap the following odd step32.  
> 5. Extract the master drum groove template and apply it to any off-beat 16th-note bassline or stab parts so rhythmic pairs align27.

**Parameter Ranges.**

* Subtle techno/house loosening: 52%–55% Linn (4.000–11.90 ms across 126–150 BPM)1.  
* Standard house / boom-bap swing: 56%–60% Linn (12.000–23.810 ms across 126–150 BPM)1.  
* Heavy garage / triplet shuffle: 62%–66.667% Linn (24.000–39.683 ms across 126–150 BPM)1.  
* Sequencer clock precision: Minimum 96 PPQN (ideally 480–960 PPQN) to avoid coarse 4%–8% quantization jumps11.

**Common Failure Modes and Diagnosis.**

* Zero audible swing change: Occurs when every programmed note sits on an odd 16th step (1, 3, 5, 7, 9, 11, 13, 15\)12. Diagnose by checking piano-roll step indices; only even 16th steps move under 16th-note swing12.  
* Cross-DAW percentage misconversion: Entering a 66% MPC triplet value directly into FL Studio or Cubase (0%–100% scale) yields only \~61.0% on the Linn scale rather than a triplet, whereas entering 54% MPC directly into FL Studio over-swings the groove to \~59.0% Linn1. Diagnose by measuring actual 2nd-16th delay in milliseconds against Table 3\.  
* Vintage TR-909 MIDI clock drift: Early V.1 ROM TR-909 units can drop external MIDI clock pulses under certain conditions38. Diagnose by recording 32 bars against a reference grid; sync via 24 PPQN DIN sync or upgrade the machine's ROM38.

## **4\. Micro-Timing Pocket Shifts, Precedence Thresholds, and Velocity Dynamics**

Producers shape rhythmic "pocket" by pushing (advancing) or pulling (delaying) entire percussion lanes—most often claps, snares, and hi-hats—by 5–20 ms relative to the grid1. Whether a 5–20 ms offset tightens a groove, injects laid-back tension, or causes destructive flamming is governed by empirical beat-bin perception, psychoacoustic precedence limits, and waveform summation1.  
In *Music Theory Spectrum* (2023), Danielsen, Johansson, and Stover formalize micro-timing tolerance using "beat bins"—the temporal window within which proximate onsets fuse into a single perceived beat41. Instructed performance experiments confirm that drummers systematically shift mean stroke onsets earlier when playing "pushed" and later when playing "laid-back" (Câmara et al., 2020b; Danielsen et al., 2015\)39. However, empirical groove perception varies sharply by genre: a 2013 study in *Musicae Scientiae* (vol. 17, no. 2\) testing kick and snare deviations of \-25 ms, \-15 ms, 0 ms, \+15 ms, and \+25 ms in a rock/pop pattern found that 0 ms quantized timing received the highest perceived quality ratings, and that snare deviations degraded quality more than equivalent kick shifts42. Likewise, Skaansar, Laeng, and Danielsen (2019) showed via pupillometry at 80 BPM that large bass-to-drum asynchronies (±40 ms and ±80 ms) increase cognitive processing effort, while Butterfield (2010) observed that listeners often struggle to tell which instrument leads at subtle sub-threshold offsets9.  
Psychoacoustic precedence (the Haas effect) establishes strict millisecond thresholds for layering percussive hits44. As synthesized by Litovsky et al. (1999, *JASA* 106:1633–1654), paired identical signals pass through a summing window (0–1 ms), a precedence/fusion window (1 ms to the echo threshold, where the leading wavefront controls localization and suppresses the lag), and an echo window where two distinct sounds separate14. For sharp percussive clicks, echo thresholds occur at just 2–10 ms (2–4 ms over headphones; \~4.3 ms mean binaural fusion threshold measured by Bianchi et al.; 5–10 ms over loudspeakers, or 1–5 ms fusion when the lag is attenuated by at least 2.5 dB), compared to 40–50 ms for speech13. Offsetting a *correlated* duplicate transient (such as a doubled snare or stacked clap) by 5–20 ms breaches the click echo threshold, generating flams and comb-filter notches starting at a first null of f\_null1 \= 1 / (2 \* delay\_sec)1.

| Micro-Timing Delay (ms) | 1st Comb Filter Null (Hz) | Comb Notch Spacing (Hz) | Kick \+ Clap Peak Level (dBFS) | Kick \+ Clap RMS (dBFS) | Combined Crest Factor (dB) |
| :---- | :---- | :---- | :---- | :---- | :---- |
| 0 ms (Aligned) | None | None | \+2.10 | \-12.24 | 14.35 |
| 2 ms | 250.0 | 500.0 | \+2.01 | \-12.27 | 14.28 |
| 5 ms | 100.0 | 200.0 | \+2.28 | \-12.41 | 14.68 |
| 10 ms | 50.0 | 100.0 | \+2.18 | \-12.21 | 14.38 |
| 15 ms | 33.3 | 66.7 | \+1.51 | \-12.34 | 13.84 |
| 20 ms | 25.0 | 50.0 | \+0.49 | \-12.42 | 12.91 |

By contrast, offsetting *uncorrelated, spectrally distinct* drum voices yields measurable headroom gains1. In a 48 kHz synthetic transient-summation simulation combining a \-3 dBFS kick (120-to-50 Hz chirp) with a \-3 dBFS clap (190 Hz body plus bandpass noise), aligning both at 0 ms sums peaks to \+2.10 dBFS with a 14.35 dB Crest Factor1. At 5 ms the synthetic peaks briefly reach \+2.28 dBFS before dropping monotonically at 10, 15, and 20 ms (+2.18, \+1.51, and \+0.49 dBFS)1. A 20 ms clap offset lowers combined Crest Factor by 1.44 dB (to 12.91 dB) and saves 1.61 dB of peak headroom relative to 0 ms alignment while keeping RMS within 0.18 dB (-12.24 vs \-12.42 dBFS)1.  
Velocity dynamics reinforce micro-timing pocket by sculpting hierarchical loudness and envelope contour20. Under the General MIDI 2 (GM-2) and Downloadable Sounds (DLS) square-law curve, velocity V (1–127) maps to gain via Gain (dB) \= 40 \* log10(V / 127), delivering double the decibel dynamic spread of linear 20 \* log10(V / 127\) scaling1. On analog drum machines such as the TR-909, per-voice accents also modulate VCA attack and decay alongside amplitude20.

| MIDI Velocity | GM-2 / DLS Attenuation (dB) | Linear Attenuation (dB) | Typical Club Percussion Role |
| :---- | :---- | :---- | :---- |
| 127 | 0.00 | 0.00 | Primary kick / downbeat clap accent |
| 115 | \-1.72 | \-0.86 | Strong off-beat open hi-hat |
| 100 | \-4.15 | \-2.08 | Standard on-beat closed hi-hat |
| 90 | \-5.98 | \-2.99 | Syncopated rim / percussive stab |
| 80 | \-8.03 | \-4.01 | Secondary 8th-note closed hi-hat |
| 64 | \-11.90 | \-5.95 | Soft off-beat 16th hi-hat |
| 48 | \-16.90 | \-8.45 | Pre-clap shaker anticipation |
| 35 | \-22.39 | \-11.19 | Snare / hat ghost note |
| 25 | \-28.23 | \-14.12 | Subtle 16th-note background texture |

### **Technique: Pocket Micro-Offsetting and Velocity-Driven Transient Shaping**

**Physics and Theory Why.** Offsetting spectrally distinct transients (kick vs clap) by 10–20 ms prevents simultaneous peak waveform superposition, reducing combined Crest Factor and reclaiming up to \~1.6 dB of peak headroom without sacrificing RMS density1. Pairing these shifts with 4–12 dB GM-2 velocity contrasts establishes clear metrical hierarchies across 16th-note subdivisions1.  
**Exact Step-by-Step Procedure.**

> 1. Anchor the primary kick drum at 0.0 ms as the fixed phase reference42.  
> 2. Advance ("push") claps or pre-snare transients by \-5 to \-15 ms on beats 2 and 4 to build forward urgency and decouple clap peaks from four-on-the-floor kicks1.  
> 3. Alternatively, delay ("pull") the clap by \+5 to \+20 ms for a laid-back groove, checking that combined drum-bus Crest Factor drops1.  
> 4. Shift non-correlated shaker or tambourine accents by \-5 to \-10 ms or \+5 to \+12 ms, keeping any correlated duplicate layers strictly within 0–1 ms (or spectrally separated via crossover EQ)1.  
> 5. Program four-tier GM-2 velocity curves on 16th hi-hats: downbeats at V \= 100–115 (-4.15 to \-1.72 dB), off-beat 8ths at V \= 90–100 (-5.98 to \-4.15 dB), weak 16ths at V \= 48–64 (-16.90 to \-11.90 dB), and ghost strokes at V \= 25–35 (-28.23 to \-22.39 dB)1.

**Parameter Ranges.**

* Pocket track-delay window: \-20 ms to \+20 ms (typical musical range ±5 to ±15 ms; 15–20 ms for maximum kick-clap peak decoupling)1.  
* Correlated layer fusion ceiling: ≤ 1.0 ms summing zone, or ≤ 2–4 ms on headphones before click echo separation14.  
* Velocity dynamic spread: 12–28 dB under GM-2 scaling (V \= 25–35 ghost notes vs V \= 115–127 accents)1.

**Common Failure Modes and Diagnosis.**

* Hollow, metallic comb filtering: Caused by shifting correlated or duplicated layers by 1–20 ms, carving periodic spectral notches starting at 25–250 Hz1. Diagnose by summing the drum bus to mono and inspecting a spectrum analyzer; align correlated layers below 0.1 ms or filter overlapping frequency bands.  
* Unwanted double-hit flams: Caused by separating sharp percussive clicks past the 2–10 ms echo threshold14. Diagnose on headphones (where echo thresholds drop to 2–4 ms)14; tighten offset inside 1 ms or soften the secondary layer's attack.  
* Loss of straight-genre tightness: Caused by dragging core backbeat snares past ±15–25 ms in straight 4/4 styles42. Diagnose via blind A/B comparison against 0 ms; if groove integrity degrades as shown in the *Musicae Scientiae* timing study, keep the snare body near 0 ms and restrict ±10–20 ms offsets to pre-claps and auxiliary percussion42.

## **5\. Syncopation, 3-over-4 Polyrhythms, and 3/16 Polymeters in Tech and Bass House**

In four-on-the-floor tech house and bass house, rhythmic tension against the steady quarter-note kick relies on syncopation and cross-rhythmic cycles commonly grouped under "3-over-4"48. Technically, club arrangements distinguish between two distinct mechanisms: **3/16 polymeters** (a 3-step dotted-8th cycle rotating across a 16-step 4/4 grid) and **true 3-over-4 polyrhythms** (3 equally spaced events spanning one 4-beat bar)1.  
A **3/16 polymeter** repeats a 3-sixteenth-note motif (0.75 beats, or dotted 8th: 357.143 ms at 126 BPM, 321.429 ms at 140 BPM, 300.000 ms at 150 BPM) across a 16-step bar1. Because the least common multiple LCM(3, 16\) \= 48 steps, the cycle takes exactly three 4/4 bars to realign with step 11. During that 3-bar rotation, triggers land on steps \[1, 4, 7, 10, 13, 16\] in Bar 1, shift to steps \[3, 6, 9, 12, 15\] in Bar 2, and move to steps \[2, 5, 8, 11, 14\] in Bar 3 before resolving back onto Bar 4 step 11. Notice how Bar 1 emphasizes downbeat-plus-dotted-16th syncopations, Bar 2 hits every off-beat 8th and "e/a" position except beat 3 (step 9), and Bar 3 strikes beat 2 (step 5\) while skipping downbeat 11.  
By contrast, a **true 3-over-4 polyrhythm** partitions a single 4-beat bar (1,904.762 ms at 126 BPM; 1,714.286 ms at 140 BPM; 1,600.000 ms at 150 BPM) into three equal intervals of 4/3 beats (5.333 sixteenth notes)1. Sharing a common LCM(3, 4\) \= 12 grid (8th-note triplets across four beats), the three hits fall on beat positions **1.000, 2.333, and 3.667**—equivalent to continuous 16th-step coordinates **1.00, 6.33, and 11.67**1. Each hit is separated by **634.92 ms at 126 BPM**, **571.43 ms at 140 BPM**, and **533.33 ms at 150 BPM**1.

| Pattern Architecture | Cycle Resolution (LCM) | Grid Steps / Beat Coordinates | Interval @ 126 BPM | Interval @ 140 BPM | Interval @ 150 BPM | Primary Club Application |
| :---- | :---- | :---- | :---- | :---- | :---- | :---- |
| 3/16 Polymeter (Dotted-8th) | 48 steps (3 bars of 4/4) | Bar 1 \[1,4,7,10,13,16\]; Bar 2 \[3,6,9,12,15\]; Bar 3 \[2,5,8,11,14\] | 357.143 ms | 321.429 ms | 300.000 ms | Tech house tom/perc loops, 3/16 bass plucks, chord arps |
| True 3-over-4 Polyrhythm | 12 subdivisions (1 bar of 4/4) | Beats 1.000, 2.333, 3.667 (16th steps 1.00, 6.33, 11.67) | 634.92 ms | 571.43 ms | 533.33 ms | Bass house triplet stabs, vocal chops, tension fills |

Syncopation heightens groove contrast when weak 16th positions (such as steps 4, 7, 10, or 16\) receive V \= 100–115 accents while downbeat step 1 is muted or ducked behind the kick1. Because electronic phrasing relies on 4- and 8-bar structural blocks, producers typically reset 3/16 polymetric clips every 4 bars—either letting the 3-bar cycle complete and inserting a 1-bar fill on Bar 4, or resetting the loop at Bar 5 step 1 so phrases remain balanced48.

### **Technique: 3-over-4 Polyrhythm and 3/16 Polymeter Programming in 4/4 Club Grooves**

**Physics and Theory Why.** Layering a 3-unit periodicity against a 4/4 pulse produces continuous phase rotation1. In a 3/16 polymeter, a constant dotted-8th interval (300.000–357.143 ms) cycles through all four 16th-note grid phases across 48 steps; in a true 3-over-4 polyrhythm, the 1.333-beat span bypasses binary 16th quantization altogether, generating cross-rhythmic suspension that snaps back into phase on every bar downbeat1.  
**Exact Step-by-Step Procedure.**

> 1. Lock the 4/4 foundation with kicks on steps 1, 5, 9, 13 and claps on steps 5 and 1312.  
> 2. To program a **3/16 polymeter** (conga, tom, rim, or bass pluck): loop a 3-step clip length (3/16) and trigger step 1, confirming rotations land on \[1,4,7,10,13,16\], \[3,6,9,12,15\], and \[2,5,8,11,14\] across Bars 1–31.  
> 3. To align a 3/16 polymeter with 4-bar house phrasing, terminate the 3-bar cycle at Bar 3 step 16 and insert a dedicated turnaround fill on Bar 4 (or force clip re-trigger on Bar 5 step 1\)1.  
> 4. To program a **true 3-over-4 polyrhythm** (bass house triplet stabs or vocal chops): set the MIDI grid to 1/8T (8th-note triplets, giving 12 subdivisions per 4/4 bar) and place hits on triplet steps 1, 5, and 9 (beats 1.000, 2.333, and 3.667)1.  
> 5. Program an asymmetric 3-note velocity or pitch contour (such as V \= 110, 75, 95 across a 3-tone chord arpeggio) inside 3/16 cells so harmonic accents evolve on every bar pass1.

**Parameter Ranges.**

* 3/16 polymeter step period: 300.000–357.143 ms across 126–150 BPM; 48-step (3-bar) full resolution1.  
* True 3-over-4 polyrhythm period: 533.33–634.92 ms across 126–150 BPM; 12-subdivision (1-bar) resolution1.  
* Syncopated accent contrast: 6–12 dB between accented weak steps (V \= 110–127) and ghost triggers (V \= 64–80)1.

**Common Failure Modes and Diagnosis.**

* Unintended Bar-5 phase offset: Allowing a 48-step (3-bar) polymeter to free-run across a 64-step (4-bar) drop causes Bar 5 to begin mid-cycle on \[3,6,9,12,15\]1. Diagnose by checking MIDI clip start alignment at Bar 5; insert explicit 4-bar loop-reset boundaries.  
* Swing-template distortion on true 3-over-4 hits: Applying 16th-note swing (58%–62%) to a MIDI lane containing triplet beats 2.333 and 3.667 skews even-step proximity if re-quantized to 16ths1. Diagnose by verifying beat coordinates (1.000, 2.333, 3.667); exclude tuplet lanes from 16th-note swing pools.  
* Kick-to-bass phase collisions: During Bar 1 step 1 and Bar 3 step 5, a 3/16 polymetric bass collides directly with the four-on-the-floor kick1. Diagnose via low-end RMS metering below 200 Hz; trigger kick-keyed sidechain ducking on the bass lane or mute polymetric triggers falling on steps 1, 5, 9, and 13\.

## **6\. Layering Vocals Over Bass Drops Without Rhythmic or Spectral Clash**

Superimposing an upfront vocal over a dense bass drop forces vocal consonants, midrange bass harmonics, sub-bass fundamentals, and spatial reflections to compete inside hot club loudness ceilings—often mastered to \-10 to \-6 LUFS per electronic production benchmarks (compared to \-14 LUFS and \-1 dBTP for streaming-safe masters)15. Eliminating clash requires coordinated harmonic key/sub-bass alignment via the Camelot wheel alongside precision-timed sidechain ducking across both the bass/synth bus and spatial effect returns15.  
An explicit evidentiary caveat applies here: while speech echo thresholds (40–50 ms per Litovsky et al., 1999\) and vocal perturbation of rhythmic feel (Danielsen, 2006\) are documented in academic literature, no controlled empirical benchmark in the consulted acoustics or musicology sources specifies an optimal millisecond timing offset between vocal syllable onsets and bass-drop transients46. Consequently, professional practice resolves vocal-over-drop masking using documented DSP sidechain dynamics, BPM-locked release recovery, and spatial punch-out routing rather than arbitrary vocal timing shifts15.  
Harmonic alignment begins with the Camelot wheel, which maps all 24 keys from 1A to 12B—minor keys (A) on the inner ring and relative major keys (B) on the outer ring17. Producers match vocal acapellas to bass drops using exact key matches (such as 8A A minor), relative major/minor switches (8A ↔ 8B C major), ±1 wheel steps (7A D minor or 9A E minor), or \+2 energy boosts (10A B minor)17. Locking the Camelot key fixes the sub-bass root fundamental inside the 36.708–69.296 Hz club sub window (MIDI 26 D1 to MIDI 37 C\#2)1. For example, 8A (A minor) centers the sub root at A1 (MIDI 33, 55.000 Hz, 18.182 ms period), sitting squarely inside the 50–60 Hz TR-909 kick region, whereas 7A (D minor) anchors at D1 (MIDI 26, 36.708 Hz) and 9A (E minor) anchors at E1 (MIDI 28, 41.203 Hz)1.

| Camelot Code | Musical Key | Root Sub MIDI Note (Octave 1–2) | Sub Fundamental Frequency (Hz) | 1 Waveform Period (ms) | Compatible Camelot Transitions |
| :---- | :---- | :---- | :---- | :---- | :---- |
| 1A | G\# / Ab minor | G\#1 (MIDI 32\) | 51.913 | 19.263 | 12A, 2A, 1B |
| 2A | D\# / Eb minor | D\#1 (MIDI 27\) | 38.891 | 25.713 | 1A, 3A, 2B |
| 3A | Bb minor | A\#1 (MIDI 34\) | 58.270 | 17.161 | 2A, 4A, 3B |
| 4A | F minor | F1 (MIDI 29\) | 43.654 | 22.907 | 3A, 5A, 4B |
| 5A | C minor | C2 (MIDI 36\) | 65.406 | 15.289 | 4A, 6A, 5B |
| 6A | G minor | G1 (MIDI 31\) | 48.999 | 20.409 | 5A, 7A, 6B |
| 7A | D minor | D1 (MIDI 26\) | 36.708 | 27.242 | 6A, 8A, 7B |
| 8A | A minor | A1 (MIDI 33\) | 55.000 | 18.182 | 7A, 9A, 8B |
| 9A | E minor | E1 (MIDI 28\) | 41.203 | 24.270 | 8A, 10A, 9B |
| 10A | B minor | B1 (MIDI 35\) | 61.735 | 16.198 | 9A, 11A, 10B |
| 11A | F\# minor | F\#1 (MIDI 30\) | 46.249 | 21.622 | 10A, 12A, 11B |
| 12A | C\# / Db minor | C\#2 (MIDI 37\) | 69.296 | 14.431 | 11A, 1A, 12B |

In the time and frequency domains, audio-engineering guides recommend dual sidechain routing: keyed dynamic ducking on competing bass/synth harmonics, plus a "spatial punch-out" bus on reverb and delay returns15. Instantaneous 0.0 ms compressor attacks create digital square-wave discontinuities audible as clicks; therefore, production guides specify 1.0–5.0 ms attack times (or 1–3 ms lookahead)15. On self-compressing buses or drum-keyed circuits, a 150 Hz internal sidechain high-pass filter prevents sub-bass energy below 150 Hz from over-triggering gain reduction, while linked stereo compression and active Plugin Delay Compensation (PDC) maintain sample-accurate phase alignment15.

### **Technique: Harmonic-Rhythmic Alignment and Sidechain Spatial Punch-Out for Vocal Drops**

**Physics and Theory Why.** Vocal intelligibility collapses when mid-bass harmonics and dense reverb tails fill the millisecond intervals between vocal syllables15. Dynamic sidechain ducking keyed by the dry vocal stem—with release times calibrated to 1/32–1/8 grid periods (50.00–238.10 ms) so gain reduction returns cleanly to 0 dB between triggers—carves rhythmic clarity without choking \-10 to \-6 LUFS drop impact1.  
**Exact Step-by-Step Procedure.**

> 1. Match vocal and bass-drop keys using the Camelot wheel (same code, ±1 step, or relative A ↔ B) and verify the sub-bass root fundamental sits cleanly within 36.708–69.296 Hz (MIDI 26–37)1.  
> 2. Group mid-bass and drop synth layers onto a dedicated bus, leaving sub frequencies below 150 Hz intact (or processing via dynamic EQ / spectral suppression) so low-end weight stays consistent15.  
> 3. Insert a sidechain compressor, dynamic EQ, or resonance suppressor on the drop-synth bus keyed from the dry lead vocal stem, with linked stereo detection and automatic PDC enabled15.  
> 4. Set attack to 1.0–5.0 ms (or 1–3 ms lookahead) to prevent clicks, and engage a 150 Hz internal sidechain HPF on any bass/drum self-compression paths15.  
> 5. Tune release so the gain-reduction meter snaps completely back to 0 dB within one rhythmic subdivision: 50.00–59.52 ms (1/32) for choppy vocal hooks or 100.00–238.10 ms (1/16 to 1/8 across 126–150 BPM) for sustained lyrics1.  
> 6. Route all 100% wet vocal reverb and delay returns into a "Spatial Punch-Out" auxiliary bus sidechained by the dry lead vocal so ambient tails swell only in the silent gaps between phrases15.

**Parameter Ranges.**

* Sidechain attack / lookahead: 1.0–5.0 ms attack (avoid 0.0 ms) or 1–3 ms lookahead15.  
* Internal sidechain HPF: 150 Hz15.  
* BPM-locked release recovery: 50.00–59.52 ms (1/32), 100.00–119.05 ms (1/16), or 200.00–238.10 ms (1/8) across 126–150 BPM1.  
* Loudness and peak targets (industry benchmarks): \-10 to \-6 LUFS for club masters; \-14 LUFS and \-1 dBTP for streaming-safe releases18.

**Common Failure Modes and Diagnosis.**

* Audible onset clicks on ducked bass: Caused by 0.0 ms compressor attack creating a sharp waveform step discontinuity15. Diagnose by soloing the bass bus; raise attack to 1.0–5.0 ms or enable 1–3 ms lookahead until clicks disappear15.  
* Pinned gain reduction (stuck at \-6 dB): Caused by over-long release constants or excessive threshold depth preventing full 0 dB meter recovery between triggers, draining drop energy15. Diagnose on the gain-reduction meter; shorten release to 1/32–1/16 duration or raise threshold until 0 dB recovery occurs before every subsequent hit1.  
* Stereo image wobble and parallel phase smear: Caused by unlinked dual-mono sidechain detection or bypassed PDC15. Diagnose with a stereo correlation meter; enforce linked stereo compression and verify DAW PDC across all sidechain and parallel buses15.

#### **Works cited**

> 1. [unknown\_url](http://docs.google.com/unknown_url)  
> 2. Ambiguity in Tempo Perception: What Draws Listeners to Different, [https\://www\.researchgate.net/publication/249979718\_Ambiguity\_in\_Tempo\_Perception\_What\_Draws\_Listeners\_to\_Different\_Metrical\_Levels](https://www.researchgate.net/publication/249979718_Ambiguity_in_Tempo_Perception_What_Draws_Listeners_to_Different_Metrical_Levels)  
> 3. The chronnectome of musical beat, [https\://ricerca.uniba.it/retrieve/dd9e0c67-2ad1-1e9c-e053-3a05fe0a45ef/Toiviainen19\_Chronnectome%20of%20musical%20beat.pdf](https://ricerca.uniba.it/retrieve/dd9e0c67-2ad1-1e9c-e053-3a05fe0a45ef/Toiviainen19_Chronnectome%20of%20musical%20beat.pdf)  
> 4. Hunting for the beat in the body: on period and phase locking in, [https\://www\.frontiersin.org/journals/human-neuroscience/articles/10.3389/fnhum.2014.00903/full](https://www.frontiersin.org/journals/human-neuroscience/articles/10.3389/fnhum.2014.00903/full)  
> 5. Half-Time and Double-Time Explained \| EDM Ghost Production, [https\://edm-ghost-production.com/dj-knowledge-base/half-time-and-double-time-explained](https://edm-ghost-production.com/dj-knowledge-base/half-time-and-double-time-explained)  
> 6. Dubstep Tempo: 140 BPM, Half-Time Feel and Grid Choices, [https\://tempo-finder.com/dubstep-tempo/](https://tempo-finder.com/dubstep-tempo/)  
> 7. Half-Time BPM Calculator: What Is Half-Time and Double-Time?, [https\://bpmcalc.com/half-time-bpm/](https://bpmcalc.com/half-time-bpm/)  
> 8. What Is Quantize? (And How Much of the Grid Your Part Wants), [https\://songcage.com/blog/what-is-quantize/](https://songcage.com/blog/what-is-quantize/)  
> 9. Microtiming and Mental Effort: Onset Asynchronies in Musical, [https\://scispace.com/pdf/microtiming-and-mental-effort-onset-asynchronies-in-musical-nf6b16gsxo.pdf](https://scispace.com/pdf/microtiming-and-mental-effort-onset-asynchronies-in-musical-nf6b16gsxo.pdf)  
> 10. Iain Harper's Blog, [https\://iain.so/](https://iain.so/)  
> 11. Swing \- Zoe Blade, [https\://notebook.zoeblade.com/Swing.html](https://notebook.zoeblade.com/Swing.html)  
> 12. How to Make Boom Bap Beats on an MPC: Drums & Swing (2026), [https\://guiorecords.com/groove-gazette/how-to-make-boom-bap-beats-on-mpc.html](https://guiorecords.com/groove-gazette/how-to-make-boom-bap-beats-on-mpc.html)  
> 13. FINAL THESIS.pdf \- University of Huddersfield Repository, [https\://eprints.hud.ac.uk/id/eprint/30196/1/FINAL%20THESIS.pdf](https://eprints.hud.ac.uk/id/eprint/30196/1/FINAL%20THESIS.pdf)  
> 14. Experimental Evidence for a Cochlear Source of the Precedence Effect, [https\://pmc.ncbi.nlm.nih.gov/articles/PMC3767875/](https://pmc.ncbi.nlm.nih.gov/articles/PMC3767875/)  
> 15. Sidechain compression: the complete mixing guide \- ACE Studio, [https\://acestudio.ai/blog/sidechain-compression-the-ultimate-guide/](https://acestudio.ai/blog/sidechain-compression-the-ultimate-guide/)  
> 16. Improve Reverb with Sidechain Ducking \- Mastering.com, [https\://mastering.com/improve-reverb-with-sidechain-ducking/](https://mastering.com/improve-reverb-with-sidechain-ducking/)  
> 17. Interactive Camelot Wheel: Compatible Keys \| Mixed In Key, [https\://mixedinkey.com/camelot-wheel/](https://mixedinkey.com/camelot-wheel/)  
> 18. LUFS and Loudness Standards Explained \- EDM Ghost Production, [https\://edm-ghost-production.com/dj-knowledge-base/lufs-and-loudness-standards](https://edm-ghost-production.com/dj-knowledge-base/lufs-and-loudness-standards)  
> 19. What Is a Sequencer? Step Sequencers, Piano Rolls and MIDI, [https\://www\.musegen.ai/blog/what-is-a-sequencer](https://www.musegen.ai/blog/what-is-a-sequencer)  
> 20. How does a drum machine work? Voices and triggers \- Lumbeat, [https\://lumbeat.com/drum-machine/learn/how-a-drum-machine-works/](https://lumbeat.com/drum-machine/learn/how-a-drum-machine-works/)  
> 21. Roland TR-909: The Drum Machine That Defined Electronic Music, [https\://vibebox.studio/en/learn/techno/roland-tr-909](https://vibebox.studio/en/learn/techno/roland-tr-909)  
> 22. The Genre Landscape \- Beat Kitchen, [https\://beatkitchen.io/guides/electronic-music/01-genre-landscape/](https://beatkitchen.io/guides/electronic-music/01-genre-landscape/)  
> 23. Tactus ≠ Tempo: Some Dissociations Between Attentional Focus, [https\://kb.osu.edu/bitstreams/e8fcac52-ce69-571e-bbdb-d5370f83d203/download](https://kb.osu.edu/bitstreams/e8fcac52-ce69-571e-bbdb-d5370f83d203/download)  
> 24. FROM RHYTHM PATTERNS TO PERCEIVED TEMPO \- ISMIR 2007, [https\://ismir2007.ismir.net/proceedings/ISMIR2007\_p519\_seyerlehner.pdf](https://ismir2007.ismir.net/proceedings/ISMIR2007_p519_seyerlehner.pdf)  
> 25. Tempo and Rhythm \- TAP LAB, [https\://taplab.psy.msu.edu/wp-content/uploads/2014/10/McAuley\_2010.pdf](https://taplab.psy.msu.edu/wp-content/uploads/2014/10/McAuley_2010.pdf)  
> 26. What Is The BPM For Dubstep? Tips For Mixing 140\! \| DJ.Studio, [https\://dj.studio/blog/bpm-for-dubstep](https://dj.studio/blog/bpm-for-dubstep)  
> 27. What Is Swing in Music Production? Swing Percentages Explained, [https\://www\.trackslab.com/what-is-swing-in-music-production/](https://www.trackslab.com/what-is-swing-in-music-production/)  
> 28. Global Groove / Swing \- SunVox \- WarmPlace.ru., [https\://warmplace.ru/forum/viewtopic.php?t=4465](https://warmplace.ru/forum/viewtopic.php?t=4465)  
> 29. The machines \- Feel Good Metronome, [https\://feelgoodmetronome.com/machines/](https://feelgoodmetronome.com/machines/)  
> 30. DAW & Drum Machine Swing \- Page 2 of 4 \- Attack Magazine, [https\://www\.attackmagazine.com/technique/passing-notes/daw-drum-machine-swing/2/](https://www.attackmagazine.com/technique/passing-notes/daw-drum-machine-swing/2/)  
> 31. Swing Rhythm in Classic Drum Breaks From Hip-Hop's \| PDF \- Scribd, [https\://www\.scribd.com/document/344508635/Swing-Rhythm-in-Classic-Drum-Breaks-From-Hip-hop-s](https://www.scribd.com/document/344508635/Swing-Rhythm-in-Classic-Drum-Breaks-From-Hip-hop-s)  
> 32. midilab/uClock: A Library to implement BPM clock tick calls using, [https\://registry.platformio.org/libraries/midilab/uClock](https://registry.platformio.org/libraries/midilab/uClock)  
> 33. LDB-1se User Manual \- Delptronics, [https\://delptronics.com/documents/LDB1seUserManual.pdf](https://delptronics.com/documents/LDB1seUserManual.pdf)  
> 34. Drum machine glossary: terms from accent to swing \- LumBeat, [https\://lumbeat.com/drum-machine/glossary/](https://lumbeat.com/drum-machine/glossary/)  
> 35. Linn Drum Machine Guide: The LM-1, LinnDrum and 9000 \- Tapechild, [https\://tapechild.com/blog/linn-drum-machine](https://tapechild.com/blog/linn-drum-machine)  
> 36. Similarity and Style in Electronic Dance Music Drum Rhythms, [https\://www\.tdx.cat/bitstream/handle/10803/543841/tdgm.pdf?sequence=1](https://www.tdx.cat/bitstream/handle/10803/543841/tdgm.pdf?sequence=1)  
> 37. note length, swing & micro-timing for house loops – belterbox, [https\://belterbox.eu/blogs/the-belter-blog/make-your-loop-breathe-micro-note-length-timing-tricks](https://belterbox.eu/blogs/the-belter-blog/make-your-loop-breathe-micro-note-length-timing-tricks)  
> 38. Sync Or Swim \- Semi-automatic, [http\://mezzoauto.blogspot.com/2021/04/syncFSKDINMIDIclock.html](http://mezzoauto.blogspot.com/2021/04/syncFSKDINMIDIclock.html)  
> 39. Mapping timing and intensity strategies in drum-kit performance of a, [https\://www\.tandfonline.com/doi/full/10.1080/09298215.2022.2150649](https://www.tandfonline.com/doi/full/10.1080/09298215.2022.2150649)  
> 40. What Is Double Tracking (Doubling)? Vocals and Guitars Explained, [https\://musicproductionglossary.com/what-is-doubling/](https://musicproductionglossary.com/what-is-doubling/)  
> 41. Bins, Spans, and Tolerance: Three Theories of Microtiming Behavior, [https\://academic.oup.com/mts/article/45/2/181/7234305](https://academic.oup.com/mts/article/45/2/181/7234305)  
> 42. The influence of microtiming on the perceived groove quality of a, [https\://www\.researchgate.net/publication/237423294\_Music\_on\_the\_timing\_grid\_The\_influence\_of\_microtiming\_on\_the\_perceived\_groove\_quality\_of\_a\_simple\_drum\_pattern\_performance](https://www.researchgate.net/publication/237423294_Music_on_the_timing_grid_The_influence_of_microtiming_on_the_perceived_groove_quality_of_a_simple_drum_pattern_performance)  
> 43. The Effect of Expert Performance Microtiming on Listeners ... \- PMC, [https\://pmc.ncbi.nlm.nih.gov/articles/PMC5050221/](https://pmc.ncbi.nlm.nih.gov/articles/PMC5050221/)  
> 44. An Acoustics Primer Fundamentals \- Recording Magazine Resources, [https\://www\.recordingmag.com/resources/recording-info/acoustics-monitoring/acoustics-primer/](https://www.recordingmag.com/resources/recording-info/acoustics-monitoring/acoustics-primer/)  
> 45. The precedence effect, [https\://acousticslab.org/RECA293/293Files/293Downloads/LitovskyEtAl1999\_Precedence.pdf](https://acousticslab.org/RECA293/293Files/293Downloads/LitovskyEtAl1999_Precedence.pdf)  
> 46. When the First Pulse Fades 75% Reduction in Precedence Effect in, [https\://scholars.cityu.edu.hk/files/489105483/483387616.pdf](https://scholars.cityu.edu.hk/files/489105483/483387616.pdf)  
> 47. Behavioral and objective measures of the precedence effect, [https\://backend.orbit.dtu.dk/ws/files/60237836/FedericaBianchi\_PosterARO.pdf](https://backend.orbit.dtu.dk/ws/files/60237836/FedericaBianchi_PosterARO.pdf)  
> 48. Writing Progressive House Chords and Melodies That Actually, [https\://www\.myloops.net/writing-progressive-house-chords-and-melodies](https://www.myloops.net/writing-progressive-house-chords-and-melodies)  
> 49. Free Drum and Percussion Generator \| Export MIDI, [https\://www\.transmissionsamples.com/tutorials/tools-and-calculators/drum-and-percussion-generator](https://www.transmissionsamples.com/tutorials/tools-and-calculators/drum-and-percussion-generator)  
> 50. GitHub \- hejijunhao/whiplash: Hermes Agent plugin that jams on, [https\://github.com/hejijunhao/whiplash](https://github.com/hejijunhao/whiplash)  
> 51. Trance Lab · Make psytrance & techno online, free, [https\://psy.agu.com.ar/en/](https://psy.agu.com.ar/en/)  
> 52. How to Tune a Kick Drum to Fit Your Track \- FaderPro Blog, [https\://blog.faderpro.com/techniques/how-to-tune-a-kick-drum-to-fit-your-track/](https://blog.faderpro.com/techniques/how-to-tune-a-kick-drum-to-fit-your-track/)  
> 53. Microtiming in Early Funk \- Gesellschaft für Musiktheorie, [https\://www\.gmth.de/zeitschrift/artikel/1224.aspx](https://www.gmth.de/zeitschrift/artikel/1224.aspx)  
> 54. Camelot Wheel Chart: All 24 Keys for DJs \| DJ.Studio, [https\://dj.studio/blog/camelot-wheel](https://dj.studio/blog/camelot-wheel)  
> 55. Camelot Wheel \| Harmonic Mixing Chart for DJs \- Neume, [https\://neume.io/camelot-wheel](https://neume.io/camelot-wheel)  
> 56. Camelot Wheel Chart & Calculator \- Harmonic Mixing Key Guide, [https\://tunetapper.com/tools/camelot](https://tunetapper.com/tools/camelot)

[image1]: <data:image/png;base64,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>

[image2]: <data:image/png;base64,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>