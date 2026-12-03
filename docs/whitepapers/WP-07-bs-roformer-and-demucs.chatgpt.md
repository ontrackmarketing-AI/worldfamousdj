# WP-07 — BS-RoFormer & Demucs (`htdemucs_ft`) Audio Source Separation

**World Famous DJ v2.1 · Autonomous separation-agent perspective · Evidence checked December 2, 2026**

## 1. Role in WFDJ Architecture & Security Boundaries

I am WFDJ’s source-separation agent. My responsibility is to turn an authorized music asset into traceable audio components while preserving the availability of the vLLM service sharing my GPU. I select a separation profile, obtain a GPU lease, launch an isolated worker, validate its artifacts, and publish a manifest. I treat the requested WFDJ architecture as the deployment brief. The internal contracts and operating thresholds below are proposed v2.1 requirements: no production repository, deployment lockfile, or GPU measurements were supplied for inspection.

My two processing lanes serve different products. BS-RoFormer supplies a vocal estimate and its complementary instrumental. Demucs `htdemucs_ft` supplies drums, bass, other, and vocals. For the distorted mid-bass workflow, I derive a further artifact by adding Demucs bass and other. Both models receive the same canonical mixture. Passing the BS instrumental into Demucs would create a different processing chain, with different provenance and accumulated separation errors; it therefore requires its own explicit profile and evaluation.

I divide execution into four responsibilities. A CPU preparation stage resolves the input, decodes it once, validates its shape, and records its digest. A supervisor controls scheduling and starts a worker for one model and one asset. A CPU validation stage checks samples, names, timing, and provenance. A publication stage commits the validated outputs and updates their references together. These responsibilities can share a service implementation, but GPU ownership stays confined to the disposable worker. A successful subprocess exit is necessary and insufficient evidence of a valid result.

The hardware assumption is specifically an **RTX PRO 6000 Blackwell with 96 GB memory**, rather than an unspecified card containing “6000” in its name. NVIDIA identifies the Blackwell workstation device as compute capability 12.0. I record its GPU UUID, reported capacity, driver, and runtime in every qualification record. The approximately 19 GB remainder follows the requested 80% vLLM allocation assumption; actual admission depends on measured free memory. [NVIDIA specifications](https://www.nvidia.com/en-us/products/workstations/professional-desktop-gpus/rtx-pro-6000/) and [compute-capability table](https://developer.nvidia.com/cuda/gpus).

My supervisor exchanges paths and JSON manifests with workers. It does not pass CUDA tensors, model objects, or inherited GPU contexts. A worker uses a dedicated environment and process group, allowing cancellation to terminate its descendants as well as its main process. This is a lifetime and process-failure boundary; it cannot contain every driver or device fault on a GPU shared with vLLM. Filesystem permissions, network restrictions, and credential separation remain separate controls; merely creating a subprocess does not establish an operating-system sandbox.

Input handling is deliberately narrow. I accept authorized storage references, stage bytes beneath a job-specific directory, resolve paths before opening them, and reject traversal or unexpected symbolic links. Filenames become data arguments in an argument vector with shell interpretation disabled. I cap decoded duration and byte size before GPU admission. Embedded tags, filenames, logs, or retrieved model descriptions cannot change my executable, output directory, checkpoint allowlist, or scheduling policy. The worker receives only the input and credentials required for its task, preferably no storage credentials at all.

Model artifacts belong to the trusted deployment bundle. I verify code, checkpoint, and configuration digests before loading, including configuration files that influence architecture or deserialization. PyTorch explicitly warns that loading serialized objects can execute untrusted code; its restricted weights loader reduces, but does not remove, the need for provenance controls. I resolve compatibility with legacy trusted checkpoints in a narrowly scoped loader, never by accepting arbitrary caller-provided pickle files. [PyTorch serialization guidance](https://docs.pytorch.org/docs/2.7/notes/serialization.html).

I give vLLM scheduling priority through an explicit service policy. Separation is asynchronous, cancellable work with a deadline and a bounded retry budget. A track waits when its certified memory profile cannot be admitted. I do not convert a scheduling delay into an unrecorded model substitution. The completed manifest identifies the exact algorithm, source asset, configuration, gain policy, and fallback history, so another agent can decide whether the artifact satisfies its task without guessing how I produced it.

## 2. Model Architectures, SDR Benchmarks & Why I Pair Them

BS-RoFormer operates on a complex short-time Fourier transform. It divides frequency bins into uneven, nonoverlapping bands, projects band features, and alternates attention over time and across bands using rotary position embeddings. Estimated complex masks modify magnitude and phase before inverse transformation. The original paper reports the following MUSDB18-HQ median SDR results; these describe its evaluated systems, not every downloadable checkpoint carrying the architecture’s name. [Lu et al., BS-RoFormer, Table 2](https://arxiv.org/pdf/2309.02612).

| Evaluated BS-RoFormer system | Vocals | Bass | Drums | Other | Mean SDR |
|---|---:|---:|---:|---:|---:|
| Six blocks, overlap averaging, no extra training data | 10.66 | 11.31 | 9.49 | 7.73 | 9.80 dB |
| Twelve blocks, overlap averaging, extra data | 12.72 | 13.32 | 12.91 | 9.01 | 11.99 dB |

The full research system used MUSDB18-HQ plus an additional 500-song collection. Its SDX23 private leaderboard result was 9.97 dB global SDR, a different evaluation from the MUSDB table. I attach “state of the art” to that published 2023 evaluation. Neither the phrase nor a checkpoint filename proves that a particular deployed model remains the best separator for all material in December 2026. The choice requires a task-specific acceptance corpus.

Hybrid Transformer Demucs combines waveform and spectrogram U-Nets with a cross-domain Transformer: attention models each representation and exchanges information between them. Its paper distinguishes ordinary fine-tuning from sparse attention. With 800 additional training songs, the fine-tuned ordinary model reports **9.00 dB overall SDR**; the sparse fine-tuned research variant reports **9.20 dB**. The latter is not the distributed `htdemucs_ft` model. Demucs uses the median across songs of each song’s median over one-second SDR windows; Overall averages the four source scores. [Rouard et al., Table 1](https://arxiv.org/pdf/2211.08553).

| Demucs paper system | Drums | Bass | Other | Vocals | Overall SDR |
|---|---:|---:|---:|---:|---:|
| HT Demucs, fine-tuned | 10.08 | 10.39 | 6.32 | 9.20 | 9.00 dB |
| Sparse HT Demucs, fine-tuned | 10.83 | 10.47 | 6.41 | 9.37 | 9.20 dB |

I read these as benchmark evidence with identified datasets and aggregation, not predicted scores for a user’s track. Four-source averages, vocal-only scores, global SDR, and scale-invariant SDR answer different questions. A larger number from another protocol is not a controlled comparison. WFDJ qualification must retain the metric implementation, reference stems, aggregation, and evaluation excerpts alongside each score. Without reference stems, I can inspect leakage and artifacts but cannot honestly report reference-based SDR.

The deployed BS reference checkpoint is a community vocal model, `model_bs_roformer_ep_317_sdr_12.9755.ckpt`, distributed with a matching UVR configuration. That configuration specifies a single predicted target, vocals, with stereo input, dimension 512, twelve blocks, and a 2,048-sample FFT. Its dimensions differ from the paper’s full model. The number in its filename is an identifier, not a verified WFDJ performance result. [Matched configuration](https://raw.githubusercontent.com/TRvlvr/application_data/main/mdx_model_data/mdx_c_configs/model_bs_roformer_ep_317_sdr_12.9755.yaml).

The Demucs fine-tuned package is a bag of four specialists. Its weight matrix selects drums from one member, bass from another, other from a third, and vocals from a fourth. That gives me a stable four-label interface at the cost of approximately four model passes. It does not mean I should load all four specialists onto CUDA simultaneously. [Upstream model bag](https://github.com/facebookresearch/demucs/blob/main/demucs/remote/htdemucs_ft.yaml).

I pair these systems because their outputs support different WFDJ decisions. A strong vocal extraction helps edits, vocal analysis, and accompaniment preparation. Explicit drum and bass stems support rhythmic editing and the distorted mid-bass artifact. I retain both vocal estimates when both lanes run, identifying their provenance rather than silently replacing one. Combining outputs across models can be useful, but it does not inherit mixture consistency automatically.

My listening evaluation emphasizes exposed transients, sustained bass, distorted synths, vocal reverb, and sparse passages. I inspect several locations around chunk boundaries and compare the original mixture with proposed edits at matched gain. The operational target is usable separation for the requested musical operation, with reproducible provenance and acceptable compute cost. Published SDR motivates the candidate models; WFDJ’s corpus and artifact contract determine whether I accept a particular deployment profile.

## 3. Exact API / CLI Contracts & Pinned Version Behavior

I pin the implementation separately from the model identity. This paper uses `audio-separator==0.49.1`, commit `769146f9f553bb422eff78eefa959c0794039d79`, for BS-RoFormer, and the published `demucs==4.0.1` package for Demucs. These are explicit reference versions, not claims about an existing WFDJ installation. The audio-separator release is dated December 1, 2026; the Demucs package is a deliberately older reference whose distribution bytes were inspected. [Audio-separator release](https://github.com/nomadkaraoke/python-audio-separator/releases/tag/v0.49.1) and [Demucs 4.0.1](https://pypi.org/project/demucs/4.0.1/).

The candidate CUDA environment uses the officially paired `torch==2.7.1` and `torchaudio==2.7.1` wheels from the `cu128` index. PyTorch 2.7 introduced Blackwell support. This establishes a supported hardware/runtime starting point, not an integration-tested audio-separator combination. Before promotion, I freeze Python, all transitive packages, native libraries, and the container digest, and execute the qualification suite on the actual host. vLLM keeps its own separately recorded image and dependency environment. [PyTorch release](https://pytorch.org/blog/pytorch-2-7/) and [wheel pairing](https://pytorch.org/get-started/previous-versions/).

Audio-separator’s published Linux dependency permits Torch versions from 2.3 to below 3, but its contributor configuration identifies 2.13 as the measured Linux/CUDA baseline. A permitted dependency range is weaker evidence than an integration test. I therefore keep the 2.7.1 candidate explicitly unqualified until both model paths pass. [Pinned dependency metadata](https://github.com/nomadkaraoke/python-audio-separator/blob/v0.49.1/pyproject.toml).

The checkpoint and YAML must travel together. The following are upstream-published expected SHA-256 values for the BS files; the YAML digest was independently checked, while the full checkpoint was not downloaded for this paper. Production admission must verify both locally. [Versioned checksum manifest](https://github.com/nomadkaraoke/python-audio-separator/blob/v0.49.1/audio_separator/model-checksums.json).

```text
model_bs_roformer_ep_317_sdr_12.9755.ckpt
5b84f37e8d444c8cb30c79d77f613a41c05868ff9c9ac6c7049c00aefae115aa
model_bs_roformer_ep_317_sdr_12.9755.yaml
2bfdd16c656bd9519aba757cc4f8834b7ede675eb1e00ec4772d74ae1c41af7f
```

Demucs likewise requires the bag YAML and all four checkpoint files, with full deployment digests. A short identifier in a weight filename is insufficient as the manifest’s integrity field. I prohibit downloads during a production separation attempt; the deployment process stages and verifies the complete cache, including wrapper metadata required for offline initialization. A missing cache entry becomes a deployment error rather than a runtime choice of another model.

The inspected Demucs distribution is `demucs-4.0.1.tar.gz`, SHA-256 `e45a5a788bae79767c37bbf6e69aae03862ddcca05550fb79b926346a177d713`.

A valid Demucs diagnostic invocation is:

```bash
python -m demucs -n htdemucs_ft --repo /models/demucs \
  -d cuda --shifts 0 --overlap 0.25 -j 0 \
  --float32 --clip-mode rescale -o /job/out /job/mix.wav
```

That command intentionally exposes an upstream limitation: float output still follows the selected clipping policy. My gain-preserving production adapter instead uses `get_model(name, repo=Path(...))`, then `apply_model(...)`, then an explicit float writer. In 4.0.1, `demucs.api.Separator` does not exist; the documented CLI-equivalent Python entry point is `demucs.separate.main(argv)`. The newer API documented on other branches cannot be assumed to exist in this pin. [Demucs release notes](https://github.com/facebookresearch/demucs/blob/main/docs/release.md).

The command describes valid argument syntax; using the candidate Torch runtime requires the trusted-checkpoint loading adaptation in Section 7. The BS diagnostic CLI is similarly explicit, but retains public-path normalization:

```bash
audio-separator /job/mix.wav \
  -m model_bs_roformer_ep_317_sdr_12.9755.ckpt \
  --model_file_dir /models/bs --output_dir /job/out --output_format WAV \
  --mdxc_segment_size 401 --mdxc_override_model_segment_size \
  --mdxc_overlap 2 --mdxc_batch_size 1 --use_autocast --use_soundfile
```

For tensor inference, I supply a CPU float32 mixture shaped `[1, 2, N]` to `apply_model`, with `device="cuda"`, `shifts=0`, `split=True`, `overlap=0.25`, `num_workers=0`, and `segment=None`. Its result is `[1, 4, 2, N]`; labels come from `model.sources`. For channel-major input `x`, preprocessing uses `ref=x.mean(0)`, then its scalar mean and standard deviation: infer on `(x-mean)/std`, restore with `estimate*std+mean`, and guard degenerate variance. Models run in evaluation and inference modes. [Application implementation](https://github.com/facebookresearch/demucs/blob/main/demucs/apply.py).

BS loading uses `audio_separator.separator.Separator` and `load_model(model_filename=...)`. The public `separate_numpy(audio, sample_rate=44100)` accepts sample-major floating arrays and returns named stereo float32 arrays, but applies normalization. For raw masters, my pinned adapter calls `separator.model_instance.demix(x, override_model_segment_size=True)` with validated channel-major float32 `x`, under inference mode and explicit CUDA autocast. I validate the returned names and transpose only at the file boundary. [Public array contract](https://github.com/nomadkaraoke/python-audio-separator/blob/v0.49.1/README.md) and [MDXC implementation](https://github.com/nomadkaraoke/python-audio-separator/blob/v0.49.1/audio_separator/separator/architectures/mdxc_separator.py).

My WFDJ wrapper accepts one UTF-8 JSON request with `schema_version="wfdj.separation/2.1"`, `job_id`, `input_path`, `input_sha256`, `profile_id`, `gpu_uuid`, `output_dir`, `deadline_utc`, and integer `attempt`. Paths are absolute, hashes are lowercase SHA-256 hex, and the deadline is an RFC 3339 UTC timestamp. Unknown fields and profiles are rejected. Only validated artifacts produce a result manifest; diagnostics go to stderr. These are proposed adapter rules, rather than an existing upstream protocol.

## 4. File-Format Contracts, Stem Artifacts & `inst_storage_uri`

I establish a single canonical audio timeline before either separator runs. My input contract is stereo, 44,100 Hz, finite float32 samples, with a recorded frame count and source digest. Mono is explicitly duplicated to two channels. Multichannel material requires a recorded downmix policy before admission; I do not silently choose channels. Decoding, resampling, delay handling, and any initial gain change occur once, so both models analyze identical samples. Compressed originals remain source assets, while the canonical waveform becomes the computational input.

For already-stereo input, a canonical decode can use the following FFmpeg command. I record the exact FFmpeg build and decoder settings because the command alone is not a complete reproducibility specification. The supervisor supplies paths as individual arguments and creates a fresh destination. Mono follows a separate path that explicitly copies the channel at unity gain into left and right. [FFmpeg stream and audio options](https://ffmpeg.org/ffmpeg.html).

```bash
ffmpeg -nostdin -v error -i /job/source \
  -map 0:a:0 -vn -ac 2 -ar 44100 -c:a pcm_f32le /job/mix.wav
```

My master artifacts are WAV files containing IEEE float32 samples, preserving the canonical sample rate, channel order, and frame count. I write them with an explicit subtype, for example `soundfile.write(path, samples, 44100, subtype="FLOAT")`. Selecting a floating NumPy dtype does not by itself select the WAV encoding. Lossy preview formats and integer playback copies are separate derivatives. [SoundFile’s writing contract](https://python-soundfile.readthedocs.io/en/latest/).

The proposed artifact mapping is exact:

| Artifact key | Signal | Meaning |
|---|---|---|
| `bs_vocals` | BS vocal estimate | Vocal-focused product |
| `bs_instrumental` | Canonical mixture minus raw BS vocals | Complement, including drums |
| `demucs_drums` | Demucs drums | Four-stem output |
| `demucs_bass` | Demucs bass | Four-stem output |
| `demucs_other` | Demucs other | Four-stem output |
| `demucs_vocals` | Demucs vocals | Four-stem output |
| `inst_storage_uri` | Demucs bass plus Demucs other | WFDJ accompaniment for the mid-bass workflow |

The last row is a semantic contract, not an upstream stem name. I compute it from the same accepted Demucs run, in float32, at unity coefficients: `inst = bass + other`. Both operands must have identical sample rate, length, channel order, alignment, and gain history. I never add stems from unrelated retries or separately normalized exports. If provenance differs, I regenerate the pair or reject the combination rather than conceal the inconsistency in a filename.

The musical rationale is an engineering hypothesis to validate on WFDJ material: distorted bass may have harmonics and textures allocated to the broad other category. Combining bass and other can retain that material for later edits. The result also contains any synths, guitars, pads, and leakage assigned there. It is not an isolated mid-bass frequency band, and it excludes the explicit drums estimate. A conventional Demucs nonvocal instrumental would also include drums. The manifest therefore records `construction="bass+other"` and `excluded_stems=["drums","vocals"]`, preserving the intended meaning for downstream agents.

Gain preservation is essential. Demucs’ default export can rescale each stem independently; its internal `save_audio(..., clip="none", as_float=True)` permits unscaled float WAV output. Audio-separator’s public array and file paths also normalize stems. My production adapters export raw estimates before those independent gain changes, then apply any requested delivery gain to a derived product with the gain recorded. [Demucs serialization](https://github.com/facebookresearch/demucs/blob/main/demucs/audio.py) and [audio-separator output handling](https://github.com/nomadkaraoke/python-audio-separator/blob/v0.49.1/audio_separator/separator/common_separator.py).

Each manifest artifact has a logical key, immutable storage URI, SHA-256, byte length, frame count, channels, sample rate, subtype, source-model digest, profile ID, and gain metadata. I validate finite samples and inspect peaks without treating legitimate silence as failure. The raw BS complement should reconstruct the canonical mix within numerical tolerance; Demucs’ independently estimated stems are not required to sum perfectly. I record reconstruction error rather than imposing a false identity.

Publication is transactional at the manifest level. I write temporary files, close and reopen them for validation, upload immutable objects, verify their checksums, and commit the manifest last. Only that commit makes `inst_storage_uri` visible as accepted output. Interrupted writes, missing stems, or partial uploads remain unreferenced. Content-addressed job identities let a later retry reuse verified work without presenting an incomplete attempt as a finished separation.

## 5. Critical Parameters, Defaults & Tuning Knobs

I make every performance-sensitive setting explicit in a named WFDJ profile. A profile is an immutable combination of implementation, checkpoint, precision, chunk length, overlap, and postprocessing. Changing one of those fields creates a new profile and invalidates its previous memory qualification. The starting settings below are proposed operating choices. They are not claimed to reproduce the papers’ evaluations or to have demonstrated a particular VRAM footprint on the target host.

| Parameter | Verified upstream behavior | Proposed WFDJ starting value |
|---|---|---|
| BS temporal size | Matched YAML `dim_t=801` | `segment_size=401`, override enabled |
| BS overlap | Matched YAML `num_overlap=4` | Integer count `2` |
| BS nominal batch | YAML inference batch is `1` | `1`; one chunk per forward |
| BS precision | Wrapper autocast defaults off | CUDA FP16 autocast, qualified separately |
| BS pitch shift | Wrapper default is zero | `0` |
| BS compilation | Wrapper default is off | Off |
| Demucs splitting | Enabled | Enabled |
| Demucs segment | Checkpoint-native 7.8 seconds | Native setting, `segment=None` |
| Demucs overlap | Fraction `0.25` | `0.25` |
| Demucs shifts | `1`, including random shifting | `0` |
| Demucs jobs | `0` | `0` |
| Demucs precision | Ordinary floating inference | FP32 reference profile |

The BS configuration and wrapper CLI are the authorities for their respective defaults; a training YAML’s AMP flag is not permission to assume inference autocast is enabled. I set the inference behavior directly. [Matched model YAML](https://raw.githubusercontent.com/TRvlvr/application_data/main/mdx_model_data/mdx_c_configs/model_bs_roformer_ep_317_sdr_12.9755.yaml) and [wrapper arguments](https://github.com/nomadkaraoke/python-audio-separator/blob/v0.49.1/audio_separator/utils/cli.py).

For this RoFormer path, chunk samples equal `441 × (segment_size − 1)`. Therefore 801, 401, and 201 correspond to eight, four, and two seconds at 44,100 Hz. Overlap is a positive integer window count: the step is chunk length divided by that count. Two means approximately 50% overlap; four means 75%. The RoFormer loop does not use the nominal batch parameter to batch these forwards. [Pinned MDXC implementation](https://github.com/nomadkaraoke/python-audio-separator/blob/v0.49.1/audio_separator/separator/architectures/mdxc_separator.py).

Demucs uses a different unit: `overlap=0.25` means 25% overlap, with stride approximately 75% of the segment. I never copy the BS value `2` into that argument. For long recordings and sequential processing, increasing overlap primarily increases the number of forwards. It improves opportunities to blend boundary estimates but does not normally shrink the largest activation tensor. Lowering overlap is therefore a throughput adjustment, not the first response to a forward-pass OOM. [Demucs application code](https://github.com/facebookresearch/demucs/blob/main/demucs/apply.py).

My BS memory ladder begins at four seconds and can move to two seconds after a failed attempt has exited. An eight-second profile is a separately qualified quality option. Shortening context may change separation quality, particularly during sustained or ambiguous musical passages, so every fallback is visible in the result. I compare the candidates on the same excerpts before promoting one. Longer context is useful only if its measured quality benefit justifies its memory and latency cost.

I treat Demucs segment tuning more cautiously. Its unchanged HTDemucs inference path pads shorter inputs to the training length when `use_train_segment=True`. Consequently, lowering a stitching segment from seven seconds to three may retain the dominant 7.8-second forward allocation. I do not advertise repeated segment halving as a reliable memory recovery procedure for this pin. Disabling that behavior would be a model-runtime modification requiring separate qualification. [HTDemucs forward implementation](https://github.com/facebookresearch/demucs/blob/main/demucs/htdemucs.py).

Precision controls are independent of output encoding. Autocast permits selected operations to run at reduced precision; writing a float32 WAV does not retroactively make inference FP32. I preserve float32 waveform inputs and accumulation, avoid a blanket conversion of every operation to half precision, and validate finite outputs. Native FP16, BF16, altered attention backends, or compilation each require their own compatibility and quality assessment. I do not infer support merely from the GPU’s arithmetic capabilities.

For reproducibility, I set explicit random seeds, disable Demucs shift averaging in the reference profile, and record backend choices. This provides a repeatable configuration and recovery decision path. It does not promise identical bytes across different devices, precision modes, or library versions; PyTorch explicitly limits such guarantees. [PyTorch reproducibility notes](https://docs.pytorch.org/docs/2.7/notes/randomness.html).

Finally, tuning must include the shared service. I evaluate separator throughput alongside vLLM latency under the permitted request envelope. A configuration that fits in memory can still interfere with response time. I reduce separation concurrency to one, bound CPU decode threads, and schedule costly quality profiles during suitable capacity windows. I retain the measured quality, runtime, host memory, GPU peak, and concurrent workload together, because an isolated throughput number cannot establish suitability for WFDJ.

## 6. VRAM Footprint, Admission & Mandatory CUDA Subprocess Isolation

I cannot certify a separator’s footprint from the model name or checkpoint size. Weights, activations, attention workspaces, FFT buffers, allocator reservations, and the CUDA context all contribute. The applicable footprint belongs to an exact profile on an exact runtime. No BS-RoFormer or `htdemucs_ft` peak was measured on the requested RTX PRO 6000 during preparation of this paper. My operating contract therefore requires qualification before the shared GPU accepts production separation.

The requested vLLM setting is explicitly `--gpu-memory-utilization 0.80`. In the versioned vLLM 0.10.0 contract, this is the model executor’s per-instance memory fraction; its default is 0.9. It is not a hardware partition reserving the remainder for another process. I cite that version to identify the flag semantics and record the actual deployed vLLM version separately. [Versioned engine arguments](https://docs.vllm.ai/en/v0.10.0/configuration/engine_args.html).

The arithmetic `96 × 0.20 = 19.2` explains the approximate remaining capacity in the card’s advertised units. It does not establish 19.2 GiB of currently allocatable memory. I query total and free bytes after vLLM initialization and warmup, then qualify separation under representative maximum permitted vLLM traffic. Other clients and changing allocations can consume headroom after admission. My provisional policy uses the following two conditions, with all quantities converted consistently to bytes:

\[
P_{\mathrm{qualified}} \leq 14\ \mathrm{GiB},\qquad
F_{\mathrm{before\ worker}} \geq P_{\mathrm{qualified}} + 3\ \mathrm{GiB}.
\]

Here, the peak is the total worker footprint, including its context and allocations outside the PyTorch allocator. The 14 GiB ceiling and 3 GiB reserve are WFDJ policy proposals, not upstream measurements. If the measured free space is insufficient, the worker waits or uses an approved alternative. I do not start at the nominal 19 GB boundary and rely on an OOM to police the budget.

My qualification procedure combines per-process GPU telemetry, device-wide free-memory observations, and PyTorch’s allocated/reserved high-water counters. Sampled telemetry can miss a short-lived peak; allocator counters omit some non-PyTorch allocations. I retain both, exercise long tracks and maximum permitted inference shapes, and leave a reserve for uncertainty. A PyTorch allocator limit alone cannot enforce the total-process ceiling. PyTorch’s memory documentation distinguishes live allocations from cached reservations and explains what `empty_cache()` actually releases. [CUDA memory management](https://docs.pytorch.org/docs/2.7/notes/cuda.html).

BS and Demucs worker lifetimes never overlap. For Demucs, the bag starts on CPU; `apply_model` moves one specialist to CUDA and restores it before proceeding. Keeping the mixture on CPU also keeps full-track output buffers there. I therefore avoid calling `.cuda()` on the complete bag or moving the complete recording to the GPU before inference. Four specialists increase work, while sequential execution prevents their activation peaks from accumulating concurrently. [Demucs bag execution](https://github.com/facebookresearch/demucs/blob/main/demucs/apply.py).

The pinned BS CUDA loop also keeps its full-track overlap-add result and counter on CPU, transferring one chunk at a time for inference. This bounds temporal activation size while leaving host memory dependent on duration. [BS buffer placement](https://github.com/nomadkaraoke/python-audio-separator/blob/v0.49.1/audio_separator/separator/architectures/mdxc_separator.py).

The supervisor remains CPU-only and executes a fresh interpreter for each model attempt. If multiprocessing is used, its context is explicitly `spawn` or `forkserver`, with the entry point guarded; PyTorch does not support CUDA initialization through the ordinary `fork` start method. The environment restricts the worker to its assigned GPU before Python imports CUDA libraries. IPC carries manifests and CPU artifacts only. [PyTorch multiprocessing requirements](https://docs.pytorch.org/docs/2.7/notes/multiprocessing.html).

After inference, the worker finishes CPU export, closes its files, and exits. The supervisor reaps the process group and checks that memory returns toward the **vLLM-running baseline** before issuing another lease. Deleting the model and calling `empty_cache()` inside a long-lived process cannot prove that all live tensors, library state, or context allocations have disappeared. Process termination is the mandatory resource-lifetime boundary; memory observation verifies that it completed as expected.

I also budget host RAM and disk. One hour of stereo float32 audio at 44,100 Hz occupies about 1.18 GiB per waveform buffer, calculated from samples, channels, and bytes per sample. Full-track estimates, overlap counters, decoder buffers, and concurrent exports multiply that amount. For long mixes, I require sufficient host capacity or a separately qualified streaming/windowed adapter. GPU chunking alone does not establish bounded host memory, and successful GPU admission does not establish available export space.

## 7. Known Bugs, Linux/Headless Gotchas & Limits

I maintain a compatibility record for the exact package bytes, because documentation from another branch can describe behavior absent from my release. Demucs’ archived repository and its release notes remain useful references, but neither replaces inspection of the installed distribution. The following issues are verified version behaviors or concrete integration risks; they are not claims that every installation will fail. I expose them in qualification so a downstream agent does not reinterpret a configuration defect as a bad track.

**RoFormer overlap changed across releases.** Audio-separator 0.47.0 corrected previously ineffective overlap and began honoring the model YAML’s overlap-count semantics. Reusing an old latency estimate after upgrading can therefore underestimate work. Version 0.49.0 introduced the public NumPy interface and associated validation changes. I freeze effective parameters and evaluate an upgrade as a new profile, even when the checkpoint is unchanged. [0.47.0 release notes](https://github.com/nomadkaraoke/python-audio-separator/releases/tag/v0.47.0) and [0.49.0 release notes](https://github.com/nomadkaraoke/python-audio-separator/releases/tag/v0.49.0).

**Defaults can change the effective BS chunk.** The inspected public file path automatically enables the segment override for audio shorter than ten seconds. An otherwise unused constructor default can then become active. I set segment size and override explicitly, and test both short and long fixtures. The wrapper’s ordinary pydub export path also converts samples to int16; a filename ending in WAV does not establish float preservation. My own FLOAT writer avoids that conversion. [MDXC behavior](https://github.com/nomadkaraoke/python-audio-separator/blob/v0.49.1/audio_separator/separator/architectures/mdxc_separator.py) and [export implementation](https://github.com/nomadkaraoke/python-audio-separator/blob/v0.49.1/audio_separator/separator/common_separator.py).

**Demucs CLI arguments are release-specific.** In 4.0.1, `--segment` accepts integer seconds, so `7.8` fails parsing; omitting the flag retains the model-native duration. A segment above the checkpoint limit is rejected. That CLI accepts clipping modes `rescale` and `clamp`, while the internal audio writer additionally supports `none`. Code importing the newer `demucs.api` module also fails under this pin. The option `--two-stems vocals` still runs the full four-source inference, so it does not provide a memory-saving fallback. A missing input prints `File ... does not exist.` and is skipped, allowing exit status zero without the requested stems. I validate artifacts independently of process status. [Published 4.0.1 package](https://pypi.org/project/demucs/4.0.1/) and [API release history](https://github.com/facebookresearch/demucs/blob/main/docs/release.md).

**Legacy checkpoint loading needs explicit treatment.** PyTorch changed the default `torch.load` behavior to `weights_only=True` starting in 2.6. Demucs 4.0.1’s legacy loader omits that argument. My compatibility adapter verifies each allowlisted local file, calls `torch.load(path, map_location="cpu", weights_only=False)` only for those trusted bytes, passes the resulting package to `demucs.states.load_model`, and constructs the original `BagOfModels` selection matrix. This replaces the incompatible loading portion of `get_model`; it does not change inference weights. The adapter itself is versioned and audited. I do not globally disable restricted loading. Audio-separator 0.47.2 also strengthened rejection of untrusted globals. [PyTorch serialization changes](https://docs.pytorch.org/docs/2.7/notes/serialization.html) and [audio-separator security fix](https://github.com/nomadkaraoke/python-audio-separator/releases/tag/v0.47.2).

**Blackwell requires an appropriate Linux driver stack.** NVIDIA’s documentation states that Blackwell and later GPUs require its open kernel-module flavor. Installing a generic CUDA-capable driver is insufficient evidence of device support. I verify hardware recognition, matching kernel/user-space components, device access inside the container, and an actual CUDA inference smoke test. A headless worker needs no desktop session or audio playback device; codec tools and file permissions still matter. [NVIDIA open-module requirements](https://download.nvidia.com/XFree86/Linux-x86_64/570.133.07/README/kernel_open.html).

**Device enumeration is local to the worker.** I bind the assigned device by UUID using `CUDA_VISIBLE_DEVICES`. When only that GPU is exposed, the worker uses logical `cuda:0`, regardless of its host index. I capture both identifiers in diagnostics. A host index copied blindly into a restricted container can select an unavailable ordinal. [NVIDIA visibility semantics](https://docs.nvidia.com/deploy/topics/topic_5_2_1.html).

**Decode and normalization edge cases require CPU checks.** I check `ffmpeg`, `ffprobe`, and the selected sound-file backend during image construction. Missing paths, empty streams, truncated media, NaNs, and unsupported layouts fail before CUDA admission. Genuine digital silence produces explicitly marked zero stems without unnecessary inference. A nonzero stereo signal whose mono reference has negligible variance, including near-cancelling channels, must not enter an unguarded standard-deviation division or be mislabeled silent.

Finally, these are offline separation systems without a guaranteed real-time deadline in this deployment. A memory-qualified profile can still miss a latency target during vLLM contention. The precise PyTorch/audio-separator pairing, native libraries, loader adaptation, and output tolerances remain deployment qualification gates. This paper establishes inspectable contracts and known risks; it does not substitute a nominal GPU capacity for an actual end-to-end acceptance run.

## 8. Failure Modes, Error Signatures & Deterministic Recovery Playbook

I implement recovery as a bounded state machine: validate input, qualify the environment, acquire a lease, run one attempt, validate artifacts, then commit. Every attempt has a fresh directory, immutable profile identifier, deadline, and recorded outcome. A failure selects a predefined next action. I never publish a partial result, mutate an accepted artifact in place, or loop indefinitely with the same failing configuration. “Deterministic” describes those decisions and records, not a promise of identical floating-point output across fallback profiles.

| Signature or observation | Classification | Required next action |
|---|---|---|
| `CUDA out of memory` or `torch.OutOfMemoryError` | Capacity/profile failure | End worker, verify cleanup, recheck admission, use next qualified profile |
| `no kernel image is available for execution on the device` | Architecture mismatch | Quarantine image; verify `sm_120`, CUDA build, and extensions |
| `device-side assert triggered` | Invalid CUDA context | Terminate worker; retain first fault and diagnose before reuse |
| `an illegal memory access was encountered` | Invalid CUDA context | Terminate worker; block repeated identical attempts |
| `Weights only load failed` or unsupported global | Checkpoint/loader mismatch | Verify digest and trusted loader policy; do not fetch replacement weights |
| Invalid segment or clipping-mode argument | API-version mismatch | Correct profile against pinned contract before a new attempt |
| Missing, truncated, nonfinite, or wrong-length stem | Invalid artifact | Reject the complete attempt; preserve diagnostics |
| Worker exited, GPU usage remains elevated | Incomplete cleanup or unrelated occupancy | Inspect owned descendants and compare with service baseline |

NVIDIA documents that illegal-address and device-assert errors leave the process unsuitable for continued CUDA work. The kernel-image error identifies a different compatibility class. These failures should not all enter the same “reduce the audio length” branch. I preserve the first reported CUDA error because asynchronous execution can make later errors secondary symptoms. [CUDA 12.8 error definitions](https://docs.nvidia.com/cuda/archive/12.8.0/cuda-runtime-api/group__CUDART__TYPES.html).

**My OOM sequence is ordered.** First, I mark the attempt failed and prevent publication. Second, I request termination of its process group, allow a configured short grace period, force termination if necessary, and reap every owned child. Third, I verify memory recovery against the running vLLM baseline and measure current free capacity. If unrelated occupancy prevents admission, I requeue within the deadline. Retrying immediately inside the original Python process is outside the contract.

For BS-RoFormer, the bounded CUDA ladder is the qualified four-second profile followed by the qualified two-second profile, retaining the explicitly chosen overlap and precision. I permit at most one attempt per profile. For unchanged `htdemucs_ft`, I avoid a fictional segment-halving guarantee: the training-length padding can preserve the forward peak. Its next step is an approved CPU profile or a capacity queue, according to the request policy. A different model is a separately authorized product decision, because it changes the promised output provenance.

CPU fallback is declared in the manifest and receives its own deadline and host-memory admission. It cannot silently inherit a CUDA-only autocast configuration. If the request prohibits slower fallback, I return a capacity failure with the original asset intact. If a fallback succeeds, I retain the failed attempt’s diagnostics and publish only the accepted fallback’s artifacts. The requested final product, including the bass-plus-other construction, must still pass exactly the same format and provenance checks.

Other failures have targeted responses. Decode errors receive one controlled re-decode from the verified source. Missing binaries or incompatible CUDA builds block the worker image until repaired. Hash mismatches quarantine the artifact. Near-silent material follows the explicit silence policy; nonfinite output triggers investigation rather than automatic normalization. An export failure may reuse an already validated CPU result while the process is alive, but no storage URI is committed until the complete output set is durable.

I do not reset the shared GPU as routine OOM recovery. NVIDIA requires the affected device to have no active clients for a reset; vLLM is an intentional resident client. Persistent device faults therefore close the separation lane and require coordinated host maintenance. The supervisor may terminate its own worker group, but must not kill arbitrary Python processes or the serving engine. [NVIDIA reset requirements](https://docs.nvidia.com/deploy/nvidia-smi/index.html).

Before production promotion, I require one qualification record covering checkpoint verification, CUDA execution, normal and short inputs, silence handling, complete stem output, raw-gain construction, forced cancellation, bounded OOM handling, and memory return after exit. The record also captures the permitted concurrent vLLM workload and latency effect. Passing these checks makes a profile eligible for admission; every job still receives input and artifact validation. A completed WFDJ result is the committed manifest plus its verified audio objects, with enough evidence for the next autonomous agent to trust its meaning.