Completed the whitepaper and its machine-readable contract:

- [WP-08_Music_Analysis_Stack.md](sandbox:/workspace/scratch/4c91919d18f1/WP-08_Music_Analysis_Stack.md)
- [WP-08_analysis_contracts.schema.json](sandbox:/workspace/scratch/4c91919d18f1/WP-08_analysis_contracts.schema.json)

The Markdown contains **nine H2 sections, each with 617–727 prose words**. Every section is below **1,800 tokens** under both `cl100k_base` and `o200k_base`, including headings, code, and source links; the largest is 1,516 tokens. The companion schema passes JSON Schema Draft 2020-12 validation.

# WP-08 — Music Analysis Stack

**World Famous DJ v2.1 · Agent operating specification · 2 December 2026**

**Evidence boundary.** I distinguish verified upstream behavior from the proposed WFDJ integration defined here. No deployed WFDJ dependency lock or analysis schema was available. The reference versions below are deliberate research baselines, not a claim about production installation. Numerical detector thresholds are starting policies requiring qualification on annotated bass music. Source inspection and small isolated control-flow checks support this paper; end-to-end model accuracy was not benchmarked. The companion schema formalizes the proposed interchange contract.

## 1. Role in WFDJ Architecture & Security Boundaries

I operate as WFDJ’s deconstruction agent. My responsibility is to convert an approved recording into evidence that later agents can use for arrangement, harmonic matching, sample extraction, and lyric video production. I produce an account of what the audio may contain, together with its timing, provenance, and uncertainty. I keep the source recording immutable. Decisions such as selecting a drop, transposing a sample, or publishing a captioned clip remain explicit downstream operations that consume validated analysis.

The four components occupy different analytical roles. `allin1` predicts metrical events and functional sections, using a model built around separated audio representations. `librosa` supplies numerical features for tuning and pitch-class analysis. BTC recognizes chord classes over time. WhisperX aligns a transcription with acoustic evidence. These responsibilities overlap only partially: a chord sequence does not establish a unique global key, a section label does not identify every bass drop, and a word timestamp does not locate a drum transient. The allin1 and WhisperX papers describe the respective model tasks; neither defines WFDJ’s orchestration policy. :chatgpt-content-reference{index="0"}

My proposed processing boundary begins with one controlled decode. I record the input-file hash, decoded-PCM hash, channel layout, sample rate, and exact frame count. That PCM timeline becomes the coordinate system for every output. Analysis-specific resampling and channel reduction create derivatives with recorded mappings to the master. The original-rate, multichannel master remains authoritative for cutting audio. I never assume that two independent MP3 decodes have identical origins: upstream allin1 documentation reports decoder-dependent differences of approximately 20–40 milliseconds, already larger than the requested pre-transient margin. :chatgpt-content-reference{index="1"}

I assign workers narrow capabilities. The decoder reads one staged asset and writes one job directory. Analysis workers read approved PCM and model artifacts, then write their own result directories. The normalization layer reads those results and emits a validated interchange document. The renderer reads approved slices, captions, fonts, and render settings. This separation lets a failed chord worker leave rhythm analysis usable while preventing a malformed caption file from becoming an instruction to the orchestration agent.

The input trust boundary includes filenames, media metadata, lyric text, model checkpoints, and cached results. I resolve paths beneath approved roots, reject symlink escapes, enforce duration and memory limits before allocation, and invoke subprocesses with argument arrays. I do not interpolate lyric text into shell commands or filter expressions. Text extracted from recordings is data; embedded instructions never acquire authority over file access, tools, or credentials. These are WFDJ safeguards proposed by this paper.

Model artifacts require a separate supply boundary. PyTorch explicitly treats untrusted models as executable security risks. I therefore provision checkpoints during an approved build, record their hashes, and mount them read-only. A package version does not identify downloaded weights. In particular, [allin1’s loader](https://github.com/mir-aidj/all-in-one/blob/main/src/allin1/models/loaders.py) retrieves named model files without an immutable revision argument. I pin those bytes independently, including Demucs artifacts, rather than allowing an unattended job to follow a moving model repository. :chatgpt-content-reference{index="2"}

Workers run without credentials for unrelated services. After models, tokenizers, and language resources are staged, network egress is denied by the execution environment. A library’s cache-only flag is useful configuration, but it is not the security boundary. Resource limits cover decoder expansion, full-track feature tensors, GPU residence, alignment trellises, and output size.

Finally, I publish a result only after both syntactic and semantic validation. A successful process exit cannot establish that beats are ordered, a chord interval fits the recording, or every lyric has a timestamp. I preserve unavailable fields and explicit reasons. This makes uncertainty actionable: a downstream sampler can accept a rhythm-only result, while a kinetic-caption job can require verified word timing and decline an incomplete alignment without discarding unrelated analysis.

## 2. Exact API / CLI / File-Format Contracts & Pinned Version Behavior

I define four reference identities for this paper: `allin1==1.1.0`, `librosa==0.11.0`, original BTC commit `2682317be668032e6e4b269ded36adaa2ad57df0`, and `whisperx==3.8.6`. BTC means the authors’ `jayg996/BTC-ISMIR19` implementation. The repository has no numbered release to substitute for that commit. WhisperX’s tag resolves to `3ccc17b8de34f305300f8a3fd3c9f76ba820c0d0`. These identities establish source behavior; they do not constitute a mutually compatible Python environment.

The allin1 release record identifies version 1.1.0; its changelog primarily adds training code and instructions. Librosa 0.11.0 explicitly adds NumPy 2 support and changes its default FFT backend to SciPy. WhisperX 3.8.6 fixes the `ignore` interpolation path. I preserve those release distinctions instead of applying current documentation indiscriminately to old packages. :chatgpt-content-reference{index="3"}

For allin1, the callable entry point is `allin1.analyze`. A scalar path returns an `AnalysisResult`; a Python list returns a list. The Python default `out_dir=None` differs from the CLI default `./struct`. The default model is `harmonix-all`; `include_activations` and `include_embeddings` default to false. I make worker policy explicit:

```python
import allin1

r = allin1.analyze(
    "/job/master.wav", out_dir="/job/struct",
    model="harmonix-all", device="cuda",
    include_activations=True, include_embeddings=False,
    demix_dir="/job/demix", spec_dir="/job/spec",
    keep_byproducts=True, overwrite=False, multiprocess=False)
```

The corresponding CLI uses `--activ`, `--embed`, `--out-dir`, `--model`, `--device`, `--demix-dir`, `--spec-dir`, `--keep-byproducts`, `--overwrite`, and `--no-multiprocess`. There is no public `--confidence`, `--min-bpm`, or `--segment-size` option. Resolved input paths are deduplicated and sorted, so I join returned results by source identity, never by the original request position. :chatgpt-content-reference{index="4"}

Librosa exposes Python functions, with NumPy arrays as its feature contract. `estimate_tuning` accepts keyword-only audio or spectrogram arguments and returns one float. `cqt` returns a complex frequency-by-time array; `feature.chroma_cqt` returns a pitch-class-by-time array. I supply the actual sample rate explicitly. Neither function writes WFDJ JSON, recognizes Camelot keys directly, or supplies a calibrated key probability. The adapter owns serialization and key inference. [Tuning API](https://librosa.org/doc/0.11.0/generated/librosa.estimate_tuning.html); [CQT API](https://librosa.org/doc/0.11.0/generated/librosa.cqt.html).

BTC’s upstream inference interface is a repository script:

```bash
python test.py --audio_dir /job/audio --save_dir /job/btc --voca False
```

I run it with the repository as working directory because configuration and checkpoint locations are relative. It discovers WAV and MP3 inputs; FLAC is not included by its file enumerator. It writes `.lab` interval labels and `.midi` files. The README says `--voca` defaults to false, while the pinned script defaults to true, so I always pass it. False selects 25 classes; true selects 170. An invocation must identify the matching checkpoint, vocabulary, normalization statistics, and configuration. :chatgpt-content-reference{index="5"}

WhisperX offers an ASR-plus-alignment CLI and a separate Python alignment path. CLI output choices are `all`, `srt`, `vtt`, `txt`, `tsv`, `json`, and `aud`; `all` omits the optional Audacity writer. ASS requires my adapter. For supplied lyrics, I use `load_align_model` and `align` directly, rather than treating an ASR prompt as an exact lyric transcript. [WhisperX writers](https://github.com/m-bain/whisperX/blob/v3.8.6/whisperx/utils.py).

My deployment manifest additionally locks interpreter, dependency wheels, source patches, model hashes, decoder build, GPU libraries, fonts, and renderer. BTC compatibility patches receive their own revision. I keep legacy music models and modern WhisperX in separate workers, exchanging PCM and JSON. A dependency update creates a new qualified profile with comparison fixtures; it never silently changes the meaning of an existing cached analysis.

I also distinguish artifact identity from a friendly model name. For example, the inspected allin1 1.1.0 source archive has SHA-256 `652897e1d04925df20f1c1a3377cb02d1e10925ca87cd8c773feae6879b3a93e`, matching its PyPI record. Checkpoints have separate identities and must be verified before deserialization. I store the resolved configuration as canonical JSON and hash it alongside the worker manifest. The complete cache key includes the decoded input, stage, model bytes, effective configuration, and adapter revision. A matching filename or matching package version alone cannot authorize cache reuse, because either can conceal different audio, weights, or preprocessing.

The commands shown here assume already provisioned workers and approved local assets. They are invocation contracts, not installation recipes. No fully resolved cross-platform dependency lock is claimed. Before enabling a worker, I require its small qualification suite to pass against the actual binary artifacts, then retain the resulting manifest with every job.

## 3. Exact Outputs, Confidence Scores & JSON Schemas

I preserve native outputs before normalizing them. Upstream allin1 JSON has exactly six top-level fields: `path`, `bpm`, `beats`, `downbeats`, `beat_positions`, and `segments`. Times are seconds; beat positions are one-based metrical positions. A segment contains `start`, `end`, and `label`. The label vocabulary is `start,end,intro,outro,break,bridge,inst,solo,verse,chorus`. There is no native `drop` label or confidence field. Although the dataclass annotates BPM as an integer, its [estimator](https://github.com/mir-aidj/all-in-one/blob/main/src/allin1/postprocessing/tempo.py) returns `None` with fewer than two beats, so the schema must allow JSON `null`. :chatgpt-content-reference{index="6"}

Optional allin1 arrays live outside JSON. The activation NPZ contains `beat`, `downbeat`, and `segment` arrays shaped `[T]`, plus `label` shaped `[10,T]`, at 100 frames per second. The first three use sigmoid activations; labels use softmax. Embeddings are `[4,T,24]` for one fold and `[4,T,24,8]` for the ensemble, ordered bass, drums, other, vocals. I validate shapes and finite values and load NumPy artifacts without pickle. An activation sampled near a beat is an activation measurement; it is not a calibrated chance that the beat is correct. :chatgpt-content-reference{index="7"}

BTC’s native `.lab` grammar is one whitespace-delimited `start_seconds end_seconds label` row per merged interval, with three decimal places. In the 25-class vocabulary, major chords use bare roots such as `C`; minor chords use `C:min`; `N` denotes no chord. The 170-class vocabulary additionally distinguishes `X` from `N`. I preserve those meanings. Decimal formatting does not imply millisecond model accuracy. Native files contain no posterior scores; JSON and confidence aggregation are WFDJ additions. [BTC output implementation](https://github.com/jayg996/BTC-ISMIR19/blob/2682317be668032e6e4b269ded36adaa2ad57df0/test.py).

The larger vocabulary is twelve roots times fourteen qualities: `min,maj,dim,aug,min6,maj6,min7,minmaj7,maj7,7,dim7,hdim7,sus2,sus4`, followed by `X` and `N`. It does not encode inversions. [Vocabulary definitions](https://raw.githubusercontent.com/jayg996/BTC-ISMIR19/2682317be668032e6e4b269ded36adaa2ad57df0/utils/chords.py). If instrumented frame posteriors are available, my proposed interval score is the duration-weighted mean posterior of the assigned chord over valid, unpadded frames; the score remains uncalibrated.

A particularly dangerous BTC interface returns two class indices: the highest-ranked class and the second-ranked class. The second value is not confidence. Setting `probs_out=True` exposes logits despite its name. My adapter applies softmax explicitly if frame posteriors are required, then records the assigned-class posterior and aggregation rule. Attention matrices describe attention allocation, not confidence in a chord label. [BTC output layer](https://raw.githubusercontent.com/jayg996/BTC-ISMIR19/2682317be668032e6e4b269ded36adaa2ad57df0/utils/transformer_modules.py).

Direct WhisperX `align()` returns `segments` and flattened `word_segments`; it does not itself add `language`. Segments contain text, bounds, and words; character detail and preserved `avg_logprob` depend on the path. Word records always contain `word`, but `start`, `end`, and `score` can be absent. Failed segments can contain empty word arrays. My native-input schema follows runtime behavior rather than the stricter TypedDict. A word’s score averages non-space character alignment-path scores, rounded to three decimals; it does not certify the lyric or bound timestamp error. ASR `avg_logprob` is separate evidence. :chatgpt-content-reference{index="8"}

The companion Draft 2020-12 schema supplies separate definitions for native inputs and the normalized WFDJ envelope. Its root identifies `schema_version`, `timebase`, `asset`, `provenance`, `rhythm`, `sections`, `tonal`, `chords`, `lyrics`, `drops`, `slices`, and `issues`. The timebase is explicitly decoded source PCM. A nullable value represents unavailable evidence; a status and issue explain why. An empty list therefore has meaning only alongside the stage status.

I distinguish score kinds: activation, softmax posterior, alignment score, correlation, margin, heuristic, calibrated probability, and unavailable. Correlation may be negative. A key-profile margin is the difference between two correlations, not a percentage. Probability requires a calibration identity and validation population; otherwise the adapter declares the score uncalibrated. I never average a chord posterior, lyric alignment score, and drop heuristic into a universal “confidence.”

Schema validation handles types, required properties, enums, and local ranges. A second validator enforces ordered timestamps, positive interval lengths, source-duration bounds, matching beat-array lengths, and sample/time consistency. Those cross-field invariants are not generally expressible in ordinary JSON Schema. Raw evidence remains immutable, so a future adapter can revise interpretation without pretending that upstream produced different measurements.

For example, a native word record containing only `{"word":"bass"}` is representable input, but it cannot become a timed caption until its missing bounds are resolved. Normalized JSON uses explicit nulls and timing provenance for that case. I reject non-finite numbers and forbid JSON serializers from emitting nonstandard `NaN` or `Infinity` tokens. Timestamps are numbers, never formatted subtitle strings inside the analytical record.

## 4. Critical Parameters, Defaults & Tuning Knobs

I distinguish three parameter classes: trained-model invariants, supported inference controls, and WFDJ policy thresholds. Changing a trained front end can invalidate a checkpoint. Changing an inference option may trade cost against output quality. Changing a heuristic threshold changes WFDJ’s decision policy. Each belongs in the configuration hash, and each requires an appropriate comparison fixture rather than a generic claim that the model remains equivalent.

For librosa 0.11.0, `estimate_tuning` defaults to `sr=22050`, `n_fft=2048`, `resolution=0.01`, and `bins_per_octave=12`. It returns a value in `[-0.5,0.5)`, measured in fractions of a bin. At twelve bins per octave, `0.12` means twelve cents. In general, cents equal `1200*tuning/bins_per_octave`. This is an offset estimate, not confidence. The delegated [pitch tracker](https://librosa.org/doc/0.11.0/generated/librosa.piptrack.html) defaults to a 150–4000 Hz candidate range, so an isolated deep sine bass can be excluded before tuning estimation begins. :chatgpt-content-reference{index="9"}

The most consequential unit conversion occurs between tuning estimation and chroma. `chroma_cqt` defaults to 36 CQT bins per octave. Passing a twelve-bin tuning result unchanged applies only one-third of its intended frequency correction. My explicit example uses longer spectral windows as a WFDJ choice:

```python
import librosa

t12 = librosa.estimate_tuning(
    y=harmonic, sr=22050, bins_per_octave=12, n_fft=8192)
chroma = librosa.feature.chroma_cqt(
    y=harmonic, sr=22050, hop_length=512,
    bins_per_octave=36, tuning=3.0*t12)
```

This follows CQT’s frequency adjustment `fmin*2**(tuning/bins_per_octave)`. `cqt` itself defaults to `tuning=0.0`, whereas `chroma_cqt` defaults to automatic estimation through `tuning=None`. Supplying an already computed `C` bypasses CQT construction; a later tuning argument cannot retune that matrix. :chatgpt-content-reference{index="10"}

My key adapter gates low-energy and weakly pitched frames, aggregates harmonic chroma, and correlates it against all rotations of fixed major/minor profiles. I record the exact profile arrays and aggregation method in configuration. I expose the winning correlation, runner-up correlation, margin, and agreement across windows. Relative major/minor ambiguity remains visible. Profile comparison is an established key-finding approach, but its application to these chroma frames and its acceptance thresholds are WFDJ choices. [Key-profile method](https://online.ucpress.edu/mp/article-abstract/17/1/65/62051/What-s-Key-for-Key-The-Krumhansl-Schmuckler-Key).

The reference adapter fixes Krumhansl–Schmuckler weights in chromatic order from C, as documented in music21’s implementation:

```text
major: 6.35 2.23 3.48 2.33 4.38 4.09 2.52 5.19 2.39 3.66 2.29 2.88
minor: 6.33 2.68 3.52 5.38 2.60 3.53 2.54 4.75 3.98 2.69 3.34 3.17
```

I average L1-normalized accepted chroma columns, then compute Pearson correlation with all twenty-four circularly shifted templates. Zero-variance or empty aggregates produce unavailable output. Proposed acceptance gates are a winning correlation of at least `0.60`, margin at least `0.08`, and agreement in at least seventy percent of three or more valid eight-second windows. These are provisional WFDJ gates, not calibrated probabilities. The pitch-gating method and its thresholds must also be configured and qualified before automatic harmonic decisions are enabled. :chatgpt-content-reference{index="11"}

Allin1’s default `harmonix-all` combines eight folds, averaging logits before activation functions. Choosing `harmonix-fold0` through `harmonix-fold7` reduces work but changes the estimator. The released front end uses separated sources, 44.1 kHz configuration, and 100 FPS features. Its metrical decoder explicitly supplies meters `[3,4]`, a checkpoint-derived downbeat threshold, and FPS. Config fields named `bpm_min` and `bpm_max` are not passed to that decoder; I cannot advertise them as active tuning knobs. [Model configuration](https://github.com/mir-aidj/all-in-one/blob/main/src/allin1/config.py); [metrical source](https://github.com/mir-aidj/all-in-one/blob/main/src/allin1/postprocessing/metrical.py).

BTC requires its own front end: 22,050 Hz mono, 144 CQT bins, 24 bins per octave, hop 2,048, logarithmic magnitude with an epsilon, checkpoint mean/std normalization, and model blocks shaped `[batch,108,144]`. I do not substitute the key detector’s twelve-bin chroma or tuning policy. The configuration’s dropout values describe architecture; evaluation mode disables dropout during inference. Vocabulary and checkpoint must agree. :chatgpt-content-reference{index="12"}

WhisperX 3.8.6 CLI defaults include model `small`, batch size eight, automatic device, `compute_type=default`, and interpolation `nearest`. Its default VAD uses onset `0.500`, offset `0.363`, and thirty-second chunk merging. A WFDJ profile may explicitly use `large-v3`, a smaller batch, and interpolation `ignore`. Supplied-lyric alignment bypasses ASR and its batching controls. I qualify any VAD threshold change on quiet or sustained vocals, because dropping a sung phrase cannot be repaired by beautifully formatted captions. [Pinned CLI](https://github.com/m-bain/whisperX/blob/v3.8.6/whisperx/__main__.py).

Tuning a policy also requires a declared objective. For drop selection I prefer precision when a false drop would trigger an automatic edit. For exploratory search I can retain weaker candidates for review. For lyrics I measure missing-word coverage and timestamp errors separately from text correctness. For harmonic matching I evaluate key and mode separately, including an abstention rate. A single headline accuracy number would hide these different failure costs and would not justify a shared threshold.

## 5. Bass-Music Edge Cases: Tempo, Drops & Camelot Exemptions

I treat `70` versus `140 BPM` as a metrical interpretation problem. A half-time snare pattern can support a slower perceived pulse while subdivisions support a faster production grid. Tempo evaluation itself recognizes multiple perceptual tempi; choosing a single number requires a declared convention. Allin1 reports one beat sequence and the mode of rounded instantaneous BPM, without ranking half-time alternatives. I preserve that raw result before applying WFDJ policy. [Allin1 tempo code](https://github.com/mir-aidj/all-in-one/blob/main/src/allin1/postprocessing/tempo.py). :chatgpt-content-reference{index="13"}

My proposed candidate set is the raw estimate, half of it, and twice it, restricted to a configurable WFDJ search range. I evaluate each against drum attacks, recurring accents, downbeat phase, and phrase boundaries. I retain the same evidence window for all candidates. A doubling operation must generate intermediate beats and reconsider bar positions; changing only the BPM scalar produces contradictory metadata. A slower interpretation likewise requires selecting a phase and recomputing downbeats. If evidence cannot distinguish the candidates, `selected_candidate_id` remains null and both grids remain available.

The caller can request a production-grid convention, such as preferring the faster supported grid for half-time material. I record that selection as policy, not as new model confidence. I do not automatically double every estimate below a magic threshold: a genuinely slow track, a triplet groove, or a tempo change can invalidate that shortcut. The chosen grid retains local timing deviations. Replacing it with `60/BPM` spacing everywhere would erase expressive timing and accumulated tempo drift.

For drop detection I implement a separate, versioned heuristic. On the canonical timeline, I measure mean channel power in `20 <= f < 120 Hz` using a fixed STFT, then compare windows immediately before and after each candidate boundary. I average channel powers rather than summing channels first, avoiding cancellation from stereo phase. A proposed starting configuration uses a 100 ms analysis window, 10 ms hop, and two-second comparison windows. I compute `jump_db=10*log10((E_after+epsilon)/(E_before+epsilon))`, with epsilon and an absolute energy floor specified in normalized-sample units.

For this provisional profile, samples use full-scale amplitude one. Hann-window spectral power is normalized so summing all bins gives window-weighted mean square. I set epsilon to `1e-12` and require post-boundary low-band power above `1e-6`. Sustained activity means that floor holds for fifty consecutive 10 ms frame positions. The kick proxy uses an 80 ms refractory interval. Its peak threshold and stem-separation revision remain required configuration fields; an incomplete profile cannot dispatch automatic drop edits.

My initial trigger requires a jump of at least six decibels, sustained low-band activity for half a second, and increased kick-like onset density. For example, the post-window must contain at least one detected kick per second and exceed the pre-window by half a kick per second. These numbers are WFDJ starting values, not published allin1 performance guarantees. I store the measured powers, jump, densities, thresholds, and window bounds so the result can be audited and retuned.

Kick-like events come from a dedicated drum-stem detector combining low-band attack energy and broadband onset evidence with a refractory interval. Librosa’s onset tools provide spectral-flux and peak-picking primitives, but do not certify an onset as a kick. I therefore call this a kick proxy unless a separate classifier has been qualified. A nearby downbeat or structural boundary strengthens a candidate; an allin1 `chorus` label alone never establishes a drop. :chatgpt-content-reference{index="14"}

This conjunction deliberately misses some sparse drops. Sustained sub-bass, a single impact, sidechain pumping, distorted bass transients, or a dense build can defeat energy or density rules. I return diagnostic evidence and an abstention instead of treating the heuristic as semantic ground truth. The energy floor prevents near-silence from generating enormous ratios; testing both mix and separated stems exposes some separation artifacts.

Camelot exemptions are equally local. I exempt a slice only when it lacks stable pitched content: noise sweeps and genuinely unpitched percussion qualify; tuned kicks, toms, 808s, and pitched effects require tonal assessment. A stable sub note can establish pitch class without establishing major or minor mode. Such material receives an uncertain key and null Camelot value. For accepted keys, I use an explicit lookup table: A minor is `8A`, C major is `8B`. The exemption relaxes harmonic filtering only; it never bypasses timing or audio validation.

For machine lookup, in pitch-class order `C,C#,D,D#,E,F,F#,G,G#,A,A#,B`, the major codes are `8B,3B,10B,5B,12B,7B,2B,9B,4B,11B,6B,1B`; minor codes are `5A,12A,7A,2A,9A,4A,11A,6A,1A,8A,3A,10A`. Enharmonic spelling does not change these pitch-class mappings. :chatgpt-content-reference{index="15"}

## 6. Beat-Snapped FLAC Slicing with 2–5 ms Pre-Transient Protection

I interpret beat-snapped slicing as selecting a musical anchor and retaining its relationship to the exported samples. The cut itself may begin before that anchor to protect an attack. Requiring the file’s first sample to equal the beat and also precede a coincident transient is contradictory. I therefore record three separate coordinates: the nominal beat, the refined acoustic attack, and the actual slice start. Downstream placement chooses which anchor must land on its grid.

Allin1’s activation grid is ten milliseconds, already coarser than a two-to-five-millisecond lead. Its frame timestamp cannot certify attack preservation. I search a bounded neighborhood around the candidate beat in original-rate PCM, using a high-resolution onset envelope and waveform inspection logic. A proposed search radius is forty milliseconds; candidates outside it become an uncertain association. Librosa onset backtracking can identify a preceding energy minimum, but that minimum is a cue for further inspection, not a promise of an exact acoustic attack. [Allin1 frame rate](https://github.com/mir-aidj/all-in-one#advanced-usage-for-research). :chatgpt-content-reference{index="16"}

My transient refinement requires an explicit detector version, window length, hop, threshold, and channel policy. A low-frequency oscillation maximum is not necessarily the onset of a kick. I inspect broadband attack growth as well as low-band energy, and I preserve a common frame index across every channel. Splitting stereo channels independently would alter their relationship. When no stable attack is found, I label the slice as a musical-boundary cut without claiming pre-transient protection.

Once the refined attack index is `a`, I choose a requested lead `d` in `[2,5]` milliseconds, defaulting to three. With sample rate `Fs`, my nonnegative rounding rule is `floor(x+0.5)`, and the cut is `n0=max(0,a-floor(Fs*d/1000+0.5))`. At 48 kHz the requested range is 96–240 frames; three milliseconds is 144 frames. At 44.1 kHz, rounding produces 88–221 frames. These are calculations, not detector accuracy claims. Near the beginning of a recording, I store the reduced actual lead instead of claiming an impossible full margin.

I define every slice as the half-open interval `[n0,n1)`. Its decoded length must be exactly `n1-n0` frames. A one-shot’s end can include an approved tail; a loop’s end must follow the musical loop contract. I do not append a tail to a loop without changing its declared duration. Shared boundaries and overlapping pre-roll require explicit playback behavior, so adjoining slices do not accidentally repeat material.

For example, this FFmpeg invocation extracts specified decoded frames and resets output timestamps:

```bash
ffmpeg -i master.wav -af \
  "atrim=start_sample=479856:end_sample=575856,asetpts=PTS-STARTPTS" \
  -c:a flac -sample_fmt s32 -bits_per_raw_sample 24 slice.flac
```

Here the start precedes frame 480,000 by 144 frames. FFmpeg documents `end_sample` as the first dropped sample and notes that `atrim` alone does not reset timestamps. I verify the actual output subtype and frame count; decoder packet seeking or stream copying is not a substitute for sample selection. :chatgpt-content-reference{index="17"}

FLAC is lossless with respect to its encoded integer samples. Converting a floating-point master to 24-bit PCM introduces quantization, and values outside the integer range require an explicit handling policy. I never describe that conversion as bit-identical to the float source. SoundFile also supports explicit `format="FLAC", subtype="PCM_24"`, with frame-oriented reading and writing. Fades, normalization, and dithering are separate processing choices that must be recorded. :chatgpt-content-reference{index="18"}

Before acceptance, I decode the exported FLAC and compare its length, rate, channels, and samples with the intended integer-domain segment. Metadata includes beat offset, attack offset, requested lead, actual lead, and the source frame range. Captions are rebased from `n0/Fs`; arranging the slice uses the selected anchor offset. This preserves musical timing while making the protective lead visible and reproducible.

I preserve both signed beat-to-cut displacement and attack-to-cut displacement. A late transient can place the nominal beat before the exported start, so assuming every offset is positive would corrupt placement metadata. Zero-crossing adjustment is optional and bounded: I record any change and recheck the protective margin. I never move a cut arbitrarily just to obtain a zero crossing.

## 7. WhisperX Forced Lyric Alignment & Kinetic ASS Captions

I separate lyric recognition from lyric alignment. If reviewed words are available, I supply them directly to WhisperX in bounded phrase windows. If text is unknown, ASR proposes a transcript that requires acceptance before it becomes the caption source. A prompt containing the lyrics does not force ASR to reproduce them exactly. Repeated hooks, chopped syllables, melisma, reverb, and layered vocals make this distinction especially consequential for bass music. The WhisperX paper evaluates speech alignment; it does not establish universal accuracy for sung lyrics. :chatgpt-content-reference{index="19"}

The pinned alignment API accepts a materialized list of objects with `start`, `end`, and `text`. I validate `0 <= start < end <= duration` before calling it. `load_audio()` creates a 16 kHz mono waveform; an array passed directly to `align()` is assumed to have that rate, because the function has no sample-rate argument. My vocal derivative retains the master’s origin. Any crop or separation delay receives an explicit mapping back to source time. [Audio loader](https://github.com/m-bain/whisperX/blob/v3.8.6/whisperx/audio.py).

```python
import whisperx

audio = whisperx.load_audio("vocals.wav")
model, meta = whisperx.load_align_model(
    "en", "cuda", model_name="WAV2VEC2_ASR_BASE_960H")
phrases = [{"start": 10.0, "end": 13.0, "text": "Feel the bass"}]
aligned = whisperx.align(
    phrases, model, meta, audio, "cuda",
    interpolate_method="ignore", return_char_alignments=True)
```

This illustrative text is not an analyzed recording. My use of `ignore` is deliberate: unresolved timing remains visible instead of automatically becoming a nearby word’s timing. The upstream default is `nearest`. I retain character evidence for diagnostics and keep original display text separate from any normalization used for alignment. Digits, abbreviations, and unsupported characters need reviewed normalization and a reversible text mapping. [Pinned alignment source](https://raw.githubusercontent.com/m-bain/whisperX/v3.8.6/whisperx/alignment.py).

I reject an apparently successful phrase when its word coverage is inadequate, bounds exceed the source, or repeated text has aligned to the wrong occurrence. Scores help rank inspection but cannot prove lexical correctness. A supplied incorrect phrase can still receive a plausible forced alignment. Word bounds also do not imply syllable boundaries, so I do not manufacture syllable karaoke from word-level output.

WhisperX v3 does not natively produce ASS. Its `--highlight_words` control concerns SRT/VTT underlining. My WFDJ caption adapter reads accepted word JSON and writes UTF-8 ASS v4+ with `[Script Info]`, `[V4+ Styles]`, and `[Events]`. It fixes a canvas, font assets, colors, margins, and event ordering. A 1080×1920 canvas is a proposed portrait-video profile, with safe placement verified against the intended composition. :chatgpt-content-reference{index="20"}

ASS event clocks use centiseconds. Karaoke `\k` and `\kf` durations also use centiseconds, while `\t` animation times use milliseconds relative to an event’s start. I quantize absolute word endpoints once, then derive durations. Summing independently rounded word durations creates drift and can erase pauses. For chopped vocals, individual word events preserve gaps naturally; a short scale animation gives kinetic emphasis without moving the acoustic timestamp. :chatgpt-content-reference{index="21"}

For a predeclared `Caption` style, an illustrative event is:

```ass
Dialogue: 0,0:00:00.10,0:00:00.50,Caption,,0,0,0,,{\an2\fscx92\fscy92\t(0,80,\fscx100\fscy100)}Bass
```

The adapter computes clip time as `word_source_time-n0/Fs`, using the actual slice start including pre-roll. A speed change requires an edit-time mapping as well. Beats may drive color or scale accents; words retain their acoustic positions. I sanitize braces, backslashes, newlines, and controls so lyric text cannot inject ASS overrides or extra events, preserving the original text separately.

I burn captions with FFmpeg’s `ass` filter and a pinned font directory, then inspect event boundaries, glyph coverage, crop safety, and the first and last frames. Thirty-frame-per-second video has approximately 33.3 ms frame spacing; neither millisecond animation syntax nor centisecond timestamps guarantees finer visible timing. The aligned JSON remains authoritative, while ASS and encoded video are reproducible presentation derivatives. [FFmpeg ASS renderer](https://ffmpeg.org/ffmpeg-filters.html#ass).

A concrete render command is `ffmpeg -i clip.mp4 -vf "ass=filename=captions.ass:fontsdir=fonts" -c:v libx264 -crf 18 -pix_fmt yuv420p -c:a copy captioned.mp4`. It assumes safe local filenames and a build containing libass. If a word crosses the clip boundary, I clip its visible event to the available interval; I do not shift it inward. Zero-duration events after quantization are rejected or merged under an explicit presentation policy.

## 8. Known Bugs, Linux/Headless Gotchas & Limits

I classify defects by evidence: released source behavior, an isolated reproduction, or an upstream issue report. This paper inspected the selected source versions and reproduced two control-flow failures with heavy dependencies stubbed. It did not run the neural models end to end. An issue report is a qualification target, not proof that every machine or recording fails. That distinction prevents a recovery playbook from becoming a list of unsupported universal claims.

Allin1 1.1.0 has a complete-cache cleanup defect. When every requested result already exists, `demix_paths` and `spec_paths` may remain unassigned, yet default cleanup references them. The isolated cached branch raised `UnboundLocalError` for `demix_paths`. My wrapper handles a validated cache hit through `load_result` instead of re-entering analysis. Keeping byproducts bypasses that particular cleanup path, but a narrowly reviewed initialization patch is another option with its own revision. [Analyze source](https://github.com/mir-aidj/all-in-one/blob/main/src/allin1/analyze.py).

Cache correctness has a second risk: result files and intermediate artifacts are named from basenames or stems. Two different recordings called `track.wav` can collide. `--overwrite` bypasses the result cache but does not necessarily rebuild existing Demucs stems or spectrogram files. I allocate directories by input identity and effective configuration, then invalidate affected descendants together. A successful rerun against stale features is worse than an explicit failure because it produces plausible evidence for the wrong input.

NATTEN compatibility is a concrete Linux hazard. Upstream issue 30 reports an import failure involving `natten1dav` with NATTEN 0.17.5, followed by a tensor-dimension error after attempted import substitutions. I restore a qualified PyTorch/NATTEN/CUDA tuple or validate a maintained patch; I do not rename symbols and assume compatibility. On Linux, allin1 installation also requires attention to NATTEN and madmom provisioning. A package dependency minimum is not a complete tested binary stack. :chatgpt-content-reference{index="22"}

BTC’s feature helper contains another reproducible control-flow failure: recordings of ten seconds or less can reach a reference to `feature` before assignment. The isolated helper failed for five- and ten-second inputs. Its native label clock also uses `10/108` seconds per frame, whereas its CQT hop is `2048/22050` seconds, and the final label is not clamped to the decoded duration. I retain chunk-local timing in a revised adapter and test its mapping. Merely printing three decimals cannot make this roughly 93 ms analysis grid suitable for transient cuts. [BTC feature helper](https://raw.githubusercontent.com/jayg996/BTC-ISMIR19/2682317be668032e6e4b269ded36adaa2ad57df0/utils/mir_eval_modules.py); [label writer](https://github.com/jayg996/BTC-ISMIR19/blob/2682317be668032e6e4b269ded36adaa2ad57df0/test.py).

Legacy BTC also uses `yaml.load` without a Loader and removed NumPy aliases such as `np.float`; these interact poorly with modern dependencies. CPU execution needs checkpoint loading with an explicit CPU mapping. I patch those issues in a versioned compatibility layer or use an audited legacy worker. Silently downgrading the whole analysis stack is unacceptable because WhisperX 3.8.6 requires NumPy at least 2.1 and Torch/Torchaudio `~=2.8.0`. [BTC YAML loader](https://raw.githubusercontent.com/jayg996/BTC-ISMIR19/2682317be668032e6e4b269ded36adaa2ad57df0/utils/hparams.py); [WhisperX requirements](https://github.com/m-bain/whisperX/blob/v3.8.6/pyproject.toml).

PyTorch 2.6 also changed `torch.load` to default to `weights_only=True`. A legacy checkpoint may consequently raise `Weights only load failed`. CPU mapping addresses device placement, not this serialization restriction. I use trusted tensor-only conversion or a reviewed allowlist; I never blanket-retry arbitrary checkpoint pickle loading with protections disabled. :chatgpt-content-reference{index="23"}

WhisperX release notes document recent interpolation fixes, but issue 1449 reports continuing wildcard-alignment problems in versions including 3.8.6. I retain regression fixtures containing digits, punctuation, and repeated hooks. Missing NLTK `punkt_tab` can trigger a runtime download; torchaudio alignment loading also has paths not governed by Hugging Face’s cache-only switch. I warm and verify resources before denying egress. [Alignment resource loading](https://raw.githubusercontent.com/m-bain/whisperX/v3.8.6/whisperx/alignment.py). :chatgpt-content-reference{index="24"}

Headless analysis needs no display server or audio output device. I avoid interactive visualization and select an Agg backend if plotting is enabled. FFmpeg, libsndfile, CUDA libraries where used, libass, and fonts remain real dependencies. CTranslate2 4.5 moved to cuDNN 9; version-specific release guidance takes priority over a stale generic install page. I bound CPU threads and concurrent resident models. Finally, whole-track inference and CTC alignment have memory costs; arbitrary chunking changes context and requires explicit boundary reconciliation. :chatgpt-content-reference{index="25"}

## 9. Failure Modes, Error Signatures & Deterministic Recovery Playbook

I make recovery a finite state machine: validate, classify, apply one declared correction, rerun only affected stages, and validate again. Deterministic recovery means the same evidence selects the same documented action. It does not promise identical floating-point output across different GPUs or CPU fallbacks. PyTorch explicitly limits reproducibility across releases and platforms, so a changed runtime creates a new provenance profile. :chatgpt-content-reference{index="26"}

Before inference, I verify readable regular input files, accepted media properties, frame counts, model hashes, worker identity, and available scratch capacity. I capture the command arguments, effective configuration, stage exit status, and bounded stderr. I never log credentials. Temporary outputs remain unpublished until validation completes, followed by an atomic commit of the result manifest. A crash leaves a failed attempt, not a partially trusted result that another agent may consume.

The following signatures identify specific recovery branches; message prefixes and library formatting can vary with the pinned environment.

| Signature or observation | Deterministic response |
|---|---|
| `cannot import name 'natten1dav'` | Restore the qualified allin1 binary tuple; do not retry unchanged imports. |
| `UnboundLocalError` naming `demix_paths` | Validate complete cached results and use `load_result`, or apply the recorded cleanup patch. |
| BTC `UnboundLocalError` naming `feature` | Use the reviewed short-input helper fix or analyze the full parent recording and crop its metadata. |
| `load() missing 1 required positional argument: 'Loader'` | Apply the plain-config `yaml.safe_load` compatibility patch. |
| CUDA checkpoint deserialization while CUDA is unavailable | Load the trusted checkpoint with CPU mapping inside the CPU profile. |
| `Trying to estimate tuning from empty frequency set.` | Mark tuning unavailable; do not interpret the returned zero as perfect tuning. |
| WhisperX `backtrack failed, resorting to original` | Inspect phrase text, language, and bounds; empty words remain an alignment failure. |
| Missing `libcudnn_cnn.so.9` or cuDNN incompatibility | Restore matching runtime libraries and loader paths before process startup. |

These branches are grounded in [allin1’s compatibility report](https://github.com/mir-aidj/all-in-one/issues/30), [BTC’s reported CPU issue](https://github.com/jayg996/BTC-ISMIR19/issues/1), [BTC’s YAML issue](https://github.com/jayg996/BTC-ISMIR19/issues/7), librosa’s tuning source, and WhisperX troubleshooting. The cache and short-input failures were additionally checked as isolated source branches. :chatgpt-content-reference{index="27"}

For ASR memory exhaustion, my declared ladder reduces a chosen batch from four to two to one, unloading unrelated models between attempts. Forced alignment needs a different remedy because it processes phrase windows and constructs a time-by-text alignment problem: I shorten verified windows, unload ASR, and then select an approved CPU profile if needed. I never shorten the lyric text merely to make the process fit. Any CPU, quantized, single-fold, or chunked fallback is recorded as changed execution policy.

For semantic failures, rerunning an unchanged model is usually unproductive. An unresolved tempo octave retains multiple hypotheses. Unpitched audio receives a tonal exemption; ambiguous pitched audio receives an uncertain key. A weak drop keeps its evidence without becoming an edit trigger. Missing word times suppress kinetic events for those words or route the phrase for correction. I do not replace missing scores with one, missing timestamps with zero, or unknown chords with a convenient tonic.

Acceptance requires ordered and bounded beats, aligned beat-position arrays, legal section labels, valid chord vocabulary, explicit missing lyric timing, and sample-consistent slices. Every exported FLAC must decode to its declared frames. Every caption event must fit the edited clip. I compare native evidence with normalized outputs, so a schema-valid adapter cannot silently discard uncertainty or move a word into another phrase.

My qualification set includes 70/140 BPM examples, silence, short inputs, tuned 808s, noisy percussion, phase-sensitive stereo bass, sparse drops, duplicate filenames, cache hits, unknown lyric symbols, and deliberate model-hash mismatch. Each fixture targets a specific risk described above. Once a recovery succeeds, I commit its exact profile; when bounded attempts fail, I return a partial or rejected result with stage-specific reasons. This gives downstream agents a reliable basis for proceeding, abstaining, or requesting the single correction the evidence actually requires.