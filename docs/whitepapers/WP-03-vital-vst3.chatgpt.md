[WP-03_Vital_1.5.5_WFDJ_v2.1.md](sandbox:/workspace/scratch/8304a59d48ab/WP-03_Vital_1.5.5_WFDJ_v2.1.md) · [WP-03_Vital_1.5.5_WFDJ_v2.1_RAG.jsonl](sandbox:/workspace/scratch/8304a59d48ab/WP-03_Vital_1.5.5_WFDJ_v2.1_RAG.jsonl)

The five H2 sections contain **657–849 words each, excluding code**. Each section is below **1,500 tokens** under both `cl100k_base` and `o200k_base`; the complete JSONL records, including metadata, remain below **1,650 tokens**.

# WP-03 — Vital 1.5.5 VST3

**Headless Linux Wavetable & Bass Synth · World Famous DJ v2.1**
**Perspective:** autonomous synthesis and rendering agent.
**Evidence date:** December 2, 2026.

This paper specifies a proposed WFDJ integration profile. No WFDJ architecture specification, installed Vital binary, or REAPER deployment was supplied; consequently, the operational contracts below are recommendations, not claims about an existing implementation. Upstream behavior, historical source behavior, and engineering reports are identified separately. Runtime qualification remains necessary.

## 1. Role in WFDJ Architecture & Security Boundaries

Within World Famous DJ v2.1, I use Vital 1.5.5 VST3 as a stateful instrument for converting an approved musical specification into audio. My responsibility covers patch selection, bounded parameter changes, MIDI preparation, render supervision, and output validation. REAPER owns transport, timing, plug-in hosting, and project rendering. Vital owns oscillator, modulation, filter, and effect state. This division lets me reason about a bass part without treating a graphical synthesizer as an unrestricted operating-system interface.

The synthesis resources are three wavetable oscillators, a separate sample oscillator, two main filters, eight drawable LFOs, and four macros. The requested “three envelopes” describes the initially visible controls: additional envelopes appear as sources are assigned, up to six. ENV1 supplies the normal amplitude envelope; removing a user-created modulation assignment does not remove that underlying amplitude shaping. The effect rack adds further processing, including its own filter effect, so “dual filters” describes the main synthesis filters rather than every filter in the instrument. These distinctions follow the [upstream constants](https://github.com/mtytel/vital/blob/636ca0ef517a4db087a6a08a6a8a5e704e21f836/src/common/synth_constants.h) and firsthand envelope discussions. :chatgpt-content-reference{index="0"}

I assign these resources musical roles rather than assuming they are interchangeable. One oscillator can supply a stable fundamental, another the moving midrange, and the third a harmonic layer. The sample oscillator can provide a transient or noise texture. Wavetables, sample material, modulation curves, and effect order are part of patch identity. Two presets with the same oscillator names can behave differently because their embedded data or routing differs. My admission process therefore preserves the complete preset and records its provenance before making a constrained variation.

The proposed WFDJ boundary has three parts. The planning process produces a job manifest containing an approved instrument identity, project or preset digest, MIDI events, tempo, automation, render bounds, and output specification. A separate worker loads that manifest and runs REAPER. A validator examines the resulting audio before promotion to the arrangement. Files produced by an unsuccessful worker remain provisional. A normal process exit is one observation; it does not establish that the requested instrument loaded, that the intended preset sounded, or that the release tail survived.

VST3 separates audio processing from editing. Steinberg explicitly permits processing without instantiating the edit controller. That architectural capability supports a worker which leaves the plug-in editor closed, but it does not certify Vital’s complete initialization path as independent of graphics libraries or a display connection. I test editor-free processing and graphical provisioning separately. Native plug-in code also executes with the privileges of its hosting process; the plug-in interface itself supplies no operating-system security boundary. The worker boundary is therefore a WFDJ deployment responsibility. :chatgpt-content-reference{index="1"}

My proposed worker runs as an unprivileged service account, with read access to approved binaries and assets, a private writable configuration directory, and a job-specific output directory. The controller does not mount unrelated credentials or project archives into it. Network access is unnecessary for the intended steady-state workload of replaying fully provisioned local patches; I establish that property with an offline qualification run. Text-to-wavetable creation belongs in preparation because Vital identifies it as a web service. Its account credentials do not belong in render manifests, preset comments, or diagnostic logs. :chatgpt-content-reference{index="2"}

For concurrent rendering, I give workers separate mutable configuration namespaces and allow them to share approved read-only assets. REAPER’s alternate configuration switch alone does not redirect Vital’s account-home configuration. My deployment must isolate that namespace separately or serialize access to shared mutable settings. This is a precaution against cross-job interference, not a claim of a demonstrated Vital race. Each job writes to a unique provisional destination; promotion occurs only after its manifest and audio pass validation. The controller retains ownership of that promotion decision even if a worker requests a different output name.

Readable JSON is still untrusted input. I impose limits on file size, nesting, array lengths, decoded sample data, and allowed parameter changes before handing a preset to native code. Preset names and comments remain descriptive strings, never executable instructions. I canonicalize asset and output paths against approved roots, reject nonfinite control values, and retain the untouched original. These are proposed WFDJ controls, not security features attributed to Vital.

Finally, I separate reproducible decisions from identical audio bytes. Fixed patches and MIDI improve repeatability, but random phase, free-running modulation, effect history, and host processing conditions can alter a render. The manifest records those conditions and the acceptance criterion. When a creative patch intentionally retains variation, I preserve the accepted audio as the authoritative result. An approved Surge XT substitution receives a different instrument identity and its own provenance, even when it performs the same bass role.

## 2. Exact API / CLI / File-Format Contracts & Pinned Version Behavior

My Vital pin comprises the vendor version, native Linux architecture, complete VST3 bundle, and SHA-256 digests of both installer and installed binary. The distinction matters: in November 2022, Matt Tytel acknowledged replacing a broken 1.5.5 upload, and users confirmed the replacement retained version 1.5.5. Those reports concern Windows/macOS crashes; they establish ambiguous artifact identity, not a universal Linux defect. The upstream release thread is stronger evidence than treating the version string as immutable. :chatgpt-content-reference{index="3"}

I also pin REAPER, system libraries, graphics configuration, assets, and the initialization fixture. Their exact versions are deployment inputs because the brief supplies none. The inspected public Vital source revision is `636ca0e…`, whose [version header](https://github.com/mtytel/vital/blob/636ca0ef517a4db087a6a08a6a8a5e704e21f836/plugin/JuceLibraryCode/JuceHeader.h) identifies 1.0.6. It explains implementation conventions, but cannot certify every vendor 1.5.5 mapping. Native exports and host enumeration from the approved binary complete the contract.

A typical x86-64 bundle contains `Vital.vst3/Contents/x86_64-linux/Vital.so`. I preserve the bundle and configure REAPER’s scan roots explicitly. Linux VST3 locations include `~/.vst3`, `/usr/lib/vst3`, and `/usr/lib64/vst3`; duplicate processor identities can select an unintended installation. Steinberg documents the location and priority rules. :chatgpt-content-reference{index="4"}

For host control, `TrackFX_AddByName(track, fxname, false, -1)` creates an instance when absent; `-1` as its returned FX index indicates failure. I obtain the precise plug-in identifier from the approved installation rather than guessing a display label. `TrackFX_SetPreset(track, fx, presetname)` returns a Boolean and accepts REAPER preset names or VST3 `.vstpreset` paths. It does not document native `.vital` imports. Parameter identity comes from `TrackFX_GetParamIdent`; normalized writes use `TrackFX_SetParamNormalized`. I capture identifiers, names, ranges, and formatted values during qualification instead of assuming stable numeric indices. These are Cockos’s ReaScript contracts. :chatgpt-content-reference{index="5"}

My saved-project render command has this form; the absolute paths are illustrative:

```bash
/opt/reaper/reaper -newinst -nosplash \
  -cfgfile /job/reaper/reaper.ini \
  -renderproject /job/render.rpp
```

The project must already contain the instrument state, MIDI, render format, destination, bounds, and tail configuration. The command renders and exits; it does not manufacture those settings. I archive the installed executable’s help with the deployment. Cockos’s release history documents `-renderproject`; ReaTeam’s CLI reference records the accompanying switches. :chatgpt-content-reference{index="6"}

A native `.vital` preset is readable JSON. Root metadata includes `synth_version`, `preset_name`, `author`, `comments`, `preset_style`, and `macro1` through `macro4`. The `settings` object contains numerical controls and structured state. Macro labels are distinct from numerical settings such as `macro_control_1`. Wavetables, sample data, LFO curves, and modulation connections are therefore part of the document, not interchangeable filename placeholders. The [upstream serializer](https://github.com/mtytel/vital/blob/636ca0ef517a4db087a6a08a6a8a5e704e21f836/src/common/load_save.cpp) shows that organization.

The serum2vital engineering audit reports a 1.5.5 fixture with three wavetables, eight LFO entries, 64 modulation entries, `sample`, three `custom_warps`, and three `random_values`. It also documents embedded base64 waveform/sample payloads. These observations are fixture evidence, not a vendor-published universal schema. I preserve those structures and unfamiliar fields rather than reconstructing them from an older source tree. :chatgpt-content-reference{index="7"}

More specifically, LFO objects hold `num_points`, flattened `points` coordinates, `powers`, `name`, and `smooth`. Modulation records identify `source` and `destination`, with optional `line_mapping`; amounts can reside separately in scalar controls such as `modulation_1_amount`. Wavetables can contain nested groups, components, and keyframes. The inspected sample serializer stores `length`, `sample_rate`, and base64 16-bit PCM in `samples`, with an optional `samples_stereo` channel. The [sample implementation](https://github.com/mtytel/vital/blob/636ca0ef517a4db087a6a08a6a8a5e704e21f836/src/synthesis/producers/sample_source.cpp) supplies that payload contract. My generator checks structure and decoded lengths against the approved fixture, keeps unused structures intact, and treats an empty `settings` object as insufficient for a complete preset. A successful JSON parse proves syntax, not musical validity or loader compatibility.

This minimal generation pattern changes an approved template; it is not a complete validator or a synthesizer built from an empty object:

```python
import json
from pathlib import Path

p = json.loads(Path("approved-bass.vital").read_text(encoding="utf-8"))
assert p["synth_version"] == "1.5.5"
p["preset_name"] = "WFDJ-Bass-A"
p["settings"]["macro_control_1"] = 0.25

Path("WFDJ-Bass-A.vital").write_text(
    json.dumps(p, allow_nan=False), encoding="utf-8")
```

I inspect keys and values with a JSON parser, then load the result through Vital’s native preset workflow during staging, save qualified REAPER state or a host `.vstpreset`, and reopen it before production. Arbitrary unattended `.vital` import needs a separately qualified adapter; the documented ReaScript setter alone does not provide it. Native JSON, VST3 state, and an RPP state chunk have different containers. Relabeling their extensions or replacing opaque host state with JSON does not convert them.

## 3. Critical Parameters, Defaults & Tuning Knobs

I distinguish three numerical domains: the value stored in `.vital`, the value displayed to a musician, and the normalized value used by host automation. They need not match. The public parameter definitions use nonlinear scaling: envelope times use a fourth-power mapping, oscillator level uses a quadratic mapping, and filter cutoff is pitch-scaled. For example, source attack value `0.1495` corresponds to roughly 0.5 milliseconds, not 149.5 milliseconds. I derive an adapter from native single-change exports and host readback, retaining the original unit alongside every requested edit. The upstream parameter definitions establish these hazards. :chatgpt-content-reference{index="8"}

Defaults require the same discipline. The inspected older source defines polyphony eight, one unison voice per oscillator, full oscillator phase randomization, and macro values zero. Those are source-snapshot defaults, not independently measured 1.5.5 factory guarantees. My initialization reference is an export from the approved 1.5.5 binary. I record which oscillators and effects are actually enabled, since a parameter default alone does not establish the audible initialization patch. A preset-specific default can also differ from the instrument’s factory initialization. :chatgpt-content-reference{index="9"}

The six requested warp modes occupy two control families. Bend, Sync, Formant, and Quantize belong to oscillator phase distortion, selected through `osc_N_distortion_type` and its amount. Harmonic Stretch and Phase Disperse belong to spectral morphing, selected through `osc_N_spectral_morph_type` and its amount. Spectral Formant Scale is a further mode, distinct from phase-distortion Formant. I resolve symbolic names through a verified version-specific map rather than embedding ordinals copied from another build. The taxonomy is explicit in [Vital’s upstream mode names](https://github.com/mtytel/vital/blob/636ca0ef517a4db087a6a08a6a8a5e704e21f836/src/interface/look_and_feel/synth_strings.h).

| Mode | Processing distinction and my bass-design use |
|---|---|
| Bend | Nonlinear phase traversal reshapes the cycle; I use modest movement for changing harmonic weight. |
| Sync | Repeated waveform traversal creates sync-like harmonics; I automate its amount only after checking the low-register fundamental. |
| Formant | A sync-related phase transform with windowing changes formant character; it is useful for vocal movement. |
| Quantize | Quantizes phase traversal; I treat it as stepped oscillator texture, not simply an output bit-depth reducer. |
| Harmonic Stretch | Moves spectral components; I check pitch impression and low-frequency energy as the amount changes. |
| Phase Disperse | Changes spectral phase relationships; I evaluate transient shape and peak level as well as perceived brightness. |

These processing descriptions follow the [oscillator implementation](https://github.com/mtytel/vital/blob/636ca0ef517a4db087a6a08a6a8a5e704e21f836/src/synthesis/producers/synth_oscillator.cpp) and [spectral implementation](https://github.com/mtytel/vital/blob/636ca0ef517a4db087a6a08a6a8a5e704e21f836/src/synthesis/producers/spectral_morph.h). The musical uses are my proposed WFDJ design choices. A warp amount does not have a universal perceptual meaning across wavetables, so I evaluate the entire intended macro range rather than approving only its initial position.

My proposed bass starting profile uses one voice, one unison voice on the fundamental layer, fixed phase with randomization disabled, a 3-millisecond amplitude attack, and a 100-millisecond release. The proposed render profile is stereo 48 kHz, 32-bit float, with oversampling held at an explicitly qualified setting. These are WFDJ choices rather than factory defaults. I retain a separate reference patch with effects bypassed, then add complexity only when the musical brief calls for it. Legato and portamento are explicit choices because overlapping notes can materially change articulation.

I tune for the intended note range and arrangement, not one isolated note. Higher unison, longer releases, more simultaneous voices, and heavier spectral processing increase the work the renderer must perform. I measure their combined cost with the actual patch before increasing concurrency. Oversampling and render block size remain fixed within an accepted profile; changing them triggers a new comparison against reference audio. Loudness compensation accompanies effect comparisons so a louder candidate does not automatically win a timbral decision. I retain both peak measurements and a listening review when the patch carries the main bass line.

With the two main filters, I specify source routing, filter models, cutoff, resonance, drive, and the relationship between stages. Changing serial or parallel routing can alter both amplitude and phase, so I do not infer routing from two cutoff values. ENV1 controls the amplitude contour; other envelopes and LFOs can move cutoff, wavetable position, and warp amount. For each LFO I record its shape, rate or tempo division, synchronization mode, phase, and retrigger behavior. A quarter-note motion that restarts on every note is musically different from a continuously running quarter-note motion.

The built-in rack contains Distortion, Compressor, Chorus, Phaser, and Flanger, alongside Delay, EQ, Filter, and Reverb. The compressor supports multiband upward/downward dynamics suitable for an OTT-style result; it is not a separately hosted Xfer OTT instance. The [compressor implementation](https://github.com/mtytel/vital/blob/636ca0ef517a4db087a6a08a6a8a5e704e21f836/src/synthesis/effects/compressor.cpp) exposes the band dynamics. My default effect policy is conservative: distortion for harmonic emphasis, compression for controlled density, and restrained modulation effects where mono compatibility matters. I preserve `effect_chain_order` from a qualified template because its encoded ordering is not a JSON list of effect names.

Finally, my proposed four-macro contract is Tone, Motion, Drive, and Width. Tone has bounded cutoff and spectral targets; Motion adjusts approved modulation depths; Drive coordinates distortion with gain compensation; Width changes upper-layer spread without destabilizing the fundamental. I document each destination, range, polarity, and interaction. Macro positions remain within zero to one, while the underlying destinations retain their own units. I test corners and combined movements, since safe individual controls can still produce excessive peaks or cancellation when moved together.

## 4. Known Bugs, Linux/Headless Gotchas & Limits

I qualify three distinct conditions for Vital 1.5.5: successful native module loading, successful audio processing without an editor, and successful editor initialization when provisioning requires it. Passing one does not imply the others. The current Vital product page lists 64-bit operation and OpenGL 3 or higher, while a May 2022 developer comment describes the contemporary Linux implementation as OpenGL 2.1. The latter concerns the 1.5.1 era. Neither statement establishes an exact OpenGL 3.2 requirement for the approved 1.5.5 artifact. I retain both sources and test the actual context. :chatgpt-content-reference{index="10"}

Xvfb provides an X server backed by virtual memory and can operate without display hardware. It does not supply a physical GPU, guarantee GLX support in a particular package build, or establish that Vital’s editor will initialize. Mesa’s LLVMpipe can supply software rasterization; `LIBGL_ALWAYS_SOFTWARE=true` requests Mesa software rendering. These are distinct components, with distinct failure surfaces. I capture the actual renderer, GL version, and library versions inside the same account and display session that will run REAPER. :chatgpt-content-reference{index="11"}

A candidate software-rendering launch profile is:

```bash
xvfb-run -a -s '-screen 0 1280x720x24 -nolisten tcp' \
  env LIBGL_ALWAYS_SOFTWARE=true \
  /opt/reaper/reaper -newinst -nosplash \
  -cfgfile /job/reaper/reaper.ini -renderproject /job/render.rpp
```

This example assumes the wrapper, X authorization support, Mesa libraries, and a prepared project are installed. The screen dimensions are a WFDJ choice. Before relying on it, I run a renderer probe such as `glxinfo -B` and a known-preset render under that same profile. I do not use `MESA_GL_VERSION_OVERRIDE` as evidence of compatibility: changing an advertised version cannot create missing functionality. Software graphics also consumes CPU, so I keep editors closed during production and budget rendering resources independently of audio synthesis. :chatgpt-content-reference{index="12"}

Display preparation also leaves audio-backend preparation unresolved. I configure and qualify REAPER’s saved worker profile with a device-free backend such as Dummy Audio, which Cockos lists among its supported audio systems. Startup must complete without an audio-device dialog. The project explicitly determines the render rate and output format; availability of a desktop sound server is not my acceptance criterion. I test cold startup, saved-project reopening, and process exit under the same service account and permissions as production. :chatgpt-content-reference{index="13"}

First-run state is another dependency. Linux reports identify `~/.vital/Vital.config` and content beneath `~/.local/share/vital`. A reproducible 1.5.5 standalone report documents the JSON `data_directory` setting: an alternative directory must exist before startup, or the setting can revert to the default. That report did not explicitly test the plug-in. I therefore precreate the directory, provision under the worker’s actual Unix account, and verify the resolved location in both standalone and VST3 sessions. A changed service account can otherwise present a different home, empty library, and first-run dialog. :chatgpt-content-reference{index="14"}

A Manjaro 1.5.5 user reported that website credentials worked while in-synth login failed; another reported that authenticating through the standalone application allowed the plug-in to inherit the state. I treat that as a provisioning workaround, not an authentication API. I complete any required content acquisition beforehand, verify local assets, and test offline operation. A `work_offline` setting observed in a configuration file is not an operating-system network restriction and cannot substitute for testing. :chatgpt-content-reference{index="15"}

The strongest version-specific Linux lifecycle evidence concerns unloading. An Arch Linux report captured a JUCE Timer segmentation fault with Vital 1.5.3 CLAP; a follow-up explicitly reports the issue with 1.5.5 VST2 and VST3 and says disabling REAPER’s “Allow complete unload of VST plug-ins” stopped it. I qualify that setting with the chosen host build and avoid unnecessary instance churn. It is a reported mitigation, not a guaranteed repair. Later 1.6.x posts and Wine/Direct3D failures do not expand the scope of this native 1.5.5 finding. :chatgpt-content-reference{index="16"}

Vital also has a standalone CLI in its public source. The [standalone implementation](https://github.com/mtytel/vital/blob/636ca0ef517a4db087a6a08a6a8a5e704e21f836/src/standalone/main.cpp) accepts `--headless`, `--render`, `--midi`, `--length`, and `--bpm`. Its defaults are note 48, six seconds, and 120 BPM; numerical options use integer parsing. It writes the preset basename as WAV in the current directory. The referenced render implementation uses 44.1 kHz and 64-sample processing blocks. These are older-source observations requiring binary verification, not REAPER VST3 guarantees. Crucially, that CLI branch ignores the preset loader’s return value. A generated WAV can therefore be insufficient evidence that the requested patch loaded. :chatgpt-content-reference{index="17"}

Resource ceilings also need version scope. The inspected source defines 32 active voices, up to 16 unison voices per oscillator, and 64 modulation connections. I verify those limits against the approved binary before exposing them to the planner. They describe capacity, not a promise that maximum settings meet a render deadline. I enforce lower measured budgets where necessary and classify exhausted modulation slots or voice stealing separately from initialization failure. The governing reference is the [upstream synthesis constants](https://github.com/mtytel/vital/blob/636ca0ef517a4db087a6a08a6a8a5e704e21f836/src/common/synth_constants.h).

## 5. Failure Modes, Error Signatures & Deterministic Recovery Playbook

My WFDJ recovery procedure is deterministic in its decisions: classify the failed stage, apply one approved remedy, restart from recorded inputs, and stop when the retry budget is exhausted. It does not promise identical audio from a stochastic patch. Each attempt records bundle and preset hashes, host version, configuration identity, display profile, render bounds, process status, and validation results. I preserve the failed attempt before changing anything. This allows another agent to distinguish a graphics problem from a silent instrument, a malformed preset, or a lifecycle crash.

The table separates upstream observations from proposed WFDJ classifications. The two preset messages appear in the public loader implementation. The quoted JUCE Timer signature was captured in the older CLAP report; its 1.5.5 VST3 follow-up reports the same unload behavior without supplying an identical trace. :chatgpt-content-reference{index="18"}

| Signature or observation | Interpretation and bounded response |
|---|---|
| `Preset was created with a newer version.` | Compare actual loaded binary and preset metadata; check duplicate installations. Reject unsupported state instead of editing its version label. |
| `Preset file is corrupted.` | Preserve the file, validate JSON and structured assets, then restore a qualified template. Valid JSON alone does not establish a valid synth state. |
| `Thread 30 "JUCE Timer" received signal SIGSEGV, Segmentation fault.` | Investigate instance removal or process teardown. Restart an isolated worker using the tested unload policy; do not keep mutating the damaged process. |
| Missing FX, failed instantiation, or loader diagnostics | Verify bundle architecture, shared libraries, scan roots, and the cached plug-in identity before retrying. |
| Display connection or graphics-context failure | Test the exact X display and renderer; attempt the separately qualified software profile once if applicable. These are infrastructure observations, not official Vital error codes. |
| Login/content dialog or unexpected empty library | Return to provisioning. Verify the service account, existing data root, local assets, and offline startup. |
| Silent, nonfinite, truncated, or late output | Fail WFDJ validation. Check MIDI, bypass/mute state, routing, render bounds, and the deadline before selecting a fallback. |

**Step 1 — Verify immutable inputs.** I require the manifest’s approved digests to match the installed bundle, saved state, and assets. A cache hit with a familiar instrument name is insufficient. For a version mismatch, I quarantine duplicate installations from the isolated scan profile, rebuild that profile’s scan result, and retry the approved artifact. I do not automatically download a newer Vital version: changing the engine changes the qualification target. A feature-version rejection is not repaired by rewriting `synth_version`, because that field also participates in migration decisions.

**Step 2 — Prove the environment and initialization separately.** I check that the worker can read assets and write its destination, then establish display/context readiness if the chosen configuration requires them. The next probe loads a qualified minimal project containing the approved Vital state, with the editor closed. If this fails under the normal graphics profile, I permit one fresh worker using the approved Mesa software profile. I use deadlines established from measured startup and render times, with an explicit margin; this paper supplies no invented universal timeout for every machine.

**Step 3 — Prove musical output.** My proposed smoke test uses MIDI note 36, velocity 100, a one-second held note, explicit note-off, and a two-second observation tail. The reference patch has predictable articulation and no intentional silence. I check the expected sample rate, channel count, frame count, finite samples, nonzero energy, and a conservative peak bound. I then render the actual passage with its own documented tail. A long release or delay needs a longer tail than the smoke test. Patch identity and selected parameter readback complement the audio checks; neither replaces them.

**Step 4 — Verify restoration and teardown.** I save and reopen the qualified host state in a fresh worker before admitting a new preset family. If removal or shutdown crashes, I retain the complete audio only as an unaccepted candidate, preserve the crash evidence, and repeat with the qualified lifecycle policy. A teardown fault after writing audio remains an operational failure until independently assessed. I avoid a retry loop which repeatedly adds and removes Vital in the same already-compromised REAPER process.

**Step 5 — Select the explicit substitute.** If approved initialization profiles fail, I switch to a separately pinned Surge XT VST3 project and a role-matched preset. I transfer notes, tempo, articulation goals, and output requirements; I do not transfer Vital parameter indices or pretend its JSON is compatible. The fallback receives its own render validation and is labeled as a substitution. Surge XT 1.3.0 also introduced the Linux `surge-xt-cli` for pure headless operation, but that is a separate backend contract, not a drop-in command for the REAPER worker. This capability is documented in the official Surge XT release notes. :chatgpt-content-reference{index="19"}

**Step 6 — Commit an auditable result.** Only a validated Vital render or an explicitly identified, validated Surge substitute becomes the completed artifact. I record which recovery branch ran and preserve the source patch, host state, and accepted audio together. If both instruments fail their qualified paths, the job ends with a structured failure and retained evidence. The next agent receives a precise failed stage and reproducible inputs rather than a success flag attached to an unknown sound.