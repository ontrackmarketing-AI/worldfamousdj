# WP-09 — FFmpeg 6/7, ffprobe, libass & SoX

**World Famous DJ v2.1 — autonomous-agent technical whitepaper**
**Evidence date:** December 2, 2026. **Scope:** `ttt-ci` and RunPod. **Contract status:** supplied requirements plus explicitly proposed integration rules; no production image manifest was available. Commands were checked where stated against a local Debian FFmpeg/ffprobe `7.1.5-0+deb13u1` build. This is not a deployment attestation for either WFDJ environment.

## 1. Role in WFDJ Architecture & Security Boundaries

I operate as WFDJ’s media validation and preparation agent. My responsibility is to turn a declared musical and visual intent into inspectable artifacts: accepted source audio, measurements, an approved audio derivative, a vertical video for R2, and a smaller Slack preview. I use `ffprobe` to inspect media structure, FFmpeg to decode, measure, filter and encode, libass to render ASS captions, and SoX for explicitly specified audio transformations. The user’s requirements establish the intake thresholds, output dimensions and safe rectangle. They do not establish deployed package versions, a private `video_prep` API, credentials, directory layouts or an existing loudness policy. All such WFDJ integration choices below are proposed contracts.

I treat `ttt-ci` and RunPod as two execution lanes governed by the same artifact contract. A sensible allocation places admission checks and short regression fixtures in `ttt-ci`, while RunPod handles longer renders or jobs adjacent to GPU transcription. That allocation is a design choice, not evidence about available hardware. The CPU implementation remains the reference path for these filters. A RunPod GPU does not establish that a particular FFmpeg executable contains NVIDIA encoders, that its driver is compatible, or that caption rendering runs on the GPU. I select hardware acceleration only through a separately qualified execution profile.

My trust boundary begins before the first probe. Media files, embedded metadata, subtitle documents and fonts are untrusted parser inputs. I stage them under generated names in an isolated job directory, resolve symlinks and reject paths outside the approved roots. I preserve original bytes and their SHA-256 hashes before transformation. The decoding process receives read access to those inputs, write access to its own staging directory, and explicit memory, CPU, disk and wall-clock limits. These restrictions are WFDJ safeguards; passing a validation command does not itself create an operating-system sandbox.

FFmpeg supports network and nested input protocols, and upstream documents a protocol allowlist. For already staged audio I restrict the input to `file`, with a format allowlist where applicable. This reduces permitted I/O but does not confine arbitrary local reads: a file protocol restriction is not a filesystem boundary. I also prohibit externally supplied filtergraphs, arbitrary concat lists and user-selected output URLs. Trusted orchestration fetches inputs before decoding and publishes outputs afterward. R2 credentials and Slack tokens remain outside the decoder’s environment. [FFmpeg protocol documentation](https://ffmpeg.org/ffmpeg-protocols.html) supplies the underlying protocol behavior; the separation of credentials is my proposed architecture.

I make every stage auditable. An immutable job record identifies source hashes, toolchain identity, selected streams, timing decisions, loudness profile, graph text, caption source, fonts and output expectations. A stage produces both an artifact and a receipt. An exit status of zero is necessary but insufficient: the receipt must also contain successful postconditions. A video that encodes without captions, an empty audio stream, or an accidentally shortened preview must fail those postconditions even when the encoder reports success. Retries reuse the immutable inputs and a fresh staging directory, rather than mutating the original job into an undocumented alternative.

Storage lifetimes matter especially on RunPod. Its documentation distinguishes temporary container storage, a Pod volume normally mounted at `/workspace`, and independently persistent network volumes. Container storage is cleared when the Pod stops; the ordinary volume survives stops but is deleted when the Pod is terminated. I therefore checkpoint expensive intermediate artifacts and receipts to storage whose lifecycle matches the job, and treat the local path as an execution detail rather than the artifact’s identity. A network volume still needs a publication and integrity policy; persistence alone does not establish that an interrupted file is complete. [RunPod storage documentation](https://docs.runpod.io/pods/storage/types).

Finally, my authority to render does not automatically authorize publication. The prepared R2 and Slack files are distinct outputs with separate destination metadata. I return them to the orchestrator only after validation and an atomic local promotion from temporary names. Whether the orchestrator uploads, posts or requests review follows WFDJ’s existing authorization policy. This keeps media processing reproducible and makes the agent’s actual decision visible: I certify a particular artifact against a particular profile, rather than claiming that a tool invocation guarantees musical quality or delivery suitability.

## 2. Exact API / CLI / File-Format Contracts & Pinned Version Behavior

My portable integration boundary is the executable argument vector, not a presumed stable C ABI. FFmpeg’s 7.0 release announcement documents removal of deprecated APIs, including the old channel-layout interface, and a more extensively threaded CLI pipeline. A wrapper compiled against FFmpeg libraries must therefore pin its headers and linked libraries separately. A subprocess wrapper still needs compatibility checks, but it avoids pretending that FFmpeg 6 and 7 are interchangeable shared-library implementations. I use the 6.1 and 7.1 source documentation for branch-specific behavior and the installed executable’s help for its actual option surface. [FFmpeg 7.0 release announcement](https://ffmpeg.org/).

An exact deployment pin includes the container digest, distribution package revision or source commit, executable hashes, configure flags, linked library identities and font hashes. The string “FFmpeg 7” is insufficient. FFmpeg and `ffprobe` must come from the same qualified build. I record `ffmpeg -version`, `ffmpeg -buildconf`, and `ffprobe -show_program_version -show_library_versions -of json`. I also record `sox --version`, the SoX package revision, and the loaded libass identity from package metadata or a caption-render startup log. A missing component is a failed preflight, not permission to install whatever version is currently available.

The upstream release page retrieved for this paper lists 6.1.7 and 7.1.6 in the requested release families. These are candidate baselines for WFDJ qualification, not verified WFDJ pins. Local examples were exercised on Debian’s `7.1.5-0+deb13u1`; no FFmpeg 6 executable, production worker, or local SoX executable was available for execution testing. That evidence boundary matters: source inspection, a local smoke test and a deployment certification are different claims. Patch updates require rerunning the relevant admission, metering and rendering fixtures before promotion. [Official release catalogue](https://ffmpeg.org/download.html).

I verify capabilities explicitly: `ffmpeg -filters`, `ffmpeg -encoders`, and `ffmpeg -h filter=NAME` must show the required filters and options. The baseline needs `ebur128`, `loudnorm`, `astats`, `silencedetect`, `drawtext`, `ass`, scaling and concatenation, plus the chosen audio and video encoders. `drawtext` changed substantially between 6.0 and 6.1, including HarfBuzz shaping dependencies; installing FreeType alone is not a reliable 6.1/7 build recipe. Fontconfig and FriBidi support are additional build choices. I pin them because text layout is part of output correctness. [FFmpeg 6.1 drawtext implementation](https://ffmpeg.org/doxygen/6.1/vf__drawtext_8c_source.html).

For process I/O, `ffprobe` JSON belongs on stdout and diagnostics on stderr. FFmpeg diagnostics, including `loudnorm` statistics, normally go to stderr. Progress uses a separate sink such as `-progress pipe:1`; it is a sequence of key/value records, not JSON. Media bytes, progress and measurements must never share an ambiguously parsed channel. I capture both pipes concurrently, bound retained logs, preserve the return status, and enforce a supervisor deadline. FFmpeg’s input and output option ordering is significant, so the wrapper assembles typed argument groups instead of concatenating command strings. [FFmpeg CLI contract](https://ffmpeg.org/ffmpeg.html).

The proposed WFDJ `video_prep` request is a versioned JSON object, with `schema="wfdj.video_prep/1"`, immutable asset references and hashes, integer `duration_ms`, rational `fps`, and named `audio_profile` and `render_profile` values. Each b-roll placement supplies `action_ms` in the source timeline, `drop_ms` in the output timeline, and output shot boundaries. Captions reference aligned word data and the converter version. Responses identify the two outputs, exact frame/sample counts, measured audio properties, hashes and validation results. Unknown schema versions fail before execution. This is a specification proposed here, not an assertion that a private CLI already implements those keys.

Files have separate roles. WAV/AIFF/FLAC are admitted source containers; float WAV is an optional processing intermediary; ASS and UTF-8 text are generated rendering inputs; MP4 is the proposed H.264/AAC delivery container. I retain the graph as UTF-8 text, hash it, and pass its contents as one `-filter_complex` argument. The older `-filter_complex_script` works in the checked 6.1/7.1 interfaces but is deprecated in 7.1; newer slash-prefixed file-loading syntax must not be assumed on 6.x. Generated paths and explicit stream maps make the serialized job reconstructible without introducing a shell as another API. [FFmpeg 7.1 option implementation](https://ffmpeg.org/doxygen/7.1/ffmpeg__opt_8c_source.html).

## 3. ffprobe JSON Lossless Validation & Duration Proof

I admit audio by decoded structure and verified header facts, not by filename extension. The required gate is WAV, AIFF or FLAC, at least 44,100 samples per second, one or two channels, and verified integer precision of at least 16 bits or the explicit `pcm_f32le` exception. “Lossless” here describes the present encoding; neither metadata nor decoding can prove that someone never transcoded an MP3 into the file. I preserve provenance separately and never repair a rejected low-resolution source merely by upsampling it or increasing its container width.

My initial probe examines all streams so that selecting `a:0` does not conceal an unexpected second audio stream. The following is an executable example with a trusted absolute input path; the process wrapper closes stdin and captures stdout separately:

```sh
ffprobe -v error -protocol_whitelist file \
  -format_whitelist wav,aiff,flac -show_error \
  -show_entries 'format=format_name,duration,size:stream=index,codec_type,codec_name,sample_fmt,sample_rate,channels,channel_layout,bits_per_sample,bits_per_raw_sample,duration_ts,time_base,duration' \
  -of json=string_validation=fail /job/input.flac
```

I require a successful exit, complete JSON, exactly one admitted audio stream, and an explicit policy for auxiliary streams such as cover art. Numeric strings become checked integers or finite decimals; absent fields, `N/A` and zero remain distinct states. I do not depend on key order or reject harmless additional keys. `string_validation=fail` rejects invalid UTF-8 in emitted strings, but it does not turn a selected-field probe into validation of every unrequested metadata tag. [ffprobe writer documentation](https://ffmpeg.org/ffprobe.html).

The precision decision is codec-aware. This proposed profile admits `flac`, `pcm_f32le`, and signed PCM names formed exactly as `pcm_s{16,24,32}{le,be}`, subject to valid container/codec combinations and verified precision. Other integer widths require a qualified extension; this is a supported-format limit beyond the minimum-depth rule. ADPCM, A-law and μ-law are excluded even when a name starts with `pcm_`. The float exception matches `pcm_f32le` exactly. Mono and stereo are accepted by channel count, with contradictory channel-layout metadata rejected or explicitly resolved before processing.

`sample_fmt` describes decoded storage, not source precision. A 24-bit PCM file commonly reports `s32`, while float WAV reports `flt`. For FLAC, `bits_per_sample` may be zero while `bits_per_raw_sample` correctly reports 24. I use positive raw precision when meaningful, the reviewed codec width where appropriate, and the container’s declared valid precision; contradictions fail closed. The FFmpeg sample-format definition explicitly lacks a native signed 24-bit storage type. [Sample-format contract](https://ffmpeg.org/doxygen/6.1/samplefmt_8h_source.html); [ffprobe field implementation](https://ffmpeg.org/doxygen/7.1/ffprobe_8c_source.html).

There is a concrete AIFF trap. The 7.1 demuxer can map a 12-bit COMM declaration to a 16-bit storage codec and expose the latter width. A local modified-header fixture reproduced that result. Therefore strict declared-depth validation requires a bounded COMM check, alongside WAV valid-bit and FLAC STREAMINFO checks where relevant. I reject malformed sizes and inconsistent declarations. JSON alone establishes less than the requested strict source-depth guarantee. [AIFF demuxer implementation](https://ffmpeg.org/doxygen/7.1/aiffdec_8c_source.html); [FLAC format specification](https://www.rfc-editor.org/rfc/rfc9639.html).

For duration, I calculate `duration_ts × time_base` using rational arithmetic when both fields exist, and compare it with the declared job bounds. Header duration can be estimated, so I also decode the complete stream and sum audio-frame `nb_samples`; duration is that sum divided by the constant sample rate, without dividing again by channels. This profile rejects midstream rate, channel or precision changes. `-count_frames` counts blocks, not samples. A streaming parser avoids retaining an unbounded `-show_frames` JSON document. Missing header duration can be resolved by decoding; it is never converted into a zero-length success. [AVStream duration semantics](https://ffmpeg.org/doxygen/7.1/structAVStream.html).

```sh
ffprobe -v error -select_streams a:0 -show_frames \
  -show_entries frame=nb_samples -of json /job/input.flac
```

```sh
ffmpeg -hide_banner -nostdin -v error -xerror \
  -err_detect crccheck+bitstream+buffer+explode \
  -protocol_whitelist file -i /job/input.flac \
  -map 0:a:0 -vn -sn -dn -f null -
```

This full decode is a separate corruption gate. An additional `astats` or decoded-sample check rejects float NaNs and infinities; the command alone does not. I apply explicit expected-duration tolerances and reject discrepancies rather than truncate or pad automatically. For FLAC archival verification, a separately pinned `flac -t` can additionally check the stored audio MD5; I do not attribute that guarantee to a generic FFmpeg null decode. [FFmpeg error-detection options](https://ffmpeg.org/ffmpeg-formats.html); [official FLAC test mode](https://xiph.org/flac/documentation_tools_flac.html).

The admission receipt records each predicate and its evidence independently. An unknown precision, missing duration, decoder failure and unsupported channel count are different outcomes, so downstream automation can request the correct replacement instead of reporting a generic invalid file.

## 4. Critical Parameters, Defaults & Tuning Knobs

I keep three categories separate: the user’s fixed acceptance requirements, upstream defaults, and WFDJ profile values proposed in this paper. This prevents a common orchestration mistake in which an omitted option silently becomes a product requirement. Source admission remains at least 44.1 kHz, at least 16 verified integer bits or `pcm_f32le`, and mono or stereo. A 48 kHz processing rate, a loudness target, a frame rate and an encoder preset are downstream choices. They must be recorded, and they must not retroactively make an inadmissible source acceptable.

The following table is a proposed starting profile. Values in the upstream column describe the documented filter behavior; the WFDJ column is an explicit engineering choice requiring adoption by the project owner. In particular, this paper does not establish a platform-mandated LUFS value or a Slack upload limit.

| Parameter | Upstream behavior/default | Proposed WFDJ profile |
|---|---|---|
| `loudnorm I` | −24 LUFS; range −70 to −5 | −14 LUFS for a social derivative |
| `loudnorm TP` | −2 dBTP; range −9 to 0 | −1.5 dBTP target; final decoded ceiling −1.0 |
| `loudnorm LRA` | 7 LU; range 1 to 50 | 11 LU, if dynamic normalization is authorized |
| `linear`, `dual_mono` | true, false | Explicit values; verify actual normalization mode |
| `ebur128 peak` | Peak measurement disabled | `true` for acceptance scans |
| `astats reset` | 0: cumulative | 0 for whole-file quality checks |
| `silencedetect noise`, duration | −60 dB, 2 seconds | −50 dB, 0.25 seconds as review flags |
| Video rate | Input/output dependent | Rational 30/1, constant frame rate |
| R2 / preview raster | No WFDJ-specific default | 1080×1920 / 720×1280, square pixels |

The loudness values come from the versioned implementation, while silence and measurement options have their own contracts. I preserve units: LUFS measures loudness, LU expresses loudness differences or range, dBTP expresses true peak, and a silence threshold expressed in dB is not a LUFS target. [FFmpeg 7.1 loudnorm options](https://ffmpeg.org/doxygen/7.1/af__loudnorm_8c_source.html); [astats implementation](https://ffmpeg.org/doxygen/7.1/af__astats_8c_source.html); [silencedetect implementation](https://ffmpeg.org/doxygen/7.1/af__silencedetect_8c_source.html).

I propose a loudness acceptance tolerance of ±0.3 LU around the selected integrated target for qualifying content, with the final decoded true peak no higher than −1.0 dBTP. Those are project policy values, not FFmpeg guarantees. The extra half-decibel between processing target and delivery ceiling is a margin to test, not a promise that every AAC encode remains compliant. A failed final meter triggers a bounded re-render from the pre-encode source. I never keep re-encoding an already lossy derivative until it happens to pass.

Duration controls are equally explicit. A job supplies minimum and maximum source duration, expected edit duration, and its permitted discrepancy. For an uncompressed staging artifact I compare integer sample counts where possible; for video I compare expected frames and timeline endpoints. At 30 fps, five seconds means 150 frames. Encoded audio may carry codec padding and container timing information, so an MP4’s displayed duration alone cannot establish sample alignment. My delivery validator examines decoded media and timestamps under a documented tolerance, rather than forcing every duration field to have identical decimal text.

For the proposed CPU video profile, I select H.264 through `libx264`, `yuv420p`, AAC audio at 48 kHz, and MP4 with `+faststart`. Starting quality settings are CRF 18 with `medium` for R2, and CRF 24 with `veryfast` for the preview, using 192 kb/s and 128 kb/s audio respectively. These are illustrative tradeoffs, not universal quality settings. CRF does not impose a file-size ceiling. If a destination has a known byte budget, I calculate a bitrate allocation from duration and audio overhead or use a separately tested constrained-rate profile. [FFmpeg encoder documentation](https://ffmpeg.org/ffmpeg-codecs.html); [MP4 muxer options](https://ffmpeg.org/ffmpeg-formats.html).

Concurrency is another tuning parameter. I cap simultaneous jobs and independently budget decoder, filter and encoder threads so a RunPod worker and `ttt-ci` do not oversubscribe the same CPUs. Faster presets trade compression efficiency for throughput; they do not resolve a memory leak or a broken timeline. Every permitted adjustment creates a new profile identifier, preserving which job used which settings. I compare quality and timing receipts across both lanes before treating a faster configuration as equivalent. Defaults are convenient during exploration; an autonomous production render must have a complete, reviewable configuration.

## 5. Audio Metering & Two-Pass Loudness Normalization

I measure the exact audio that the listener will receive. Editing, channel conversion, resampling and fades happen before the normalization analysis, and both normalization passes consume the same immutable prepared PCM. I retain a separate measurement of the original master because a short video excerpt can have a different integrated loudness from the complete track. A profile determines whether I merely report loudness, apply constant gain, or permit dynamic normalization. I do not automatically normalize an approved musical master simply because FFmpeg exposes a convenient filter.

In `ebur128`, momentary loudness uses a 400 ms window, short-term loudness uses three seconds, and integrated loudness represents the evaluated program with gating. Metadata mode reports in 100 ms frames; that cadence does not redefine the short-term window. I keep the integrated result, the short-term timeline and true peak as separate quantities. Averaging LUFS observations is not an integrated-loudness calculation. I explicitly request `peak=true`; changing the meter’s visualization target does not normalize the audio. For mono, the option is `dualmono`, whereas `loudnorm` spells its counterpart `dual_mono`. [FFmpeg filter documentation](https://ffmpeg.org/ffmpeg-filters.html#ebur128).

```sh
ffmpeg -nostdin -hide_banner -nostats -loglevel info \
  -i prepared.wav -map 0:a:0 \
  -af 'ebur128=peak=true:metadata=1,ametadata=mode=print:file=r128.txt' \
  -f null - 2>r128.log
```

The metadata file is text, not JSON. In the inspected 7.1 implementation, `lavfi.r128.true_peak` is linear amplitude; convert positive values using `20*log10(p)` to obtain decibels. Zero does not mean zero dBTP. Peak metadata is cumulative and rounded, so I retain its reporting precision and avoid claiming arbitrary numerical accuracy at a threshold. A peak-early, silence-late fixture checks that the final result still remembers the earlier maximum. [FFmpeg 7.1 EBU meter implementation](https://ffmpeg.org/doxygen/7.1/f__ebur128_8c_source.html).

For the illustrative social profile, my first pass is:

```sh
ffmpeg -nostdin -hide_banner -nostats -loglevel info \
  -i prepared.wav -map 0:a:0 \
  -af 'loudnorm=I=-14:LRA=11:TP=-1.5:dual_mono=false:print_format=json' \
  -f null - 2>pass1.log
```

I parse the single expected filter JSON object from stderr, even when ordinary log text follows it. I require the process to finish successfully, reject duplicate or incomplete result objects, and validate every numeric string before constructing another filter. Silence can produce `"-inf"` or `"inf"` while the process exits successfully; those measurements are an explicit non-normalizable case, not valid pass-two parameters. The wrapper stores the unmodified log together with typed measurements and the prepared-file hash. [FFmpeg 7.1 loudnorm implementation](https://ffmpeg.org/doxygen/7.1/af__loudnorm_8c_source.html).

| Pass-one JSON | Pass-two option |
|---|---|
| `input_i` | `measured_I` |
| `input_lra` | `measured_LRA` |
| `input_tp` | `measured_TP` |
| `input_thresh` | `measured_thresh` |
| `target_offset` | `offset` |

My wrapper serializes the validated values into this template; braces identify substitutions and are not literal FFmpeg syntax. These are two filter invocations, not video encoder `-pass` settings. [The filter author's engineering explanation](https://k.ylo.ph/2016/04/04/loudnorm.html) documents the measurement-to-second-pass workflow.

```text
loudnorm=I=-14:LRA=11:TP=-1.5:measured_I={input_i}:measured_LRA={input_lra}:measured_TP={input_tp}:measured_thresh={input_thresh}:offset={target_offset}:linear=true:dual_mono=false:print_format=json
```

Pass two uses the same input and maps the same stream, with that filter and output options `-ar 48000 -c:a pcm_f32le normalized.wav`. Dynamic mode can negotiate 192 kHz internally, so the output rate is explicit. I check the reported `normalization_type`: `linear=true` is a request conditioned on the measurements, target range and peak feasibility. The 6.1/7.1 implementation also treats some measurement values, including zero measured LRA, as sentinels that prevent linear selection. I never change zero to a fabricated positive value merely to force the desired mode. [FFmpeg 6.1 loudnorm implementation](https://ffmpeg.org/doxygen/6.1/af__loudnorm_8c_source.html).

If dynamic processing is forbidden, fallback is a failed profile decision. The deterministic alternatives are an authorized constant-gain result within the peak ceiling or a mastering revision; neither is silently substituted. If dynamic processing is allowed, I retain its mode in the receipt so later comparisons explain why transients changed. I measure the normalized file afresh and then decode and meter each AAC delivery output. Both postconditions matter because the final encoded derivative is the published artifact. The two-pass procedure is complete only when measured output, expected duration and authorized processing mode all agree; a pass-one estimate is never the delivery certificate.

For excerpts shorter than a complete short-term window, I mark the initial measurements accordingly instead of presenting them as fully populated three-second observations. I also keep channel interpretation constant across analysis and delivery. Duplicating mono into stereo after metering changes what is being evaluated; if the delivery layout changes, preparation and both passes must be repeated against that layout.

## 6. SoX Preparation, Sample Statistics & Silence Analysis

I use SoX for deliberate sample-rate conversion and boundary shaping before loudness normalization. Its role is tightly specified: the accepted source enters with known rate, channels, duration and headroom; the prepared output leaves with a declared sample rate, sample count and fade schedule. Resampling does not improve the historical resolution of an inadmissible source. I also keep the unfaded original because a technically smooth edit can still remove an intended transient, pickup or reverb tail. Those are editorial decisions that a utility cannot infer from the file header.

For a validated, exactly thirty-second input, this proposed preparation command writes a float WAV:

```sh
sox -R -D -V2 /job/input.wav \
  -e floating-point -b 32 /job/prepared.wav \
  rate -v 48000 fade t 0.010 30.000 0.050
```

`rate -v` requests very high quality; the rate effect’s default quality is high and its default phase response is linear. `fade t` explicitly selects linear fades; the normal fade shape is logarithmic. The example’s fade-out ends at 30 seconds, rather than starting there. `-R` controls applicable repeatability settings, and `-D` disables automatic dither. I use the `rate` effect for conversion rather than overriding input interpretation with a misplaced `-r`. [Upstream SoX manual distributed by Debian](https://manpages.debian.org/bookworm/sox/sox.1.en.html).

The numerical times are examples, not a general command to paste onto any track. I derive the stop position from the verified timeline and check the resulting sample count. A fade stop earlier than the intended endpoint can truncate material. For non-integer durations I retain a rational sample-based schedule in the job and generate a sufficiently precise command representation. I then validate the output rather than assuming decimal formatting preserved the endpoint. If the edit requires exact sample ownership at a splice, the wrapper’s fixtures must prove that the selected effect chain meets that requirement at each supported sample rate.

Float output does not guarantee unlimited internal headroom. The libsox interface describes signed 32-bit integer sample buffers, so I do not route samples above full scale through SoX on the assumption that a float filename preserves them. I measure and, only under an approved policy, attenuate beforehand; clipping warnings fail preparation. For an integer deliverable, quantization and explicitly chosen dither belong at the final relevant conversion, rather than being repeatedly applied to intermediate files. The float intermediary avoids unnecessary integer-format boundaries but does not remove the need to inspect the processing path. [libsox sample representation](https://manpages.debian.org/bookworm/libsox-dev/libsox.3.en.html).

I supplement loudness measurements with sample statistics and silence intervals. These independent scans are shown separately to keep their receipts easy to interpret:

```sh
ffmpeg -nostdin -hide_banner -nostats -loglevel info \
  -i prepared.wav -map 0:a:0 \
  -af 'astats=metadata=1:reset=0,ametadata=mode=print:file=astats.txt' \
  -f null - 2>astats.log

ffmpeg -nostdin -hide_banner -nostats -loglevel info \
  -i prepared.wav -map 0:a:0 \
  -af 'silencedetect=n=-50dB:d=0.25:mono=1' \
  -f null - 2>silence.log
```

`astats` separates channel statistics from `Overall`. I inspect DC offset, peak and RMS levels, flatness, sample counts, and float NaN/Inf counts where available. Its `reset` interval is measured in audio frames, not seconds; `reset=1` is therefore not a one-second meter. A peak count alone does not prove clipping, and a measured effective bit depth does not establish source provenance. I record missing metrics explicitly rather than interpreting them as healthy zeros. [FFmpeg astats source](https://ffmpeg.org/doxygen/7.1/af__astats_8c_source.html).

With `silencedetect`, the proposed threshold flags intervals for review; it does not authorize their deletion. `mono=1` detects each channel independently. The inspected implementation logs zero-based channels but uses one-based suffixes in channel metadata. Silence reaching EOF is finalized in the log during teardown; a metadata consumer must close a still-open interval using the verified decoded endpoint. [FFmpeg silencedetect source](https://ffmpeg.org/doxygen/7.1/af__silencedetect_8c_source.html).

I compare these results with the edit schedule. An intended breakdown can be quiet, while one silent stereo channel may indicate a routing fault. Silence at the beginning can be approved pre-roll, while an unexpected ending gap may reveal a failed concat. The acceptance rule therefore combines measurements with declared intent. I reject nonfinite samples, investigate unexpected channel asymmetry, and preserve flagged intervals with their timestamps. This gives the orchestrator a deterministic technical finding while keeping musical interpretation attached to the approved arrangement.

SoX changes the prepared artifact’s hash even when the audible difference is small. I attach its exact effect sequence to that derivative, invalidate any earlier normalization measurements, and let both workers consume the same resulting PCM when comparing their video outputs. This avoids attributing an upstream audio difference to the video encoder.

FFmpeg’s optional `soxr` resampling engine is a separate integration from the `sox` executable. A build with libsoxr does not prove that the SoX command is installed or reproduce an arbitrary SoX effect chain. I qualify either path independently. [FFmpeg resampler documentation](https://ffmpeg.org/ffmpeg-resampler.html).

## 7. video_prep: Drop-Aligned Cuts & Dual-Resolution Filtergraphs

I define `action_ms` as the source-video action time after normalizing its first displayed frame to time zero. `drop_ms` is the desired action time on the finished music timeline; the shot’s entry time is a third coordinate. These are proposed WFDJ application fields, not FFmpeg options. If an editor means “cut into the shot exactly on the drop,” shot entry equals drop time and the source in-point equals action time. If the shot includes pre-roll, I must offset the in-point to retain that lead-in.

I quantize the source action, output drop and shot boundaries onto the same rational frame grid. For the proposed 30 fps profile, nearest-frame, half-up quantization is `q(t)=floor(30*t/1000+0.5)`. With action frame `A`, drop frame `D` and shot entry frame `B`, the source in-point is `S=A-(D-B)`. A shot ending at output frame `E` needs `E-B` frames from the source. I require `S>=0`, sufficient remaining frames, and the action inside the shot. Clamping a negative in-point would change the alignment and is therefore a rejected edit, not recovery.

For example, a source action at 1,500 ms gives `A=45`. A shot entering at 2,000 ms and ending at 5,000 ms has `B=60`, `E=150`. Aligning its action to a 3,000 ms drop gives `D=90`, so I trim source frames `[15,105)`. The action then occurs thirty frames into the shot, at output frame ninety. Each conversion’s nearest-grid error is bounded by half a frame, approximately 16.7 ms at 30 fps; annotations may have additional uncertainty. I retain the original times and quantized decisions so apparent sync differences can be explained.

The complete graph below assumes two prevalidated square-pixel, SDR video inputs with normalized orientation, plus a continuous five-second audio bed. It uses zero-based frame indices after `fps=30`; `end_frame` is exclusive. I reset timestamps around trimming and give concat compatible geometry. I do not use packet-copy seeking to claim frame-exact cuts. [FFmpeg trim source](https://ffmpeg.org/doxygen/7.1/trim_8c_source.html); [fps source](https://ffmpeg.org/doxygen/7.1/vf__fps_8c_source.html); [concat source](https://ffmpeg.org/doxygen/7.1/avf__concat_8c_source.html).

```text
[0:v]setpts=PTS-STARTPTS,fps=30,trim=end_frame=60,setpts=PTS-STARTPTS,scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,setsar=1[v0];
[1:v]setpts=PTS-STARTPTS,fps=30,trim=start_frame=15:end_frame=105,setpts=PTS-STARTPTS,scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,setsar=1[v1];
[v0][v1]concat=n=2:v=1:a=0,setpts=N/(30*TB)[cut];
[cut]drawtext=fontfile=fonts/Caption.ttf:textfile=title.txt:expansion=none:fontsize=48:fontcolor=white:x=90:y=300,ass=filename=captions.ass:fontsdir=fonts,format=yuv420p,split=2[vm][small];
[small]scale=720:1280:flags=lanczos,setsar=1[vp];
[2:a]atrim=duration=5,asetpts=PTS-STARTPTS,asplit=2[am][ap]
```

The working directory is the trusted job directory. It contains the generated title, ASS file and approved font. Saving this as `video.ffgraph` allows the following verified compatibility-style invocation; a production argv wrapper can instead pass the file contents as one `-filter_complex` value:

```sh
ffmpeg -hide_banner -nostdin -nostats -n \
  -i shot0.mp4 -i shot1.mp4 -i delivery.wav \
  -filter_complex_script video.ffgraph \
  -map '[vm]' -map '[am]' -c:v libx264 -crf 18 -preset medium \
  -r 30 -fps_mode cfr -c:a aac -b:a 192k -ar 48000 \
  -t 5 -movflags +faststart r2.tmp.mp4 \
  -map '[vp]' -map '[ap]' -c:v libx264 -crf 24 -preset veryfast \
  -r 30 -fps_mode cfr -c:a aac -b:a 128k -ar 48000 \
  -t 5 -movflags +faststart slack.tmp.mp4
```

I deliberately select only the approved music bed, excluding b-roll microphone tracks. I render captions at master resolution before splitting, so the preview inherits the same placement and animation. Center cropping is merely this example’s composition rule; an approved focal-point crop may replace it without changing timing. I reject non-square-pixel or HDR sources until an explicit normalization stage resolves their geometry or color treatment. Merely assigning square-pixel or color tags is not the corresponding content transformation.

The output validator expects two streams per file, H.264 video, AAC audio, square pixels, the specified raster, constant 30 fps and 150 video frames. It checks the audio timeline independently rather than hiding a short stream behind `-shortest`. I inspect transition frames around the shot boundary and action, and the final captioned frames at both sizes. The local synthetic test confirmed a 150-frame result with the expected transition positions; that supports this construction method but does not certify arbitrary b-roll or either production deployment. Every new asset must still satisfy duration, orientation, layout and content checks.

The explicit output `-r 30` is essential here: `-fps_mode cfr` selects a synchronization policy but does not itself declare thirty frames per second. During verification, omitting the output rate allowed this concat graph to encode at 25 fps and produce 125 frames. That failure was playable and visually plausible, which is precisely why I validate the frame contract. For variable-rate source material, I annotate or verify the action against the normalized frame sequence, since frame duplication or removal can affect the closest visible action frame. A different output rate requires recomputing every frame index from the original timing metadata.

## 8. Safe Text, WhisperX Timing & libass Kinetic Captions

I treat static titles and kinetic captions as different data contracts. A title is UTF-8 text placed by a trusted `drawtext` template. A kinetic caption is a generated ASS program whose timing and override tags come from an allowlisted serializer. Both carry untrusted human text, but only the template may introduce rendering instructions. This distinction prevents a transcription fragment containing braces, backslashes or percent expressions from becoming executable filter or subtitle syntax. I preserve the original text separately whenever the serializer must reject or replace unsupported control characters.

For static text, my baseline is `drawtext=fontfile=fonts/Caption.ttf:textfile=title.txt:expansion=none:fontsize=48:fontcolor=white:x=90:y=300`. The title bytes do not enter the filter expression, and disabled expansion keeps strings such as `%{pts}` literal. Paths still pass through FFmpeg’s parser, so generated safe filenames remain necessary. The normal expansion mode is not equivalent to literal text. A local fixture containing an apostrophe, brackets, commas, a semicolon and `%{pts}` rendered successfully using this pattern. [FFmpeg drawtext implementation](https://ffmpeg.org/doxygen/6.1/vf__drawtext_8c_source.html).

“WhisperX ASS” must be interpreted carefully. The upstream README says native ASS output was removed in v3; the current writer path does not establish an `--output_format ass` contract. I therefore specify a WFDJ-owned adapter from aligned word results to ASS and pin that adapter alongside the WhisperX release or commit. The adapter validates finite start/end times, ordering and text, handles words without timestamps through an explicit fallback policy, and records alignment uncertainty. Missing timings never become invented precise word boundaries. [Official WhisperX repository](https://github.com/m-bain/whisperX); [writer implementation](https://github.com/m-bain/whisperX/blob/main/whisperx/utils.py).

My ASS document declares `ScriptType: v4.00+`, `PlayResX: 1080`, `PlayResY: 1920`, matching `LayoutResX/Y`, `ScaledBorderAndShadow: yes`, and `WrapStyle: 2`. I set `YCbCr Matrix` to match the qualified video color profile. The document also supplies complete `[V4+ Styles]` and `[Events]` sections with matching `Format` declarations. The style names the actual internal font family, not its filename. I generate explicit `\N` line breaks after measuring layout. This makes the coordinate system and wrapping reviewable across both sizes. The font directory adds available fonts; it does not prohibit system fallback. [libass ASS authoring guide](https://github.com/libass/libass/wiki/ASS-File-Format-Guide).

ASS dialogue timestamps use centiseconds. Karaoke `\k` durations also use centiseconds, while `\t` animation times are milliseconds relative to the dialogue event. WhisperX timestamps are seconds and WFDJ action fields are milliseconds. I convert using explicit rounding rules and account for gaps between words; concatenating only word durations can move later highlights early. For a short centered scale animation, the generated text field can contain:

```text
{\an5\pos(510,800)\fscx90\fscy90\t(0,120,\fscx100\fscy100)}DROP
```

That fragment assumes a valid event and style; it is not a complete ASS file. I whitelist the tags my template can emit, reject transcript attempts to inject override blocks, and cap event count, text length and animation complexity. If the music excerpt begins later than the aligned source, the adapter shifts and clips events against the excerpt timeline before serialization. [Aegisub’s authoritative override-tag reference](https://aegisub.org/docs/latest/ass_tags/).

The safe-zone contract is `x=90,y=300,w=840,h=1000` on the 1080×1920 canvas: right edge 930, bottom edge 1300, center `(510,800)`. It is not centered horizontally on the full frame. Corresponding left and right margins are 90 and 150 pixels. A QA-only overlay is `drawbox=x=90:y=300:w=840:h=1000:color=yellow:t=2`. The rectangle does not constrain text automatically. I test actual glyph, outline and shadow bounds at maximum animation scale, and reject overflowing layouts instead of assuming an anchor point proves containment.

Scaling the completed frame to 720×1280 multiplies coordinates by two-thirds: the logical box becomes `(60,200,560,666⅔)`. An integer containment mask rounds its right and bottom edges inward; a diagnostic outline may round outward if labeled accordingly. I keep this as WFDJ’s supplied composition rule, without claiming it matches every client’s current UI overlays. For rendering I use `ass=filename=captions.ass:fontsdir=fonts`. The 7.1 `ass` option table does not include `force_style`, `charenc` or `wrap_unicode`; those belong to `subtitles`. Styling belongs in the generated ASS document. [FFmpeg libass filter integration](https://ffmpeg.org/doxygen/7.1/vf__subtitles_8c_source.html).

My caption receipt includes the font hashes, converter version, event count and maximum measured bounds. A successful ASS parse is only structural evidence. I still verify the first visible caption, an animation peak and the last event in rendered frames, because missing glyphs and an incorrect timeline can survive parsing.

## 9. Known Bugs, Linux/Headless Gotchas & Limits

I distinguish upstream defects from invalid configuration and unsupported assumptions. The libass release record identifies a Fontconfig font-width selection regression in 0.17.2, fixed in 0.17.3. Its 0.17.5 release fixes out-of-bounds behavior in line wrapping and negative Matroska ReadOrder handling, as well as fade/alpha rendering issues. I therefore qualify 0.17.5 or a package with the relevant backports, rather than treating any `0.17.x` binary as equivalent. The exact linked library and patch record belong in the manifest. These are documented bugs; missing fonts or an incorrect safe rectangle are different failure classes. [Official libass release notes](https://github.com/libass/libass/releases).

SoX also requires package-level provenance. Upstream issue 360 documents malformed-input failures involving a `rate_init` assertion and an AIFF-writer floating-point exception. Later discussion distinguishes upstream behavior from patched distribution behavior. Debian’s security tracker records its own fix status for CVE-2022-31651. A displayed SoX version of 14.4.2 therefore does not identify the complete patch set. I inspect the actual package revision and retain admission limits before conversion; I do not infer that every vendor’s build shares Debian’s fixes. [Upstream SoX issue 360](https://sourceforge.net/p/sox/bugs/360/); [Debian’s package-specific advisory](https://security-tracker.debian.org/tracker/CVE-2022-31651).

Version drift affects documentation as well as binaries. Current FFmpeg filter documentation can describe options introduced after the requested families. For example, the inspected 7.1 source and local 7.1.5 help do not provide `loudnorm`’s newer `stats_file` interface. I use the supported stderr JSON path. Similarly, I do not pass `subtitles`-only options to `ass`, assume the 6.0 drawtext build recipe works unchanged on 6.1, or regard a deprecation warning as proof of failure. The worker’s help output, matched version source and regression fixture jointly define compatibility. [Versioned loudnorm option table](https://ffmpeg.org/doxygen/7.1/af__loudnorm_8c_source.html).

For headless rendering, I provision the libraries and fonts rather than a desktop session. The CPU graph does not need an X display or an audio playback device. Font fallback is particularly dangerous because it may produce a successful encode with different line breaks or missing glyphs. I pin a Fontconfig configuration and font set, inspect the selected faces, and compare representative frames. Using a file-processing SoX command avoids accidentally invoking `play` and discovering that a worker has no ALSA or PulseAudio output. The required artifact is an encoded file, so device access is outside this profile.

On a GPU lane, hardware decoding and software caption filters need an explicit memory-format boundary. NVIDIA’s integration guide demonstrates downloading hardware frames with `hwdownload` and an appropriate host format. I do not append a CPU caption graph to CUDA frames and assume automatic compatibility. A software decode/encode fallback is allowed only when the job profile explicitly permits it, and its changed execution identity is recorded. GPU availability, codec support and driver compatibility are separate checks. [NVIDIA’s FFmpeg integration guide](https://docs.nvidia.com/video-technologies/video-codec-sdk/13.0/ffmpeg-with-nvidia-gpu/index.html).

Shell safety has three layers: argument construction, filtergraph grammar and the program’s own file syntax. I use argv with `shell=False`; shell quote characters are not included in individual argument values. This removes shell expansion, but colons, commas, semicolons, brackets, quotes and backslashes still have filter-specific meanings. Writing a graph file removes one escaping layer, not all of them. I stage generated filenames and keep title bytes in `textfile`. I never use `eval`, interpolated command substitution, or unquoted user paths to construct media commands. [FFmpeg quoting and escaping rules](https://ffmpeg.org/ffmpeg-utils.html).

SoX recognizes an input beginning with `|program` as a command pipeline even without a shell wrapper. I therefore accept only controlled local paths, clear `SOX_OPTS`, and avoid interactive overwrite prompts. FFmpeg gets `-nostdin`; `ffprobe` does not support that flag on the tested build, so its wrapper supplies a closed stdin. Both processes still need deadlines and bounded logs. Finally, I claim reproducible acceptance metrics and layouts only within the qualified profile; byte-identical results across different processors, libraries, fonts and encoders require separate evidence. [SoX special filenames and environment](https://manpages.debian.org/bookworm/sox/sox.1.en.html); [FFmpeg stdin control](https://ffmpeg.org/ffmpeg.html).

## 10. Failure Modes, Error Signatures & Deterministic Recovery Playbook

I classify a failed job using evidence from the process, its inputs and its postconditions. The proposed `WFDJ-MEDIA-*` labels below belong to this paper; they are not upstream error codes. Log fragments are diagnostic clues whose surrounding text can vary by build. I never use a single stderr substring as the complete acceptance rule. A tool may exit successfully with unusable measurements, omitted captions or a wrong frame rate, and a signal termination may say little about its cause without supervisor evidence.

| Proposed class | Evidence or signature | Deterministic response |
|---|---|---|
| `PIN` | Manifest or required capability differs | Restore the qualified image; stop before decoding |
| `SOURCE` | Probe/decode failure, invalid fields or inconsistent duration | Quarantine exact input; replace it or use an authorized repair path |
| `INVOCATION` | `Option not found` after `ffprobe -nostdin` | Remove that unsupported flag; close stdin in the wrapper |
| `TEXT` | `Stray % near`, malformed graph, or missing glyphs | Regenerate from the approved template and pinned fonts |
| `METER` | `input_i=-inf`, nonfinite offset, or invalid measured option | Handle silence/nonfinite input; do not run pass two blindly |
| `MODE` | Unexpected `normalization_type=dynamic` | Enforce the authorized gain/dynamics policy |
| `TIMELINE` | Wrong frame count, cut position or caption interval | Recompute from the immutable timing map and explicit output rate |
| `RESOURCE` | Deadline, signal, memory evidence or exhausted disk | Preserve receipts; reschedule once under a permitted resource profile |

The text-expansion fragments are source-verified, and the `ffprobe -nostdin` and silent-normalization cases were reproduced locally. An example pass-two error from nonfinite measurements is `Value -inf for parameter 'measured_I' out of range`. I preserve the full log because the same high-level class can arise from several underlying inputs. The response to a configuration error is a specific corrected invocation, not a retry that removes a required filter. [Drawtext error paths](https://ffmpeg.org/doxygen/6.1/vf__drawtext_8c_source.html); [loudnorm option validation](https://ffmpeg.org/doxygen/7.1/af__loudnorm_8c_source.html).

**First, freeze the evidence.** I record argv, environment allowlist, working-directory identity, input hashes, graph and caption hashes, versions, stdout, stderr, return status, termination signal and supervisor reason. I retain temporary artifacts as failed evidence when useful, but they never occupy an accepted destination name. A shell-style status such as 137 does not by itself prove out-of-memory; I require the worker’s termination or resource evidence before choosing a larger-memory retry. Secret-bearing values are excluded from routine receipts.

**Second, choose one class-specific action.** Invalid source properties are not transient and receive no identical retry. A missing font is repaired by restoring the approved font artifact, not choosing an arbitrary substitute. A malformed title graph is regenerated using `textfile` and disabled expansion. A genuine resource failure may receive one retry on a preauthorized larger allocation with unchanged media and timing. If a change alters the requested loudness, composition, duration or processing mode, it becomes a new job decision rather than a hidden recovery step.

**Third, restart from the last verified boundary.** I recompute only the affected downstream stages. If SoX output changes, its old metering receipt is invalid. If caption text changes, the audio receipt can remain valid but all affected video frames must be re-rendered. If encoder settings change, I revalidate the encoded outputs, including decoded audio peaks. Cache keys therefore include input content, toolchain, processing profile and generated sidecars. A filename or job number alone is not sufficient evidence that a cached artifact matches the request.

**Fourth, prove the postconditions.** For admitted audio I require the allowed container/codec, declared precision, constant rate, channels, complete decode, finite samples and duration. For each video I verify raster, codecs, pixel aspect ratio, rate, frame count, timestamps, audio duration, loudness and peak ceiling. Semantic fixtures check the action frame, safe-zone containment, glyph appearance and caption timing. I account for measurement precision at thresholds and preserve ambiguous findings for review rather than rounding them into a pass.

**Fifth, promote and return the receipt.** I close and validate the temporary outputs, calculate hashes, and atomically rename them within the same filesystem before handing their identities to the publishing orchestrator. A storage or upload failure retries the transfer of the already verified artifact; it does not trigger an unnecessary re-encode. The completed receipt distinguishes documented behavior, local fixture evidence and deployment validation still owed by `ttt-ci` and RunPod. My recovery process ends with the requested artifact satisfying its contract, or a precise failed predicate that explains what must change before processing can continue.