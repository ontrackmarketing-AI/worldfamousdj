# KB-01 — Waveforms, Harmonics, Overtones, Timbre & Digital Audio Fundamentals

## Periodic Waveforms, Harmonic Series, and Stochastic Noise

A **periodic signal** satisfies \(x(t+T)=x(t)\), with fundamental period \(T\) and fundamental frequency \(f_0=1/T\). Under the usual Fourier-series conditions, a periodic waveform can be represented as a sum of sinusoids at integer multiples \(n f_0\). Those integer multiples are **harmonics**; a **partial** is any sinusoidal component, harmonic or inharmonic; an **overtone** is any partial above the fundamental, so the first overtone is normally the second harmonic, not the first. Engineering Fourier-series references give the canonical spectra below. 

| Ideal source | Frequencies present | Relative amplitude \(A_n\) | Spectral slope |
|---|---:|---:|---:|
| Sine | \(f_0\) only | \(A_1=1\), others 0 | none |
| Sawtooth | \(n f_0,\;n=1,2,3...\) | \(\propto 1/n\) | −6.02 dB/oct amplitude |
| 50% square | odd \(n=1,3,5...\) | \(\propto 1/n\) | −6.02 dB/oct amplitude |
| Triangle | odd \(n=1,3,5...\) | \(\propto 1/n^2\), alternating phase/sign | −12.04 dB/oct amplitude |
| Rectangular pulse, duty \(D\) | generally all harmonics | \(\propto \sin(\pi nD)/n\) | envelope ≈ \(1/n\), with duty-dependent nulls |
| White noise | continuous stochastic spectrum | constant PSD | 0 dB/oct PSD |
| Pink noise | continuous stochastic spectrum | PSD \(\propto 1/f\) | −3.01 dB/oct PSD |
| Brown/Brownian noise | continuous stochastic spectrum | PSD \(\propto 1/f^2\) | −6.02 dB/oct PSD |

For a bipolar unit square wave, one common normalization is
\[
x(t)=\frac{4}{\pi}\left[\sin\omega_0t+\frac{1}{3}\sin3\omega_0t+\frac{1}{5}\sin5\omega_0t+\cdots\right].
\]
For an ideal triangle,
\[
x(t)=\frac{8}{\pi^2}\left[\sin\omega_0t-\frac{1}{3^2}\sin3\omega_0t+\frac{1}{5^2}\sin5\omega_0t-\cdots\right],
\]
and a sawtooth contains every integer harmonic with magnitude proportional to \(1/n\), with phase/sign determined by the chosen time origin and rising/falling convention. Thus “saw = all harmonics,” “square = odd harmonics,” and “triangle = odd harmonics with much faster attenuation” are mathematical properties of the idealized waveforms, not vague timbral descriptions. 

For a 110 Hz fundamental—A2 in the common scientific-pitch convention, corresponding to MIDI note 45 when A4/MIDI 69 is 440 Hz—the saw contains 110, 220, 330, 440, 550 Hz…; the 50% square contains 110, 330, 550, 770 Hz…; and the triangle has those same odd frequencies but the third harmonic is \(1/9\), or −19.08 dB relative to the fundamental, rather than \(1/3\), or −9.54 dB. MIDI.org identifies MIDI 69 with 440 Hz; octave naming conventions can differ while MIDI note numbers do not. 

A non-50%-duty pulse is not simply “another square wave.” If duty cycle is \(D\), its harmonic envelope contains the factor \(\sin(\pi nD)/n\). At \(D=0.5\), every even harmonic lands on a zero because \(\sin(n\pi/2)=0\) for even \(n\); reducing duty cycle restores even harmonics and moves the spectral null pattern. This is why PWM changes timbre even if \(f_0\) is unchanged. The \(1/n\) envelope corresponds to a discontinuity in amplitude; smoother time-domain waveforms decay faster in the frequency domain, explaining the triangle’s \(1/n^2\) series. 

Noise requires different language. **White, pink, and brown noise are stochastic processes, not periodic waveforms with harmonic series.** White noise has constant power spectral density \(S_x(f)\); pink has \(S_x(f)\propto1/f\), so each octave contains approximately equal power; brown noise has \(S_x(f)\propto1/f^2\). Because PSD is a power quantity, pink’s \(1/f\) law is −3.01 dB/octave, while its corresponding amplitude-transfer magnitude is proportional to \(1/\sqrt f\). Brown’s PSD falls −6.02 dB/octave while its amplitude-transfer magnitude scales approximately \(1/f\). Ideal white or \(1/f^\alpha\) spectra extending from 0 Hz to infinity are mathematical abstractions; practical generators are band-limited by sampling rate and filtering. 

**Physics/Theory Why.** Fourier decomposition lets a producer predict spectral occupancy directly from waveform geometry. A 100 Hz saw has its 100th harmonic at 10 kHz; a 2 kHz saw reaches the 11th harmonic at 22 kHz, already beyond the Nyquist limit of 44.1 kHz audio. That matters immediately for oscillator antialiasing and nonlinear processing. 

**Exact procedure.** Set an oscillator to a known fundamental, e.g. A2 = 110 Hz. Use a spectrum analyzer with FFT size ≥65,536 samples at 48 kHz if fine line separation is required; a 65,536-point FFT gives roughly 0.732 Hz/bin. Compare harmonic magnitudes against \(20\log_{10}(1/n)\) for saw/square or \(20\log_{10}(1/n^2)\) for triangle. For noise, average multiple FFT frames or use a Welch PSD estimator; a single periodogram has high variance and can mislead. 

**Parameter ranges.** For synthesis testing, fundamentals of 55–2,000 Hz expose increasingly severe high-frequency truncation; 44.1, 48, and 96 kHz sessions provide Nyquist limits of 22.05, 24, and 48 kHz respectively. Use analyzer averaging of at least several seconds for noise; distinguish amplitude spectra in dBFS from PSD in dB/Hz. 

**Failure modes and diagnosis.** Unexpected even harmonics in a nominal square indicate asymmetry, DC offset, unequal positive/negative clipping, or duty cycle ≠50%. A saw whose harmonics stop abruptly well below Nyquist may be intentionally band-limited. Spectral components that move *downward* or non-monotonically as oscillator pitch rises are a classic aliasing clue rather than legitimate harmonics. A “pink noise” analyzer trace should trend about −3 dB/oct in PSD; −6 dB/oct indicates brown-like PSD, while a flat PSD indicates white noise. 

## Timbre as Spectral, Temporal, and Inharmonic Structure

Timbre cannot be reduced to “which harmonics exist.” Psychoacoustic research consistently identifies **spectral envelope**, **attack behavior**, spectral fine structure, and time-varying spectral characteristics as important determinants of timbre. Controlled studies in which pitch, loudness, and duration are equated show that attack time, spectral centroid, and spectrum fine structure materially influence dissimilarity judgments, while reviews identify spectral and temporal cues as core contributors to timbral identity. 

A harmonic source has partial frequencies \(f_n=nf_0\). A source becomes **inharmonic** when important partials depart from integer multiples: \(f_n\neq nf_0\). Bells, bars, metallic percussion, stiff strings, and many physically modeled resonators therefore cannot be reproduced faithfully by merely weighting a perfect harmonic series. Inharmonicity changes beating, roughness, pitch salience, and perceived material identity; experimental timbre work shows listeners can rank stimuli over controlled inharmonicity ranges, and that spectral-envelope context affects those judgments. 

The **spectral centroid**
\[
f_c=\frac{\sum_k f_k A_k}{\sum_k A_k}
\]
is an amplitude-weighted “center of gravity” of a spectrum under one common formulation. Raising high-frequency partial amplitudes raises \(f_c\), which generally correlates with perceived brightness. Spectral centroid is not identical to a shelving-EQ gain: two sounds can share the same centroid while having completely different formants, spectral notches, odd/even balance, or time evolution. Psychoacoustic studies nevertheless repeatedly find centroid to be a major correlate of timbre-space dimensions. 

The first 5–100 ms can disproportionately influence identification because an **attack transient** simultaneously changes amplitude and spectrum. A plucked or struck excitation can inject broadband energy that disappears during sustain; bowed or blown excitation can rise more gradually. Published timbre research treats log-attack time, temporal centroid, spectral flux, and inharmonicity as separable descriptors and finds attack-envelope shape perceptually relevant. One study’s synthetic timbre test varied attack from 5 to 291 ms, illustrating the scale over which envelope changes can be perceptually meaningful; this is an experimental range, not a universal synthesis prescription. 

For rhythmic context, envelope times can be converted to musical grid durations. The exact beat duration is \(60{,}000/\mathrm{BPM}\) ms. At 120 BPM, one quarter note is 500 ms, an eighth is 250 ms, a sixteenth is 125 ms, and a thirty-second is 62.5 ms. Thus a 5 ms attack is only 4% of a sixteenth note at 120 BPM, whereas a 100 ms attack occupies 80% of it. This is useful for assessing whether an envelope reaches full level before the next rhythmic event. These are mathematical grid examples rather than standards. Camelot key codes are intentionally absent here: harmonic-mixing key labels do not alter waveform spectra or timbre physics.

The **amplitude envelope** is often described using attack, decay, sustain, and release, but the acoustic result depends on the time constants and curve shapes, not merely ADSR labels. A 2 ms exponential attack, 40 ms decay, −9 dB sustain, and 80 ms release produces very different transient energy and crest factor from a 50 ms attack, 300 ms decay, −3 dB sustain, and 1 s release. Linear and exponential envelope trajectories are also not perceptually interchangeable; controlled work found envelope shape affected ordering of attack and decay times. 

**Physics/Theory Why.** The auditory system receives a spectrotemporal pattern, not a static FFT. Instrument identity therefore depends on which partials occur, how far they depart from harmonicity, their relative amplitudes, and how all of those quantities evolve across attack, sustain, and decay. Research on orchestral timbre finds both fast attack-related temporal modulation and slower spectral evolution relevant to perceptual dimensions. 

**Exact procedure.** For an AI-generated or synthesized note, first isolate a single note with a known \(f_0\), such as MIDI 69/A4 = 440 Hz. Analyze three windows separately: transient, early sustain, and late sustain. At 48 kHz, practical starting windows are 0–20 ms, 20–200 ms, and 200–800 ms, adjusted to the source. Record fundamental level, harmonic ratios H2–H10, spectral centroid, attack time, decay time, and any partial deviation \(1200\log_2(f_n/nf_0)\) in cents. Then resynthesize the sustain without its original transient and compare identification; large perceptual change indicates transient dependence. The 0–20/20–200/200–800 ms windows are diagnostic defaults, not psychoacoustic standards. 

**Parameter ranges.** Percussive synthesis commonly needs transient measurements below 10–30 ms; slower pads may need attacks of 100 ms to several seconds. Instead of labeling a source “bright,” report, for example, “spectral centroid increased from 1.8 to 3.1 kHz” or “H5 rose 8 dB.” Instead of “metallic,” report measured inharmonic partial offsets or beating frequencies.

**Failure modes and diagnosis.** If two synth patches match static spectra but still sound different, inspect attack and spectral evolution. If a source sounds “hollow,” verify odd/even harmonic balance rather than assuming a resonant EQ problem. If the sustain matches but the instrument identity does not, compare the first 10–100 ms. If an allegedly harmonic model produces sidebands not at \(nf_0\), distinguish intentional inharmonicity/modulation from aliasing by changing sample rate: physical partial ratios should remain tied to the source; aliases generally relocate when \(f_s\) changes. 

## Sampling, Nyquist Limits, Aliasing, and Oversampling

For a continuous-time signal band-limited below \(B\) Hz, ideal reconstruction from uniform samples is possible when the sample rate exceeds twice the highest signal frequency. Equivalently, a discrete system sampled at \(f_s\) has a **Nyquist limit** of \(f_s/2\). Julius O. Smith’s sampling-theory treatment expresses sampling as periodic spectral replication at multiples of \(f_s\); overlap between replicas causes irreversible aliasing in the sampled representation. 

| Sample rate | Nyquist frequency | Typical standardized/use context |
|---:|---:|---|
| 44.1 kHz | 22.05 kHz | CD audio |
| 48 kHz | 24.00 kHz | broadcast/video/studio interchange |
| 88.2 kHz | 44.10 kHz | high-rate music workflows |
| 96 kHz | 48.00 kHz | high-resolution audio / wider DSP guard band |
| 192 kHz | 96.00 kHz | specialized capture/processing |

The Library of Congress describes 44.1 kHz/16-bit as CD audio, notes 48 kHz as a recommended professional audio origination/interchange rate, and identifies 96 kHz as a higher-resolution option; ITU-R BS.646 specifies 48 kHz nominal sampling for broadcasting-studio sound signals. 

The theorem does **not** say that a 44.1 kHz converter can perfectly record an arbitrary signal containing energy all the way to exactly 22.05 kHz. Real systems require anti-alias and reconstruction filters with finite transition bands, so practical converter design reserves guard band. Nor does 96 kHz automatically make audible-band playback “twice as accurate”; its most concrete DSP advantage is a higher Nyquist boundary and therefore more spectral room for nonlinear processing and filter transitions. 

Aliasing follows a folding relation. For a real sinusoidal component above Nyquist, a simple first-fold case is \(f_{\text{alias}}=|f_s-f|\). At 44.1 kHz, a generated 30 kHz component appears at 14.1 kHz; a 40 kHz component appears at 4.1 kHz. More generally, frequencies are mapped modulo \(f_s\) into the baseband. Unlike legitimate harmonics, aliases are typically non-harmonically related to the source, producing moving “whistles,” roughness, or high-frequency haze as pitch changes. 

This is especially important in **nonlinear** DSP. Saturation, clipping, waveshaping, nonlinear filters, and some dynamics algorithms create new harmonics and intermodulation products beyond the input bandwidth. A hard-clipped sine has theoretically unbounded odd harmonic content. When those products exceed Nyquist they fold into the audible range. AES and DAFx research identifies nonlinear bandwidth expansion as the core aliasing mechanism and oversampling as a standard mitigation. 

**Physics/Theory Why.** An \(L\times\) oversampled nonlinear block raises the internal sample rate from \(f_s\) to \(Lf_s\), moving the internal Nyquist boundary from \(f_s/2\) to \(Lf_s/2\). The processor interpolates upward, runs the nonlinearity, low-pass filters the result, then decimates. Oversampling does not abolish the nonlinearity’s infinite harmonic series, but it provides more bandwidth in which generated products can be filtered before returning to the base sample rate. 

**Exact procedure.** Use a sine sweep or stepped tones at approximately 100 Hz, 1 kHz, 5 kHz, and 10 kHz. Drive the nonlinear processor until harmonic distortion is obvious. Record spectra at 1× and then 2×, 4×, and 8× oversampling. Legitimate harmonic peaks stay at \(nf_0\) until exceeding the final audible band; alias peaks move or disappear as internal Nyquist changes. For a severe hard-clipper test, AES research evaluated 8× oversampling at 44.1 kHz and found filter design itself materially affected residual aliasing. 

**Parameter ranges.** For gentle saturation on low-frequency material, 2× may be adequate; 4×–8× is a common engineering range for aggressive audio nonlinearities, while still higher factors trade CPU and latency for additional guard band. This is context-dependent, not an AES-mandated rule. Anti-imaging/anti-alias filtering must accompany resampling; merely inserting zero samples or dropping samples does not constitute transparent oversampling. Research examples use at least 40 dB stop-band attenuation and evaluate passband ripple within ±1 dB, though production-quality implementations may demand substantially tighter specifications. 

**Failure modes and diagnosis.** “Harshness” alone does not prove aliasing. Diagnose with a spectrogram while sweeping pitch: aliases often reverse direction or move non-harmonically. Compare 44.1/48 kHz with 96 kHz or enable oversampling; a large reduction in non-harmonic high-frequency components implicates aliasing. If 8× mode sounds darker, inspect the oversampling filters for passband droop rather than assuming “less aliasing equals darker sound.” If CPU rises but the spectrum does not improve, the plugin may oversample only part of the signal path or may use insufficient anti-alias filtering. 

## Bit Depth, Quantization, Floating Point, and Dither

Sampling discretizes **time**; quantization discretizes **amplitude**. An ideal \(N\)-bit linear PCM system has \(2^N\) quantization codes. For a uniform quantizer with step \(\Delta\), quantization error lies approximately within \(\pm\Delta/2\); under the standard sufficiently busy-signal model its variance is \(\Delta^2/12\). The familiar ideal full-scale sine signal-to-quantization-noise approximation is about \(6.02N+1.76\) dB, yielding approximately 98.1 dB for 16-bit and 146.2 dB for 24-bit. Real converters do not normally achieve the full theoretical 24-bit analog dynamic range because analog self-noise, reference noise, clocking, and front-end limitations intervene. 

| Format | Quantization levels / precision | Idealized PCM/SQNR implication | Primary use |
|---|---:|---:|---|
| 16-bit integer | 65,536 | ≈98.1 dB full-scale sine SQNR | distribution/CD |
| 24-bit integer | 16,777,216 | ≈146.2 dB | recording/interchange |
| 32-bit IEEE float | 24-bit significand precision including hidden bit | ≈24-bit local precision, enormous exponent range | processing / float recording |

A crucial distinction is that **32-bit float does not provide 32 bits of fixed-point precision**. IEEE-754 single precision uses a sign, exponent, and approximately 24 bits of significand precision; however, the exponent allows values far above nominal ±1.0. Android’s technical documentation quotes roughly 126 dB of headroom in its float audio convention and around 900 dB representable dynamic span for its stated nominal comparison; Sound Devices describes 32-bit float WAV’s theoretical numerical range as vastly beyond acoustic requirements. The exact quoted “headroom” therefore depends on the audio normalization convention and whether subnormal values are counted. 

The practical point is simpler: a floating-point DAW bus may temporarily represent sample values above 0 dBFS without irreversible arithmetic clipping. But the **D/A converter and fixed-point delivery format still have a maximum representable physical/digital level**. A +12 dBFS floating internal signal must be attenuated by at least 12 dB before conversion to a conventional fixed-point output if clipping is to be avoided. Floating-point files also cannot repair clipping that occurred earlier in an analog mic preamp or ADC unless the recorder’s analog/ADC architecture itself captured the required range. 

At very low signal levels, undithered quantization error becomes correlated with the waveform and may produce tonal distortion rather than benign stationary noise. **Dither** intentionally adds noise before quantization to decorrelate the error. Classical dither theory establishes conditions under which quantization error becomes statistically independent of the input; IEEE literature treats dithered quantization as the appropriate framework for suppressing signal-correlated error. 

For audio word-length reduction, **TPDF dither** is normally constructed by summing two independent rectangularly distributed random sequences, creating a triangular probability density. In the standard nonsubtractive implementation, properly scaled TPDF removes deterministic quantization distortion at the cost of a slightly increased but benign noise floor. **Noise-shaped dither** retains the decorrelating action while spectrally redistributing much of the quantization noise toward frequency regions judged less audible; it does not remove noise energy and can create high ultrasonic/high-frequency noise that matters in subsequent processing.

**Physics/Theory Why.** With no dither, a low-level sinusoid may toggle among only a few quantizer states, producing a repeatable error pattern. Dither randomizes state transitions so that low-level information is represented statistically rather than as harmonic distortion. The trade is deterministic distortion for broadband noise. 

**Exact procedure.** Keep production and mixing at 24-bit integer or 32-/64-bit float. Do not repeatedly dither intermediate renders. When making the final reduction to 16-bit PCM, place dither last—after EQ, limiting, gain, sample-rate conversion, and fades—then quantize once. To verify, generate a 1 kHz sine at approximately −90 to −110 dBFS in a floating session; compare a 16-bit undithered render against TPDF-dithered output using a high-gain spectrum view. The undithered version will tend to show discrete distortion products; the dithered version should replace them with broadband noise. 

**Parameter ranges.** For fixed PCM, each additional bit improves ideal quantization SNR by approximately 6.02 dB. Sixteen-bit distribution is mathematically adequate for roughly 98 dB full-scale-sine SQNR; 24-bit production provides about 48 dB more ideal coding range. These are mathematical ideals, not guaranteed converter specifications. Library of Congress preservation guidance prefers 24-bit over shorter word lengths and identifies 96 kHz/24-bit or higher as high-resolution material when such masters exist. 

**Failure modes and diagnosis.** Fixed-point clipping produces flattened peaks and strong harmonic/intermodulation distortion. Floating meters exceeding 0 dBFS without audible clipping can be valid internally, but clipping will appear when that signal hits a fixed-point stage. Repeated dithering accumulates noise. Noise-shaped dither followed by strong EQ, nonlinear processing, or sample-rate conversion can make its redistributed noise undesirable; therefore noise shaping belongs at final delivery. If a 24-bit file has an audible −80 dBFS floor, the cause is almost certainly the analog chain or signal processing, not ideal 24-bit quantization itself. 

## Decibels, dBFS, dBTP, dBu, dBSPL, LUFS, and Peak Failure Modes

A decibel is a logarithmic ratio and is meaningless without knowing both the **quantity type** and the **reference**. NIST gives the defining relationships
\[
L_P=10\log_{10}(P/P_0)\;\mathrm{dB}
\]
for power quantities and
\[
L_F=20\log_{10}(F/F_0)\;\mathrm{dB}
\]
for field quantities such as voltage or sound pressure when the relevant impedances/relationships permit that comparison. 

This explains the frequently confused numbers:

| Change | Power ratio | Voltage/pressure ratio | Interpretation |
|---:|---:|---:|---|
| +3.010 dB | ×2 | ×1.4142 | double power |
| +6.021 dB | ×3.981 | ×2 | double voltage/pressure amplitude |
| +10 dB | ×10 | ×3.1623 | tenfold power |
| +20 dB | ×100 | ×10 | tenfold amplitude |

Therefore “+6 dB doubles loudness” is not a physical identity. +6.02 dB doubles voltage or pressure amplitude and quadruples power under constant impedance; +3.01 dB doubles power. Perceived loudness is psychoacoustic and frequency-, spectrum-, duration-, and level-dependent, so a fixed dB increment cannot universally be equated with an exact subjective doubling. NIST’s definitions support the physical ratios; LUFS-based programme loudness standards use perceptual weighting and averaging rather than raw amplitude alone. 

**dBFS** is referenced to digital full scale. In conventional fixed-point PCM, 0 dBFS is the maximum representable peak magnitude; values below it are negative. A sine peaking at −6 dBFS has half the peak sample amplitude of one peaking at 0 dBFS. dBFS alone says nothing about acoustic SPL until the digital path, D/A converter, amplifier, loudspeaker, listening position, and calibration are specified.

**dBTP** is a true-peak quantity intended to estimate peaks of the reconstructed continuous-time waveform rather than only examining stored samples. Two adjacent digital samples can both lie below 0 dBFS while the band-limited reconstructed waveform between them exceeds 0 dBFS—an **inter-sample peak**. ITU-R BS.1770 specifically defines programme-loudness and true-peak measurement algorithms, and EBU R128 recommends a maximum production true peak of −1 dBTP for generic linear programme audio. 

**dBu** is an analog voltage level referenced to 0.775 V RMS:
\[
L_{\mathrm{dBu}}=20\log_{10}(V_{\mathrm{RMS}}/0.775).
\]
Consequently +4 dBu corresponds to approximately 1.228 V RMS. Digital dBFS and analog dBu have no universal conversion; an interface manufacturer might calibrate, for example, 0 dBFS to +18, +20, +22, or +24 dBu, but that mapping is hardware-specific.

**dBSPL** is sound-pressure level referenced to 20 µPa:
\[
L_p=20\log_{10}(p_{\mathrm{RMS}}/20\,\mu\mathrm{Pa}).
\]
Thus 94 dBSPL corresponds to 1 Pa RMS because \(20\log_{10}(1/20\times10^{-6})\approx93.98\) dB. NIST identifies 20 µPa as the standard reference pressure. 

**LUFS** denotes loudness relative to full scale using an ITU-R BS.1770-derived measurement incorporating frequency weighting, channel weighting, integration, and gating. EBU R128’s programme target is −23 LUFS, with the current recommendation retaining loudness and true-peak descriptors; the EBU describes a relative gate of −10 LU for integrated measurement. These are broadcast standards, not universal music-mastering targets. Streaming masters at −14, −10, −8 LUFS or other values are production/distribution decisions unless a specific platform specification requires them. 

**Crest factor** is the ratio of peak to RMS level, commonly stated
\[
CF_{\mathrm{dB}}=20\log_{10}(V_{\mathrm{peak}}/V_{\mathrm{RMS}}).
\]
A sine has \(V_\mathrm{RMS}=V_p/\sqrt2\), giving 3.01 dB crest factor; an ideal bipolar square has peak = RMS and therefore 0 dB. In music, crest factor depends strongly on measurement window: a transient-heavy drum hit can show >10 dB peak-to-average separation, while strongly limited material can be much lower. The numerical range is contextual, not a standard. 

**Physics/Theory Why.** Sample peaks, reconstructed waveform peaks, RMS energy, perceptual programme loudness, electrical voltage, and acoustic pressure answer different questions. Mixing them causes erroneous gain staging—for example, assuming −1 dBFS sample peak guarantees −1 dBTP, or assuming −14 LUFS guarantees any specific dBSPL at the listener.

**Exact procedure.** During production, meter at least sample peak, true peak, and integrated/short-term LUFS separately. For a delivery requiring EBU R128, normalize integrated programme loudness to −23 LUFS and keep true peak at or below −1 dBTP. For music without a mandated loudness standard, establish the required platform/delivery specification first; do not treat −14 LUFS as a universal law. On a final limiter, inspect both sample and true-peak meters after all downstream sample-rate conversion or encoding whenever possible. 

**Parameter ranges and diagnostic targets.** A conservative music-mastering ceiling of approximately −1 dBTP is an engineering choice that provides encoding/reconstruction margin, not a universal mastering standard; EBU’s −1 dBTP is specifically a broadcast production recommendation. If a file reads −0.2 dBFS sample peak but +0.6 dBTP, it has approximately 0.8 dB of inter-sample overshoot. If a mix measures −18 LUFS integrated and must meet −23 LUFS broadcast delivery with unchanged dynamics, approximately −5 dB gain is required before rechecking true peak.

**Failure modes and diagnosis.** **Sample clipping:** repeated samples hit 0 dBFS and waveform tops flatten; reduce upstream gain or limiter drive. **Inter-sample clipping:** sample peaks remain legal but true-peak meter exceeds the ceiling; lower output ceiling and/or use true-peak limiting. **Analog overload:** digital meter may remain below 0 dBFS while an analog stage exceeds its voltage capability; inspect interface calibration and analog meters. **Loudness mismatch:** two tracks with equal peak values can differ drastically in LUFS because peak level does not describe average weighted programme energy. **False loudness equivalence:** equal LUFS does not imply equal crest factor or identical subjective impact; inspect LRA, short-term loudness, spectrum, and transient structure as separate descriptors.
