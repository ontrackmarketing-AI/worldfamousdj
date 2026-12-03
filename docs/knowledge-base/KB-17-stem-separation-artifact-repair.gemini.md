# **KB-17: AI Stem-Separation Artifact Repair and Hybrid Remixes**

AI music source separation models—chiefly Band-Split RoPE Transformer (BS-RoFormer) and Meta's fine-tuned Hybrid Transformer Demucs (htdemucs\_ft)—leave predictable acoustic defects caused by Short-Time Fourier Transform (STFT) windowing, subband masking, and time-domain reconstruction limits1. Production-grade hybrid remixes require pairing systematic stem triage with targeted DSP repair chains: lookahead transient-safe expansion, dynamic equalization across 6–12 kHz metallic swish, even-order harmonic saturation with band-limited plate masking on vocals, Mid/Side vocal-pocket carving on instrumentals, clean sub-bass resynthesis below 100 Hz, and sample-aligned transient layering on smeared drums.  
Benchmark Signal-to-Distortion Ratio (SDR) ceilings on MUSDB18-HQ reach 9.80–11.99 dB for BS-RoFormer and 9.00 dB for released htdemucs\_ft weights (9.20 dB in the paper's unreleased sparse-attention configuration), confirming that measurable interference and phase distortion persist even in state-of-the-art extractions4. Note that while the model architectures, perceptual distortion frameworks, and spatial error measurements cited throughout this guide derive from published audio DSP research, the specific DAW processor settings (thresholds, Q factors, time constants, and LUFS/dBTP targets) represent operational studio baselines calibrated to those physical failure modes rather than standardized academic ablation results.

## **1\. Separation Architectures and Quantitative Artifact Taxonomy**

Diagnosing why a specific artifact appears in an extracted stem begins with the signal-processing geometry of each separator. BS-RoFormer operates in the complex time-frequency domain at a 44.1 kHz stereo sample rate, typically transforming audio via a 2,048-sample periodic Hann window with a 441-sample hop (512 samples in Mel-band variants) before dividing the complex spectrum into uneven, non-overlapping subbands fed to hierarchical Rotary Position Embedding (RoPE) Transformers to estimate complex Ideal Ratio Masks (cIRMs)1. At 44,100 Hz, a 2,048-point FFT produces 21.53 Hz bin spacing, a 46.44 ms analysis window, and a 10.00 ms frame step (78.47% overlap). Critically, BS-RoFormer's standard band-split module groups 2 bins per band below 1,000 Hz (43.07 Hz/band), 4 bins from 1,000–2,000 Hz (86.13 Hz/band), 12 bins from 2,000–4,000 Hz (258.40 Hz/band), 24 bins from 4,000–8,000 Hz (516.80 Hz/band), 48 bins from 8,000–16,000 Hz (1,033.59 Hz/band), and divides frequencies above 16,000 Hz into two wide bands8.  
In contrast, htdemucs\_ft runs a four-model bag fine-tuned per source on top of Hybrid Transformer Demucs, bridging parallel waveform and spectrogram U-Nets with a cross-domain Transformer bottleneck2. Its spectral branch uses nfft \= 4096 and hop\_length \= 1024 with a Hann window and 1,536-sample reflect padding at 44.1 kHz3, yielding 10.77 Hz frequency resolution, a 92.88 ms analysis window, and a 23.22 ms frame step. Public htdemucs\_ft inference is capped at a 7.8-second segment length (39/5 seconds)13, whereas BS-RoFormer processes 8.0- to 10.0-second chunks8. At 120 BPM (2,000 ms per 4/4 bar), a 7.8-second segment spans 3.9 bars, creating audible seam transitions near bar boundaries unless overlap-add (OA) deframing is applied17.

| Parameter or Metric | BS-RoFormer (Base / Large) | HTDemucs Fine-Tuned (htdemucs\_ft) |
| :---- | :---- | :---- |
| Architecture Type | Complex STFT Band-Split \+ RoPE Transformer1 | Parallel Waveform/Spectrogram Bi-U-Net \+ Transformer2 |
| STFT n\_fft / hop\_length | 2,048 / 441 (10.00 ms hop; 21.53 Hz/bin)9 | 4,096 / 1,024 (23.22 ms hop; 10.77 Hz/bin)3 |
| Analysis Window / Segment | 46.44 ms Hann / 8.0–10.0 s chunks8 | 92.88 ms Hann / 7.8 s max segment13 |
| MUSDB18-HQ Mean SDR | 9.80 dB (MUSDB only) / 11.99 dB (+500 songs, OA)5 | 9.00 dB released FT (9.20 dB unreleased sparse LSH)4 |
| Per-Stem SDR (Vocals / Drums) | 10.66–12.72 dB / 9.49–12.91 dB8 | 9.20–9.37 dB / 10.08–10.83 dB6 |
| Per-Stem SDR (Bass / Other) | 11.31–13.32 dB / 7.73–9.01 dB8 | 10.39–10.47 dB / 6.30–6.40 dB6 |

Five distinct separation artifacts arise across both models and define the troubleshooting targets for all downstream repair chains.  
**Vocal Bleed in Instrumental Stems (250 Hz–4.5 kHz):** In two-stem vocal/instrumental workflows and multi-model pipelines where the accompaniment or "other" stem is derived via time-domain subtraction (mixture minus estimated vocals, bass, and drums)8, any cIRM phase error or magnitude underestimation in the vocal stem leaves hollowed vocal formants, breaths, and reverb tails embedded inside the instrumental. Because overlapping harmonics between lead vocals, guitars, and keyboards resist clean mask partitioning21, the "other" stem consistently exhibits the lowest benchmark SDR (6.30–9.01 dB) across both architectures6.  
**Hi-Hat and Cymbal Metallic "Swish" in Vocals (6–16 kHz):** Time-frequency masking produces localized estimation errors—isolated spectral peaks and holes across the STFT power spectrum—perceived as "musical noise," "birdies," or metallic swishing22. Because BS-RoFormer merges 48 STFT bins into each subband token between 8,000 and 16,000 Hz (\~1,033.59 Hz per band)8, high-frequency mask precision coarsens where vocal sibilance (6–9 kHz) intersects cymbal wash (6–12 kHz). Moreover, lossy inputs such as 256 kbps AAC truncate audio bandwidth at 16 kHz, forcing neural separators to hallucinate high-frequency sibilance26.  
**Low-End Ghost Bleed (20–120 Hz):** Kick fundamentals (40–65 Hz) and sub-bass pitches from E1 (41.20 Hz, MIDI 28\) through G1 (49.00 Hz, MIDI 31\) sit just 2.45–2.75 Hz apart per semitone27—narrower than a single STFT bin in either htdemucs\_ft (10.77 Hz) or BS-RoFormer (21.53 Hz)3. Consequently, low-frequency kick thud leaks into isolated vocals during dense choruses, while bass sustain bleeds into drum stems and kick transients smear into extracted bass stems.  
**Transient Smearing on Drums (0–20 kHz, \<15 ms onsets):** Even though BS-RoFormer trains with a multi-resolution STFT loss (\[4096, 2048, 1024, 512, 256\] windows at a 147-sample / 3.33 ms hop)1 and htdemucs\_ft includes a parallel waveform encoder2, inference still applies 46.44 ms or 92.88 ms spectral frames across rapid drum strikes3. Mask transitions blur initial waveform slopes, introduce pre-ringing before downbeats, and collapse drum peak-to-RMS Crest Factor.  
**Stereo Phase Warble (200 Hz–12 kHz):** Independent left/right channel masking perturbs interaural time differences (ΔITD) and interaural level differences (ΔILD). In a 2025 spatial evaluation of htdemucs\_ft on stereo and binaural MUSDB18-HQ tracks, Namballa documented nonzero ΔITD values even on gain-panned stereo stems—demonstrating interchannel temporal distortion—alongside 0–3 dB ΔILD deviations across azimuth angles (though htdemucs\_ft outperformed OpenUnmix and Spleeter across all tested angles)28. Audibly, this phase instability creates hollow comb filtering, phantom-center wander, and watery modulation on sustained vocal notes7.

## **2\. Extracted Vocal Repair Chains: Gating, Dynamic EQ, and Spatial Masking**

Extracted vocals suffer from three compounding flaws: inter-phrase drum leakage during breaths and pauses, spiky 6–12 kHz spectral islands ("swish" and musical noise)24, and unnatural hard-cut silence edges caused by cIRMs collapsing low-energy bins to zero8. Serial processing—attenuating background bleed first, taming dynamic high-frequency bursts second, and rebuilding micro-harmonics and room continuity last—prevents downstream saturation or compression from amplifying separation noise.

### **Technique A: Transient-Safe Gating and Downward Expansion**

**Physics and Theory Why:** Hard noise gates (∞:1 ratio) amputate unvoiced consonant transients (/t/, /k/, /p/, /s/, typically 2–10 ms long) and generate audible pumping whenever stray hi-hat hits cross the detector threshold. A downward expander configured with 2–5 ms lookahead and a band-limited internal sidechain attenuates residual accompaniment between phrases smoothly while opening ahead of soft breath intakes and plosive onsets.  
**Exact Step-by-Step Procedure:**

> 1. Insert a linear-phase high-pass filter (HPF) ahead of the expander at 80–110 Hz (18–24 dB/oct) to strip low-end kick ghost bleed so sub-100 Hz thuds cannot trigger false openings.  
> 2. Instantiate a lookahead downward expander (2.0:1–3.5:1 ratio) and engage its internal sidechain bandpass filter (150 Hz–4.0 kHz) so 6–12 kHz hi-hat ticks do not hold the gate open.  
> 3. Loop the quietest verse gap containing audible bleed and raise the threshold until the gain-reduction meter reaches target attenuation between phrases without dipping during quiet vowel decays.  
> 4. Set lookahead to 2.0–5.0 ms, attack to 0.5–2.0 ms, hold to 50–120 ms, and release to 100–240 ms so syllabic consonants remain unclipped.

**Parameter Ranges (Operational Baselines):**

| Expander Control | Target Range | Functional Acoustic Objective |
| :---- | :---- | :---- |
| Pre-Expander HPF | 80–110 Hz (18–24 dB/oct, linear-phase) | Removes low-end kick thud ghost bleed |
| Sidechain Bandpass | 120–180 Hz HPF to 3.5–5.0 kHz LPF | Focuses detector exclusively on vocal fundamental/formant core |
| Threshold & Ratio | \-42 to \-28 dBFS; 2.0:1–4.0:1 ratio | Tracks phrase dynamics without hard-cutting breaths |
| Attenuation Floor (Range) | \-12 to \-22 dB max reduction | Lowers bleed below mix masking threshold without dead silence |
| Time Constants | Lookahead 2.0–5.0 ms; Atk 0.5–2.0 ms; Hold 50–120 ms; Rel 100–240 ms | Preserves 2–10 ms plosives and natural phrase tails |

**Common Failure Modes and Diagnostics:** If initial /t/ or /s/ consonants sound dulled or chopped, lookahead is bypassed or the threshold sits too high; inspect the pre-onset waveform within a 10 ms zoom window and lower the threshold by 3–4 dB or raise lookahead to 4.0 ms. If hi-hat transients briefly open the expander between words ("chattering"), lower the sidechain LPF to 3.0 kHz and lengthen hold to 100 ms.

### **Technique B: Dynamic EQ on 6–12 kHz Metallic Swish and Musical Noise**

**Physics and Theory Why:** Torcoli's perceptual musical-noise model (LKR-PI) monitors spectral kurtosis shifts across three bands—(50, 750\] Hz, (0.75, 6\] kHz, and (6, 16\] kHz—capturing high-frequency artificial tones caused by isolated STFT peaks and spectral holes24. Static EQ notches across 6–12 kHz permanently dull vocal presence, whereas narrow dynamic EQ bands compress only transient metallic bursts that exceed the vocalist's normal sibilance envelope.  
**Exact Step-by-Step Procedure:**

> 1. Inspect the vocal stem on a high-resolution FFT spectrum; if the source audio was lossy (256 kbps AAC/MP3) with a brickwall cutoff near 16 kHz26, insert a static 12 dB/oct low-pass filter (LPF) at 15.8–17.0 kHz to remove synthesized high-frequency grit.  
> 2. Place Dynamic Band 1 at 6.5–8.2 kHz (Q \= 3.0–5.0) to target upper hi-hat sizzle overlapping vocal sibilance.  
> 3. Place Dynamic Band 2 at 9.5–11.8 kHz (Q \= 2.5–4.5) to tame metallic shimmer arising from BS-RoFormer's wide 8–16 kHz subband grouping8.  
> 4. Set both bands to downward dynamic compression (-2.5 to \-6.0 dB max range), fast attack (1.0–4.0 ms), and short release (30–80 ms), adjusting thresholds (-24 to \-14 dBFS band level) so attenuation engages solely on swish transients.  
> 5. Add a Mid/Side dynamic shelf on the Side channel only (\>4.0 kHz, \-2.0 to \-4.0 dB) to suppress wide stereo cymbal bleed and ΔILD shimmer while leaving the center-panned vocal untouched29.

**Parameter Ranges (Operational Baselines):**

| Dynamic EQ Node | Frequency / Q | Dynamics & Gain Range |
| :---- | :---- | :---- |
| Lossy-Source Ceiling LPF | 15.8–17.0 kHz (12 dB/oct static) | Strips hallucinated \>16 kHz sibilance from AAC/MP3 sources26 |
| Dynamic Band 1 (Sizzle) | 6.5–8.2 kHz, Q 3.0–5.0 | \-2.5 to \-6.0 dB range; Atk 1.0–4.0 ms; Rel 30–80 ms |
| Dynamic Band 2 (Shimmer) | 9.5–11.8 kHz, Q 2.5–4.5 | \-2.0 to \-5.0 dB range; Atk 1.0–4.0 ms; Rel 30–80 ms |
| Side-Only High Shelf | \>4.0 kHz (Q 0.7–1.5, Side channel) | \-2.0 to \-4.0 dB dynamic reduction on stereo phase warble |

**Common Failure Modes and Diagnostics:** If vocal sibilance turns lispy, Band 1's threshold is too low or release exceeds 120 ms; raise threshold by 3 dB and tighten Q to 4.5. If stationary metallic "birdies" persist during sustained notes across Torcoli's middle band (0.75–6 kHz)24, locate the ringing frequency on a spectrogram and apply a surgical notch (Q \= 8.0–12.0, \-3 to \-5 dB).

### **Technique C: Subtle Saturation and Tight Room or Plate Reverb Masking**

**Physics and Theory Why:** Source separation strips natural room decay alongside backing instruments, exposing jagged spectral dropouts and dry gate-cut edges24. Gentle even-order harmonic saturation (2nd and 3rd harmonics) fills narrow spectral gaps via psychoacoustic masking, while a short, band-limited plate or room reverb restores smooth tail decay and coherent stereo width without re-smearing high-frequency swish.  
**Exact Step-by-Step Procedure:**

> 1. Insert a triode or tape-emulation saturator post-EQ, dialing 1.0–3.0% Total Harmonic Distortion (THD) focused across 250 Hz–5.0 kHz with output gain level-matched within ±0.2 dB of bypass.  
> 2. Route a post-fader send to a stereo plate or tight studio-room reverb bus (RT60 \= 0.45–0.85 s).  
> 3. Insert a 300–450 Hz HPF (18 dB/oct) and 5.5–7.2 kHz LPF (12 dB/oct) on the reverb return so low-end bleed and 6–12 kHz swish never smear across the stereo image.  
> 4. Set pre-delay to 12–28 ms to keep consonant attacks dry and blend the reverb return at \-18 to \-12 dB below the dry vocal fader.

**Parameter Ranges (Operational Baselines):**

| Masking Processor | Operational Range | Engineering Target |
| :---- | :---- | :---- |
| Harmonic Saturation | \+1.5 to \+4.0 dB drive; 1.0–3.0% THD; 15–30% wet mix | Bridges narrow STFT spectral dropouts psychoacoustically |
| Plate / Room Decay (RT60) | 0.45–0.85 s; Pre-delay 12–28 ms | Masks abrupt cIRM silence edges without washing out tempo |
| Reverb Return Bandpass | 300–450 Hz HPF (18 dB/oct); 5.5–7.2 kHz LPF (12 dB/oct) | Prevents reverb excitation of 6–12 kHz swish or mud |
| Return Level & Width | \-18 to \-12 dB vs. dry stem; 65–90% stereo width | Embeds vocal naturally into new remix instrumentation |

**Common Failure Modes and Diagnostics:** If high-frequency fizz intensifies after saturation, odd-order harmonics are multiplying residual \>6 kHz swish; engage an internal pre-emphasis/de-emphasis filter or add a gentle de-esser (7–10 kHz, \-2 dB) post-saturator. If the vocal loses front-of-mix intimacy, pre-delay is below 10 ms or the 300–450 Hz HPF is bypassed; raise pre-delay to 20–25 ms and verify midrange clarity by toggling the reverb mute.

## **3\. Extracted Instrumental and Sub-Bass Repair Chains**

Remixing over an extracted instrumental or bass stem exposes two persistent low- and mid-band defects: ghostly vocal bleed left behind in the 250 Hz–4.5 kHz pocket by subtraction-based separation8, and phase-corrupted sub-bass fundamentals below 100 Hz caused by coarse STFT bin spacing3. Repairing these stems requires Mid/Side pocket carving on the instrumental followed by complete sub-bass resynthesis locked to the track's BPM grid and Camelot key.

### **Technique A: Mid-Side Vocal-Bleed Suppression in Extracted Instrumentals**

**Physics and Theory Why:** Because lead vocals are typically mixed dead-center (Mid channel), subtraction bleed concentrates in the Mid sum across 250 Hz–4.5 kHz (1–3 kHz presence formants and 250–600 Hz chest fundamentals), whereas guitars, synths, and stereo reverbs populate the Side difference channel (L − R). Attenuating the Mid channel selectively preserves stereo width and tonal body while pushing residual vocal ghosts below the new remix vocal's auditory masking threshold.  
**Exact Step-by-Step Procedure:**

> 1. Split or instantiate an M/S dynamic EQ on the extracted instrumental (or "other" stem) and solo the Mid channel (L \+ R) to expose center-panned vocal bleed.  
> 2. Place two Mid-only dynamic bell bands: Band 1 at 320–550 Hz (Q \= 1.4–2.2) for vocal chest residue, and Band 2 at 1.2–3.4 kHz (Q \= 1.5–2.5) for intelligibility formants.  
> 3. Key both dynamic bands via an external sidechain fed by the repaired remix lead vocal (or the original vocal stem), setting \-2.5 to \-5.5 dB dynamic range, 3–8 ms attack, and 60–140 ms release so carving occurs strictly when the vocal sings.  
> 4. For instrumental bars where the remix removes the vocal completely ("instrumental breaks"), automate a secondary Mid-channel static notch (-2 to \-4 dB at 1.5–3.0 kHz) and layer a subtle stereo chorus or new synth pad across 800 Hz–4.0 kHz to mask remaining ghost tails.

**Parameter Ranges (Operational Baselines):**

| M/S Bleed Control | Target Range | Purpose |
| :---- | :---- | :---- |
| Mid-Channel Band 1 | 320–550 Hz, Q 1.4–2.2, \-2.0 to \-4.0 dB | Clears vocal fundamental ghosting in center image |
| Mid-Channel Band 2 | 1.2–3.4 kHz, Q 1.5–2.5, \-2.5 to \-5.5 dB | Ducks formant intelligibility bleed via vocal sidechain |
| Sidechain Timing | Attack 3–8 ms; Release 60–140 ms | Tracks syllable cadence without audible instrumental pumping |
| Side-Channel Compensation | \+0.5 to \+1.5 dB shelf 1.5–5.0 kHz (Side only) | Offsets perceived brightness loss without raising Mid bleed |

**Common Failure Modes and Diagnostics:** If the instrumental collapses into an empty "donut" stereo image when the vocal enters, dynamic attenuation exceeds \-6 dB or is applied in Stereo rather than Mid-only mode; verify M/S routing and restrict cuts strictly to the Mid channel. If vocal ghosts remain audible during instrumental hooks, confirm whether the bleed is stereo-panned backing vocals (Side channel) by soloing L − R, and apply a narrow Side dynamic cut across 1.8–4.0 kHz.

### **Technique B: Sub-Bass Resynthesis Below 100 Hz**

**Physics and Theory Why:** In 12-tone equal temperament (![][image1]), the sub-bass octave from C1 (32.70 Hz, MIDI 24\) to G2 (98.00 Hz, MIDI 43\) exhibits tight linear spacing: E1 (41.20 Hz, MIDI 28), F1 (43.65 Hz, MIDI 29), F\#1 (46.25 Hz, MIDI 30), and G1 (49.00 Hz, MIDI 31\) differ by only 2.45–2.75 Hz per semitone27. Because a single STFT bin spans 10.77 Hz in htdemucs\_ft or 21.53 Hz in BS-RoFormer3, neural masks blur overlapping kick (45–65 Hz) and bass energy inside the same bin, creating frame-by-frame phase cancellation that destroys sub-harmonic weight. High-passing the separated bass stem around 90–110 Hz preserves its characteristic midrange growl (100 Hz–3.5 kHz) while a phase-locked synthesizer regenerates pure \<100 Hz fundamentals.  
**Exact Step-by-Step Procedure:**

> 1. Determine the track's exact BPM and Camelot key (1A–12B, where A is minor and B is major)30.  
> 2. Insert a 24 dB/oct linear-phase HPF at 90–110 Hz on the separated bass stem and collapse everything below 160 Hz to strict mono (0% stereo width) to eliminate ΔITD stereo phase wander29.  
> 3. Duplicate the separated bass stem to a temporary analysis track, run audio-to-MIDI pitch detection across its 100–350 Hz overtone band (ignoring corrupted \<100 Hz bins), and quantize detected MIDI note-on events to the exact BPM/bar/beat grid (e.g., 1/16th grid \= 125.00 ms at 120 BPM or 117.19 ms at 128 BPM) and active Camelot scale pitches.  
> 4. Load a monophonic sub-bass synthesizer with oscillator phase reset enabled (Phase Reset \= On on every MIDI note-on), generating a pure sine wave blended with 10–25% triangle or soft 2nd-harmonic saturation (65–196 Hz) for small-speaker translation.  
> 5. Insert a matching 24 dB/oct linear-phase LPF at 90–110 Hz on the synthesized sub channel, aligned to the exact crossover frequency of the separated stem's HPF.  
> 6. Sidechain-duck the synthesized sub \<100 Hz bus from the remix kick trigger (0.5–1.5 ms attack, 60–110 ms release, \-4 to \-9 dB reduction) so kick and sub fundamentals never sum into headroom clipping.

**Parameter Ranges (Operational Baselines & MIDI/Key Specs):**

| Sub-Bass Parameter | Target Range / Specification | Engineering Function |
| :---- | :---- | :---- |
| Sub-Bass MIDI Range (\<100 Hz) | MIDI 24 (C1, 32.70 Hz) to MIDI 43 (G2, 98.00 Hz)27 | Covers E1 (41.20 Hz) through G1 (49.00 Hz) fundamentals27 |
| Crossover Frequency & Slope | 85–110 Hz, 24 dB/oct linear-phase HPF/LPF | Separates clean midrange harmonics from smeared \<100 Hz bins |
| Synth Envelope | Attack 3–8 ms; Sustain 100%; Release 25–55 ms | Eliminates click transients while maintaining tight rhythmic stops |
| Sub-to-Kick Balance | Sub RMS \-3.0 to 0.0 dB vs. kick 45–65 Hz body | Maximizes club/streaming headroom without sub-bass overload |
| Camelot Compatibility Moves | Same code (8A→8A), ±1 (7A/9A), relative (8A↔8B), \+2 (8A→10A)30 | Keeps new sub-bass tones aligned to 6–7 of 7 original scale notes32 |

**Common Failure Modes and Diagnostics:** If the combined bass exhibits a 3–6 dB amplitude dip right at the 90–110 Hz crossover, the separated stem and synthesized sub are out of phase; invert polarity (180°) on the sub synth channel and check the 80–120 Hz correlation meter (target ≥ \+0.7). If bass grooves feel 15–25 ms late against the kick, audio-to-MIDI detection inherited window lag from htdemucs\_ft's 23.22 ms hop3; hard-snap MIDI note-ons to the DAW's BPM/bar/beat grid and audition 0 to \-4 ms micro-nudges.

## **4\. Hybrid Drum Reconstruction: Layering Clean Transients on Smeared Stems**

Although htdemucs\_ft (10.08–10.83 dB SDR) and multi-dataset BS-RoFormer (12.91 dB SDR) achieve high statistical drum separation scores6, raw extracted drums routinely lack club-ready impact because spectral masking blurs sub-5 ms attack transients. Layering sample-accurate kick and snare hits directly over the separated drum stem restores peak-to-RMS Crest Factor while retaining the original track's hi-hat groove, ghost notes, and room ambience.

### **Technique: Phase-Aligned Transient Layering on Smeared Drum Stems**

**Physics and Theory Why:** Acoustic and electronic drum strikes concentrate peak energy within the first 2–12 ms of onset. When htdemucs\_ft processes audio across 92.88 ms frames (23.22 ms hop) or BS-RoFormer uses 46.44 ms frames (10.00 ms hop)3, spectral leakage across adjacent time steps rounds off waveform peaks, adds pre-ringing ahead of the transient, and compresses the drum stem's Crest Factor (often down from 10–14 dB to 5–8 dB). Carving away smeared low-end energy (\<125 Hz) from the AI stem and locking clean, phase-aligned kick and snare samples within ≤ 0.2 ms (\~9 samples at 44.1 kHz) restores crisp transient headroom without destroying the original kit's spatial feel above 150 Hz.  
**Exact Step-by-Step Procedure:**

> 1. Tempo-map the separated drum stem to the DAW's exact BPM/bar/beat grid (e.g., 468.75 ms per beat at 128 BPM; 428.57 ms at 140 BPM), confirming kick beats (1 and 3\) and snare beats (2 and 4\) align within ≤ 2 ms of musical grid lines.  
> 2. Inspect peak headroom on htdemucs\_ft stems: because Demucs automatically rescales stems to prevent clipping unless \--clip-mode clamp is passed—which can alter relative stem levels—verify gain staging and trim drum stem peaks to \-6.0 dBFS4.  
> 3. On the separated drum stem, engage either a static 18 dB/oct HPF at 90–125 Hz or a fast sidechain-triggered dynamic cut (45–110 Hz, Q \= 0.8–1.2, \-6 to \-12 dB) keyed by the new kick layer to clear smeared sub-kick energy.  
> 4. Extract a MIDI trigger track from the separated drum stem's kick (MIDI 36 / C1) and snare (MIDI 38 / D1) transients, manually deleting false triggers caused by bass bleed or tom fills.  
> 5. Select a tight mono kick sample (45–65 Hz body, 2.5–4.5 kHz beater click) and a crisp snare sample (180–240 Hz shell body, 5.0–8.5 kHz wire snap); zoom into the waveform at sample level (44.1 kHz, 0.0227 ms per sample) and align the sample's first positive half-cycle peak with the separated stem's underlying hit within ≤ 0.2 ms (≤ 9 samples).  
> 6. Sum the separated drum stem and layered samples into a unified Drum Bus with slow-attack glue compression (10–30 ms attack, 50–100 ms release, 2:1–3:1 ratio, 1.5–3.0 dB gain reduction) followed by subtle soft clipping (0.5–1.5 dB peak shave) to stabilize peak-to-RMS dynamics.

**Parameter Ranges (Operational Baselines):**

| Drum Layering Control | Target Range | Engineering Objective |
| :---- | :---- | :---- |
| Sample-to-Stem Alignment | ≤ 0.2 ms (≤ 9 samples at 44.1 kHz) | Prevents comb-filter notches across 120–600 Hz |
| Separated Drum HPF / Duck | 90–125 Hz HPF or \-6 to \-12 dB duck (0.5 ms atk / 70 ms rel) | Clears smeared sub-kick mud and phase flams |
| Kick Layer EQ Targets | Body 45–65 Hz; Click 2.5–4.5 kHz; Cut 220–350 Hz (-2 to \-4 dB) | Balances sub weight against midrange boxiness |
| Snare Layer EQ Targets | Body 180–240 Hz; Snap 5.0–8.5 kHz; Blend \-4.0 to \+1.0 dB vs. stem | Restores sharp onset crack without erasing kit feel |
| Drum Bus Dynamics | Atk 10–30 ms; Rel 50–100 ms; Ratio 2:1–3:1; GR 1.5–3.0 dB | Glues dry samples into separated room ambience |
| Target Drum Bus Crest Factor | 10–14 dB pre-mastering (8–11 dB post-clipper) | Preserves transient punch under mastering limiting |

**Common Failure Modes and Diagnostics:** If layered snare hits sound thin, hollow, or phasey across 150–400 Hz, the sample onset lags or leads the separated snare waveform by 0.5–3.0 ms; nudge the sample delay in 0.1 ms increments while checking a correlation meter until low-mid body peaks (≥ \+0.5). If audible double-hit flamming (\>3.0 ms offset) appears on swung grooves, avoid hard-quantizing the MIDI triggers to straight 1/16th grid lines and instead align triggers to each original drum transient. If drum stem loudness fluctuates wildly across sections, Demucs auto-rescaling attenuated a clipping spike; re-extract with \-6 dB input attenuation or \--clip-mode clamp4.

## **5\. Stem Triage, Rejection Thresholds, and Hybrid Remix Integration**

Knowing when a separated stem is beyond repair saves mixing hours and prevents unfixable artifacts from undermining a commercial remix. Academic separation evaluation pairs BSS Eval (SDR, SIR, and SAR)34 with the Perceptual Evaluation methods for Audio Source Separation (PEASS) toolkit—developed by Emiya, Vincent, Harlander, and Hohmann (IEEE TASLP, 2011)—which uses gammatone filterbanks to generate OPS, TPS, IPS, and APS scores that correlate more closely with human perception of interference and artifacts35. Complementing PEASS, Torcoli's LKR-PI measures musical noise via spectral kurtosis shifts24, and Namballa's ΔITD and ΔILD metrics quantify stereo/binaural spatial collapse29.

### **Stem Triage and Rejection Decision Matrix**

Without isolated ground-truth multitracks in a remix session, engineers cannot compute exact SDR or PEASS APS scores directly and must rely on observable in-DAW telemetry mapped to published model behavior. An industry blog comparison notes as a practical rule of thumb that below 6.0 dB SDR leakage becomes clearly audible, whereas above 9.0 dB SDR artifacts remain subtle38. Known architectural failure modes provide clear rejection triggers: Meta explicitly warns that its experimental six-source htdemucs\_6s piano stem suffers severe bleeding and artifacts4, and htdemucs\_ft drops to 6.30–6.40 dB SDR on the "other" stem6.

| Diagnostic Criterion | Pass (Minimal Repair) | Conditional Repair | Reject / Pivot Strategy |
| :---- | :---- | :---- | :---- |
| Interference / Bleed Level | Silent verse gaps \<-45 dBFS (subtle artifact regime ≥ 9 dB SDR equiv.)38 | Audible bleed (\~6–9 dB SDR equiv.) controllable via gating \+ M/S dynamic EQ38 | Severe bleed (\<6 dB SDR equiv.), e.g., htdemucs\_6s piano bleed or dense vocal/synth overlap4 |
| Source Audio Bandwidth | Full 20 Hz–22.05 kHz lossless WAV/FLAC (44.1 kHz)13 | 16–18 kHz roll-off; repairable via 16 kHz LPF \+ subtle saturation | Lossy \<16 kHz brickwall cutoff (e.g., 256 kbps AAC/MP3) causing synthetic "s" noise26 |
| Musical Noise (6–16 kHz) | Sporadic peaks controlled within \-2 to \-4 dB dynamic EQ | Persistent hi-hat swish tamed via \-4 to \-6 dB dynamic EQ \+ plate masking | Broadband musical noise across 0.75–16 kHz collapsing vocal timbre under \-6 dB cuts24 |
| Stereo Phase & ΔITD / ΔILD | Center vocal/bass correlation ≥ \+0.7; negligible ΔITD wander29 | 0–3 dB ΔILD drift; repairable via \<160 Hz mono sum \+ M/S Side shelf29 | Severe ΔITD comb filtering (\< \+0.2 correlation) collapsing to hollow mono |
| Drum Transient Integrity | Crisp \<5 ms onsets; Crest Factor ≥ 10 dB | Smeared \<125 Hz low end; repairable via sample-aligned layering | Smashed transients (Crest Factor \< 5 dB) combined with heavy vocal bleed in hats |

### **Ensembling and Fallback Protocols**

When a stem fails triage on one separator, cross-model swapping or full replacement resolves the bottleneck cleanly:

> 1. **Architecture-Matched Stem Selection:** On MUSDB18-HQ without external training data, BS-RoFormer achieves 10.66 dB on vocals and 7.73 dB on "other" versus 9.20 dB vocals and 6.30 dB "other" for htdemucs\_ft, while htdemucs\_ft scores higher on drums (10.08 dB vs. 9.49 dB)6; when large multi-dataset BS-RoFormer weights (L=12, OA \+500 songs) are available, BS-RoFormer reaches 12.72 dB vocals, 13.32 dB bass, 12.91 dB drums, and 9.01 dB "other"8. Never rely on htdemucs\_6s for clean piano extraction—run a dedicated two-stem vocal/instrumental split (--two-stems=vocals or BS-RoFormer vocal/instrumental)9 or transcribe and replay the keyboard part in MIDI.  
> 2. **Lossy-Source Rejection Rule:** If an FFT analyzer confirms a 16.0 kHz bandwidth ceiling matching 256 kbps AAC or similar lossy compression26, reject the stem for exposed acapella mixes and source an uncompressed 44.1 kHz WAV master before re-running separation.  
> 3. **Full Hybrid Remix Pivot:** Whenever an "other" or instrumental stem fails triage due to intractable 250 Hz–4.5 kHz vocal bleed or ΔITD comb filtering, discard the "other" stem completely: keep only the repaired vocal (masked by tight plate reverb and fresh harmonic layers), resynthesize \<100 Hz sub-bass from MIDI, and rebuild drums using phase-aligned kick/snare layers.

### **Hybrid Remix Integration and Mastering Targets**

Assembling repaired stems into a cohesive hybrid remix requires strict harmonic and dynamic discipline. Restrict pitch transposition on extracted vocals or melodic stems to ±1 to ±2 semitones (±100–200 cents) to avoid exposing stretched phase artifacts, and compose newly synthesized sub-bass and chord layers strictly within compatible Camelot wheel positions: the exact same code (e.g., 8A A minor), ±1 step (7A D minor or 9A E minor, sharing 6 of 7 notes), relative major/minor (8B C major, sharing all 7 notes), or a \+2 energy lift (10A B minor)30. Building on the mastering dynamics and spectral-sculpting foundations outlined by Bob Katz (*Mastering Audio*) and Roey Izhaki (*Mixing Audio*)40, operational studio delivery targets place integrated loudness at \-14.0 LUFS for streaming distribution (or \-9.0 to \-7.5 LUFS for club-ready electronic remixes), enforce a true-peak ceiling of \-1.0 dBTP (-1.5 dBTP prior to lossy encoding), and maintain a final master Crest Factor of 7.5–10.5 dB (8.5–12.0 dB for acoustic hybrids) so repaired transients preserve impact without pushing masked separation noise back to the surface.

#### **Works cited**

> 1. Music Source Separation with Band-Split RoPE Transformer, [https\://www\.researchgate.net/publication/373715027\_Music\_Source\_Separation\_with\_Band-Split\_RoPE\_Transformer](https://www.researchgate.net/publication/373715027_Music_Source_Separation_with_Band-Split_RoPE_Transformer)  
> 2. arXiv:2211.08553v1 \[eess.AS\] 15 Nov 2022, [https\://arxiv.org/pdf/2211.08553](https://arxiv.org/pdf/2211.08553)  
> 3. demucs/demucs/htdemucs.py at main · facebookresearch/demucs, [https\://github.com/facebookresearch/demucs/blob/main/demucs/htdemucs.py](https://github.com/facebookresearch/demucs/blob/main/demucs/htdemucs.py)  
> 4. demucs \- PyPI, [https\://pypi.org/project/demucs/](https://pypi.org/project/demucs/)  
> 5. Music Source Separation with Band-Split RoPE Transformer \- arXiv, [https\://arxiv.org/html/2309.02612v2](https://arxiv.org/html/2309.02612v2)  
> 6. Rap A Capella Guided Music Generation Using Deep Learning, [https\://epub.jku.at/obvulihs/content/titleinfo/12993702/full.pdf](https://epub.jku.at/obvulihs/content/titleinfo/12993702/full.pdf)  
> 7. Demucs vs Spleeter: 9.0 dB to 5.9, and the Model to Pick \| Veena, [https\://www\.veena.studio/blog/music-source-separation-models](https://www.veena.studio/blog/music-source-separation-models)  
> 8. Music Source Separation with Band-Split RoPE Transformer (MSS, [https\://www\.studocu.vn/vn/document/truong-dai-hoc-can-tho/nien-luan-co-so/2023-230902612-v2-music-source-separation-with-band-split-rope-transformer/173445319](https://www.studocu.vn/vn/document/truong-dai-hoc-can-tho/nien-luan-co-so/2023-230902612-v2-music-source-separation-with-band-split-rope-transformer/173445319)  
> 9. clementoeee/bs-roformer-ep317-onnx \- Hugging Face, [https\://huggingface.co/clementoeee/bs-roformer-ep317-onnx](https://huggingface.co/clementoeee/bs-roformer-ep317-onnx)  
> 10. mvsep\_mega\_model\_bs\_roform, [https\://huggingface.co/oulianov/mvsep\_mega\_53/blob/main/mvsep\_mega\_model\_bs\_roformer\_53\_stems.yaml](https://huggingface.co/oulianov/mvsep_mega_53/blob/main/mvsep_mega_model_bs_roformer_53_stems.yaml)  
> 11. mlx-community/mel-roformer-zfturbo-vocals-v1-mlx \- Hugging Face, [https\://huggingface.co/mlx-community/mel-roformer-zfturbo-vocals-v1-mlx](https://huggingface.co/mlx-community/mel-roformer-zfturbo-vocals-v1-mlx)  
> 12. StemSplitio/htdemucs-onnx \- Hugging Face, [https\://huggingface.co/StemSplitio/htdemucs-onnx](https://huggingface.co/StemSplitio/htdemucs-onnx)  
> 13. Demucs v4 Complete Guide: Running Meta's Source-Separation, [https\://tomodahinata.com/en/blog/demucs-v4-music-source-separation-production-guide](https://tomodahinata.com/en/blog/demucs-v4-music-source-separation-production-guide)  
> 14. PLAN.md \- CWBudde/algo-dsp \- GitHub, [https\://github.com/cwbudde/algo-dsp/blob/main/PLAN.md](https://github.com/cwbudde/algo-dsp/blob/main/PLAN.md)  
> 15. AUDIO.md \- itziklerner-pag/stem-splitter-live \- GitHub, [https\://github.com/itziklerner-pag/stem-splitter-live/blob/main/docs/AUDIO.md](https://github.com/itziklerner-pag/stem-splitter-live/blob/main/docs/AUDIO.md)  
> 16. 04573f0d.safetensors · MisterCD/HTDemucs-ft at main \- Hugging Face, [https\://huggingface.co/MisterCD/HTDemucs-ft/blob/main/04573f0d.safetensors](https://huggingface.co/MisterCD/HTDemucs-ft/blob/main/04573f0d.safetensors)  
> 17. arXiv:2309.02612v2 \[cs.SD\] 10 Sep 2023, [https\://arxiv.org/pdf/2309.02612](https://arxiv.org/pdf/2309.02612)  
> 18. VocalRep: Structure-Aware Vocal ... \- Semantic Scholar, [https\://pdfs.semanticscholar.org/7a7d/54a90db8abbf4cb01ca0597bb15fd6abcd91.pdf](https://pdfs.semanticscholar.org/7a7d/54a90db8abbf4cb01ca0597bb15fd6abcd91.pdf)  
> 19. BS-RoFormer \- Learn AI \- Miraheze, [https\://ai.miraheze.org/wiki/BS-RoFormer](https://ai.miraheze.org/wiki/BS-RoFormer)  
> 20. Investigating the Performance and Energy Costs of Replicating, [https\://inria.hal.science/hal-05838303/file/main.pdf](https://inria.hal.science/hal-05838303/file/main.pdf)  
> 21. Musical Sound Separation Based on Binary Time-Frequency Masking, [https\://artefacts-discovery.researcher.life/full\_text\_files/DA-2/e7/e7f776b5f81e3c97a761cf584f62fbcf/full\_text/VER392vJ3tOvqI863TcgYFwrI1HcPHW7bnazhQbWlUE%3D.pdf](https://artefacts-discovery.researcher.life/full_text_files/DA-2/e7/e7f776b5f81e3c97a761cf584f62fbcf/full_text/VER392vJ3tOvqI863TcgYFwrI1HcPHW7bnazhQbWlUE%3D.pdf)  
> 22. Assessment of musical noise using localization of isolated peaks in, [https\://hal.science/hal-01472614/file/Assessment\_of\_musical\_noise\_using\_localization\_of\_isolated\_peaks.pdf](https://hal.science/hal-01472614/file/Assessment_of_musical_noise_using_localization_of_isolated_peaks.pdf)  
> 23. ASSESSMENT OF MUSICAL NOISE USING LOCALIZATION OF, [https\://personalpages.surrey.ac.uk/w.wang/papers/HamonERWP\_ICASSP\_2017.pdf](https://personalpages.surrey.ac.uk/w.wang/papers/HamonERWP_ICASSP_2017.pdf)  
> 24. arXiv:2105.13079v1 \[eess.AS\] 27 May 2021, [https\://arxiv.org/pdf/2105.13079](https://arxiv.org/pdf/2105.13079)  
> 25. Objective Measures of Perceptual Audio Quality Reviewed \- arXiv, [https\://arxiv.org/pdf/2110.11438](https://arxiv.org/pdf/2110.11438)  
> 26. Isolate Vocals From a Song: What a Clean Acapella Needs \- Mubert, [https\://mubert.com/blog/isolate-vocals-from-song-clean-acapella](https://mubert.com/blog/isolate-vocals-from-song-clean-acapella)  
> 27. MIDI Note to Frequency Chart \| NoirSonance, [https\://noirsonance.com/midi-note-to-frequency-chart/](https://noirsonance.com/midi-note-to-frequency-chart/)  
> 28. DO MUSIC SOURCE SEPARATION MODELS PRESERVE SPATIAL, [https\://zenodo.org/record/17706557/files/000078.pdf](https://zenodo.org/record/17706557/files/000078.pdf)  
> 29. Do Music Source Separation Models Preserve Spatial Information in, [https\://arxiv.org/html/2507.00155v1](https://arxiv.org/html/2507.00155v1)  
> 30. Camelot Wheel Chart: All 24 Keys for DJs \| DJ.Studio, [https\://dj.studio/blog/camelot-wheel](https://dj.studio/blog/camelot-wheel)  
> 31. Camelot Wheel \| Harmonic Mixing Chart for DJs \- Neume, [https\://neume.io/camelot-wheel](https://neume.io/camelot-wheel)  
> 32. Camelot Wheel: Key Chart for Harmonic Mixing \| Zynthion, [https\://www\.zynthion.com/guides/camelot-wheel](https://www.zynthion.com/guides/camelot-wheel)  
> 33. Camelot wheel: harmonic mixing and key codes explained, [https\://vitricaudio.com/guides/camelot-wheel](https://vitricaudio.com/guides/camelot-wheel)  
> 34. How Far Can a U-Net Go? An Empirical Analysis of Music Source, [https\://www\.mdpi.com/2076-3417/16/5/2195/pdf](https://www.mdpi.com/2076-3417/16/5/2195/pdf)  
> 35. CVSSP/peass-software: Fork from http\://bass-db.gforge ... \- GitHub, [https\://github.com/CVSSP/peass-software](https://github.com/CVSSP/peass-software)  
> 36. BSS eval or peass? Predicting the perception of singing-voice, [https\://openresearch.surrey.ac.uk/view/pdfCoverPage?instCode=44SUR\_INST\&filePid=13140647440002346\&download=true](https://openresearch.surrey.ac.uk/view/pdfCoverPage?instCode=44SUR_INST&filePid=13140647440002346&download=true)  
> 37. Do Music Source Separation Models Preserve Spatial Information in, [https\://arxiv.org/pdf/2507.00155](https://arxiv.org/pdf/2507.00155)  
> 38. Best Free Stem Separator: Demucs vs LALAL vs Moises, [https\://freeaimusictools.com/blog/stem-separator-comparison/](https://freeaimusictools.com/blog/stem-separator-comparison/)  
> 39. Demucs Stem Separation in 2026: Models, Flags, Real Costs, [https\://aireiter.com/blog/demucs-stem-separation-models-flags-cost](https://aireiter.com/blog/demucs-stem-separation-models-flags-cost)  
> 40. THE DEFINITIVE MUSIC PRODUCTION HANDBOOK \- Cycles Audio, [https\://cyclesaudio.com/wp-content/uploads/2026/09/Cycles\_Audio\_Music\_Production\_Handbook.html](https://cyclesaudio.com/wp-content/uploads/2026/09/Cycles_Audio_Music_Production_Handbook.html)

[image1]: <data:image/png;base64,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>