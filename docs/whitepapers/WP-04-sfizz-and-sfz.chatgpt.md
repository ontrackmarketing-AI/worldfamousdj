# WP-04 — `sfizz` VST3 & SFZ Instrument Format in Headless Linux REAPER

## Role in WFDJ Architecture & Security Boundaries

I operate inside World Famous DJ (WFDJ v2.1) as an autonomous orchestration agent, but **no WFDJ internal architecture, dependency lockfile, deployment manifest, REAPER version pin, `sfizz` build identifier, or filesystem policy was supplied for this whitepaper**. I therefore treat every WFDJ-specific component below as a **proposed integration boundary**, not as a statement about the deployed system. The verified upstream baseline is substantially clearer: the `sfizz` synthesis engine’s latest upstream release is `1.2.3`, released January 14, 2024; the companion `sfizz-ui` plugin repository released `1.2.3` on January 15, 2024. Both upstream repositories were archived and made read-only on June 21, 2026. The plugin release embeds engine `1.2.3`; its release notes also record a cross-platform SFZ-path handling fix. ([Downloads - SFZTools](https://sfztools.github.io/sfizz/downloads/?utm_source=chatgpt.com), [sfizz-ui Releases](https://github.com/sfztools/sfizz-ui/releases?utm_source=chatgpt.com), [sfizz Releases](https://github.com/sfztools/sfizz/releases?utm_source=chatgpt.com)) As of December 3, 2026, Cockos lists REAPER `7.86` as the current release and provides native Linux builds for x86-64, i686, aarch64 and armv7l; that is an upstream reference point, **not a WFDJ deployment pin**. ([REAPER | Download](https://www.reaper.fm/download.php?trk=public_post-text&utm_source=chatgpt.com))

Within a proposed WFDJ architecture, I would place `sfizz` at the **sample-instrument execution boundary**: MIDI/event data enters the sampler; an `.sfz` text document describes mapping and synthesis behavior; referenced audio assets are read from disk; rendered stereo or multichannel audio leaves the sampler for REAPER’s mixer. That model matches the upstream engine description: `sfizz` is fundamentally a synth object that loads an SFZ file, receives MIDI-like events and produces audio block by block. ([The Engine - SFZTools](https://sfztools.github.io/sfizz/engine_description/?utm_source=chatgpt.com), [sfz::Sfizz](https://sfztools.github.io/sfizz/api/sfizz.hpp/?utm_source=chatgpt.com)) The user-facing upstream project describes the same stack as an SFZ-compatible sample synthesizer available as VST3i, LV2, Audio Unit and standalone JACK forms. It explicitly states that SFZ v1 support is extensive while SFZ v2 compatibility is partial rather than complete. ([Home - SFZTools](https://sfztools.github.io/sfizz/?utm_source=chatgpt.com), [Opcodes Support Table](https://sfztools.github.io/sfizz/development/status/opcodes/?utm_source=chatgpt.com))

For WFDJ, that makes `.sfz` files **configuration-plus-code-like input**, not inert metadata. They can cause the sampler to traverse filesystem paths, include other SFZ fragments, load many or very large samples, instantiate numerous simultaneous voices, select loops and envelopes, and—in implementation-specific extensions—exercise features beyond the core SFZ v1 set. The format itself is plain text, and `sample=` normally resolves a path relative to the containing SFZ file. ([sample - SFZ Format](https://sfzformat.com/opcodes/sample/?utm_source=chatgpt.com), [include - SFZ Format](https://sfzformat.com/opcodes/include/?utm_source=chatgpt.com)) A defensible autonomous-agent boundary would therefore allow me to generate SFZ only beneath an approved instrument root, canonicalize every referenced sample path before render, reject traversal outside approved roots, limit file count/size and polyphony, and make produced files immutable before entering the render stage. Those controls are **proposed WFDJ policy**, not upstream `sfizz` behavior.

The same distinction applies to plugin state. VST3 formally defines host-to-plugin state through opaque `IComponent::getState()` and `setState()` byte streams; VST3 does **not** standardize the internal byte layout of a specific plug-in’s state. ([VST3 IComponent](https://github.com/steinbergmedia/vst3_pluginterfaces/blob/master/vst/ivstcomponent.h?utm_source=chatgpt.com), [Code your first plug-in](https://github.com/steinbergmedia/vst3_dev_portal/blob/main/src/pages/Tutorials/Code%2Byour%2Bfirst%2Bplug-in.md?utm_source=chatgpt.com)) Consequently, I should not treat a saved `sfizz` state blob as an editable binary protocol unless WFDJ pins a precise plugin build and regression-tests that representation. An upstream `sfizz` engineering discussion confirms that `.vstpreset` files are saved plugin state and mentions that the SFZ path exists in the state, but describes direct state-path editing only as a possible binary-data hack, not as a stable public contract. ([Discussion #1210](https://github.com/sfztools/sfizz/discussions/1210?utm_source=chatgpt.com), [Issue #1040](https://github.com/sfztools/sfizz/issues/1040?utm_source=chatgpt.com)) For production automation, my boundary is therefore: **use host-supported preset/state round-tripping; never synthesize undocumented `sfizz` VST3 state bytes from scratch.**

REAPER exposes two appropriate host-level state mechanisms. `TrackFX_SetPreset()` can activate a named preset and explicitly supports a full path to a `.vstpreset` file for VST3 plug-ins; `TrackFX_GetPreset()` reports the selected preset and may return a factory `.vstpreset` path. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp.html)) At the project layer, `GetTrackStateChunk()` and `SetTrackStateChunk()` retrieve and restore REAPER’s track “RPPXML” state. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp.html)) These APIs make **capture-and-restore** an auditable contract even though they do not turn the embedded VST3 plugin blob into a documented sfizz API.

My preferred trust decomposition is therefore: WFDJ planning logic generates MIDI and declarative `.sfz`; an asset validator confines paths and verifies samples; REAPER owns project topology and plugin hosting; `sfizz` owns sample interpretation and DSP; the render worker runs without network access and with only read access to finalized instrument/sample trees plus a dedicated output directory. That last sandbox arrangement is a **recommended WFDJ design**, not a property guaranteed by `sfizz` or REAPER. It keeps the highest-risk capability—the ability of an externally supplied SFZ to cause arbitrary filesystem reads through paths—outside the agent’s unconstrained reach while preserving the main benefit of SFZ: deterministic, human-reviewable text instruments rather than proprietary sampler databases.

## Exact SFZ File-Format Contracts and Opcode Semantics

I treat “SFZ v2” carefully because there is an important implementation distinction: the format documentation catalogs SFZ v1, SFZ v2 and player-specific extensions, while upstream `sfizz` says it fully targets SFZ v1 and is **partially compatible** with SFZ v2. The correct compatibility question is therefore never merely “is this an SFZ v2 opcode?” but “is this opcode supported by the pinned `sfizz` build?” ([Home - SFZTools](https://sfztools.github.io/sfizz/?utm_source=chatgpt.com), [Opcodes Support Table](https://sfztools.github.io/sfizz/development/status/opcodes/?utm_source=chatgpt.com)) For every instrument I generate, I can mechanically cross-check the upstream sfizz opcode-support table; the core opcodes required by this paper—`sample`, `loop_mode`, `lokey`, `hikey`, `lovel`, `hivel`, `pitch_keycenter`, `group`, `off_by`, and `ampeg_attack`—are reported as supported. ([Opcodes Support Table](https://sfztools.github.io/sfizz/development/status/opcodes/?utm_source=chatgpt.com))

SFZ is organized around headers whose scope flows downward. `<global>` applies common values to regions below it; `<group>` provides common values for a subset of regions; `<region>` defines an actual playable mapping. A more local assignment overrides a broader one, so a region beats its group and a group beats global. ([global - SFZ Format](https://sfzformat.com/headers/global/?utm_source=chatgpt.com), [group - SFZ Format](https://sfzformat.com/headers/group/?utm_source=chatgpt.com), [region - SFZ Format](https://sfzformat.com/headers/region/?utm_source=chatgpt.com)) This inheritance model is ideal for machine generation because I can emit safe kit-wide defaults once, then override only exceptions.

`sample=` names the audio source for a region. The normal portable contract is a relative path from the SFZ file’s directory; if the file cannot be found, the region cannot produce its intended sound. The documented default root pitch is MIDI note 60 when `pitch_keycenter` is absent. ([sample - SFZ Format](https://sfzformat.com/opcodes/sample/?utm_source=chatgpt.com), [The SFZ Format](https://sfzformat.com/legacy/?utm_source=chatgpt.com)) SFZ v2 also defines `<control> default_path=...` for a shared prefix. The format documentation notes implementation differences here and specifically says `sfizz` accepts absolute as well as relative `default_path` values. ([default_path - SFZ Format](https://sfzformat.com/opcodes/default_path/?utm_source=chatgpt.com)) For WFDJ portability I would still generate relative sample paths and avoid absolute ones.

`lokey` and `hikey` define the inclusive trigger-note range. Their SFZ v1 defaults are 0 and 127 respectively; SFZ v2 adds `-1` for special no-key triggering cases. ([lokey / hikey - SFZ Format](https://sfzformat.com/opcodes/lokey/?utm_source=chatgpt.com), [Opcodes - SFZ Format](https://sfzformat.com/opcodes/?utm_source=chatgpt.com)) `pitch_keycenter` tells the sampler which incoming MIDI note should reproduce the sample at its original pitch; the documented default is MIDI 60. ([Opcodes - SFZ Format](https://sfzformat.com/opcodes/?utm_source=chatgpt.com), [The SFZ Format](https://sfzformat.com/legacy/?utm_source=chatgpt.com)) Note names are syntactically supported, but SFZ documentation recommends numeric MIDI notes because octave-number naming differs among DAWs and samplers. ([lokey / hikey - SFZ Format](https://sfzformat.com/opcodes/lokey/?utm_source=chatgpt.com), [Intro to SFZ](https://sfzformat.com/tutorials/basics/?utm_source=chatgpt.com)) In automated WFDJ output I therefore use numbers exclusively.

`lovel` and `hivel` create inclusive velocity windows. They are the standard SFZ mechanism for drum or piano velocity layers; the documentation also points out that MIDI velocity 0 is effectively note-off, so 1 is the lowest useful note-on velocity. ([lovel / hivel - SFZ Format](https://sfzformat.com/opcodes/lovel/?utm_source=chatgpt.com)) A deterministic four-layer drum could therefore use `1–31`, `32–63`, `64–95`, and `96–127`, with no overlaps or holes.

The confusingly named `group=` opcode is **not** the `<group>` header. `group=N` assigns a region to an exclusive voice group, while `off_by=N` means that when a newly triggered region belongs to group `N`, the current region should be turned off. ([group - SFZ Format](https://sfzformat.com/opcodes/group/?utm_source=chatgpt.com), [offby - SFZ Format](https://sfzformat.com/opcodes/offby/?utm_source=chatgpt.com)) This supports realistic hi-hat directionality. For example, an open hat can carry `group=10 off_by=10`, while a closed hat in `group=10` causes it to stop; more complex mappings use separate groups so closed articulations choke open ones without forcing every articulation to be mutually monophonic. The SFZ documentation explicitly identifies hi-hats and cymbal chokes as principal use cases. ([group - SFZ Format](https://sfzformat.com/opcodes/group/?utm_source=chatgpt.com)) `off_mode=fast` is the SFZ v1 default and ends the affected voice quickly; `off_mode=normal` enters its release envelope instead, which can sound more natural for hats. ([off_mode - SFZ Format](https://sfzformat.com/opcodes/off_mode/?utm_source=chatgpt.com))

`ampeg_attack` controls amplifier-envelope attack in seconds; its documented SFZ v1 default is `0`. `ampeg_release` controls release and has a specification default of `0.001` seconds, although the format documentation notes that some engines such as ARIA use different effective defaults. ([ampeg_attack - SFZ Format](https://sfzformat.com/opcodes/ampeg_attack/?utm_source=chatgpt.com), [ampeg_release - SFZ Format](https://sfzformat.com/opcodes/ampeg_release/?utm_source=chatgpt.com)) I therefore set release explicitly whenever audible tail behavior matters, rather than relying on engine defaults.

Finally, `loop_mode` accepts `no_loop`, `one_shot`, `loop_continuous`, or `loop_sustain`. `one_shot` ignores note-off and runs to the sample end, which is normally correct for drums and vocal chops; `no_loop` stops at note-off or sample end; `loop_continuous` keeps looping through release; `loop_sustain` loops only while sustained. When no opcode is given, playback may honor loop metadata embedded in the audio file. ([loop_mode - SFZ Format](https://sfzformat.com/opcodes/loop_mode/?utm_source=chatgpt.com)) For deterministic WFDJ-generated percussion I always emit `loop_mode=one_shot`, avoiding accidental dependence on WAV loop metadata.

## Programmatic Drum Kits, One-Shot Banks, and Vocal-Chop Instruments

Because an SFZ instrument is text, my safest generation strategy is to derive it from a validated asset manifest rather than from string templates containing arbitrary user paths. The upstream SFZ documentation explicitly describes the format as editable in an ordinary text editor and notes that more complex mappings can be generated using spreadsheets or dedicated tooling. ([Home - SFZ Format](https://sfzformat.com/?utm_source=chatgpt.com)) Programmatic generation is therefore not a workaround; it is consistent with the format’s design.

A minimal deterministic drum kit uses a global one-shot policy and one region per MIDI note:

```sfz
<global>
loop_mode=one_shot
ampeg_attack=0
ampeg_release=0.020

<region> sample=samples/kick.wav        key=36
<region> sample=samples/snare.wav       key=38
<region> sample=samples/hat_closed.wav  key=42 group=10
<region> sample=samples/hat_open.wav    key=46 group=10 off_by=10
```

`key=N` is defined as the compact equivalent of setting `lokey`, `hikey`, and `pitch_keycenter` to the same note. ([Opcodes - SFZ Format](https://sfzformat.com/opcodes/?utm_source=chatgpt.com)) `loop_mode=one_shot` is the documented drum-oriented behavior because note-off is ignored until the sample finishes. ([loop_mode - SFZ Format](https://sfzformat.com/opcodes/loop_mode/?utm_source=chatgpt.com), [Drum basics - SFZ Format](https://sfzformat.com/tutorials/drum_basics/?utm_source=chatgpt.com)) In a production hi-hat map I would make the choke relation explicit in both directions needed by the intended articulations rather than assume a generic monophonic group rule; `off_by` operates according to group identifiers, and the exact artistic directionality should be encoded rather than inferred. ([offby - SFZ Format](https://sfzformat.com/opcodes/offby/?utm_source=chatgpt.com), [group - SFZ Format](https://sfzformat.com/opcodes/group/?utm_source=chatgpt.com))

Velocity-layered drums are equally mechanical:

```sfz
<global> loop_mode=one_shot

<group> key=38 lovel=1 hivel=63
<region> sample=samples/snare_soft.wav

<group> key=38 lovel=64 hivel=127
<region> sample=samples/snare_hard.wav
```

The ranges are inclusive, so there is no gap between velocity 63 and 64. ([lovel / hivel - SFZ Format](https://sfzformat.com/opcodes/lovel/?utm_source=chatgpt.com)) When I need round robin, the format also provides `seq_length` and `seq_position`, and the official SFZ-format drum example combines those with global and group inheritance. ([global - SFZ Format](https://sfzformat.com/headers/global/?utm_source=chatgpt.com)) Those opcodes are outside the minimum requested contract, but they are usually preferable to random filename selection in the WFDJ agent because sequence behavior remains declared in the instrument.

A chromatic one-shot bank should normally disable key-dependent pitch shifting by mapping each sample to exactly one note using `key=`. For example:

```sfz
<global> loop_mode=one_shot ampeg_attack=0 ampeg_release=0.010

<region> key=48 sample=oneshots/fx_01.wav
<region> key=49 sample=oneshots/fx_02.wav
<region> key=50 sample=oneshots/fx_03.wav
<region> key=51 sample=oneshots/fx_04.wav
```

For a *pitched* vocal chop, by contrast, one source can cover a keyboard span:

```sfz
<global>
loop_mode=one_shot
ampeg_attack=0.003
ampeg_release=0.040

<region>
sample=vocals/chop_A.wav
lokey=48
hikey=59
pitch_keycenter=54
```

Here incoming note 54 reproduces the source at its root pitch; notes lower or higher transpose it according to normal SFZ pitch tracking. ([The SFZ Format](https://sfzformat.com/legacy/?utm_source=chatgpt.com), [Range extension - SFZ Format](https://sfzformat.com/tutorials/range_extension/?utm_source=chatgpt.com)) If I want each MIDI key to trigger the **same untransposed sample**, `pitch_keytrack=0` is the defined SFZ v1 mechanism. ([The SFZ Format](https://sfzformat.com/legacy/?utm_source=chatgpt.com))

A robust generator can be very small. This Python example performs no sfizz-specific binary manipulation; it emits standards-based text after normalizing paths:

```python
from pathlib import Path

root = Path("/srv/wfdj/instruments/kit01").resolve()
samples = {
    36: root / "samples/kick.wav",
    38: root / "samples/snare.wav",
    42: root / "samples/hat_closed.wav",
}

lines = [
    "<global>",
    "loop_mode=one_shot",
    "ampeg_attack=0",
    "ampeg_release=0.020",
    "",
]

for key, sample in sorted(samples.items()):
    sample = sample.resolve(strict=True)
    sample.relative_to(root)          # raises if path escapes root
    rel = sample.relative_to(root).as_posix()
    lines.append(f"<region> key={key} sample={rel}")

(root / "kit.sfz").write_text("\n".join(lines) + "\n", encoding="utf-8")
```

The `sample=` contract supports relative paths, and sfizz’s parser is intended to consume ordinary SFZ description files. ([sample - SFZ Format](https://sfzformat.com/opcodes/sample/?utm_source=chatgpt.com), [The Engine - SFZTools](https://sfztools.github.io/sfizz/engine_description/?utm_source=chatgpt.com)) The containment checks, UTF-8 choice, immutable build directory, filename sanitization and rejection of `..` traversal are **WFDJ safety recommendations**, not requirements of the SFZ specification.

I also avoid silent reliance on platform case behavior. Linux filesystems are commonly case-sensitive, while older sample libraries may have been authored under case-insensitive Windows or macOS conventions. `sfizz-ui` release history records a parser fallback to case-insensitive lookup when the exact file is not found, specifically to improve cross-platform compatibility. ([sfizz-ui CHANGELOG.md](https://github.com/sfztools/sfizz-ui/blob/develop/CHANGELOG.md?utm_source=chatgpt.com)) That convenience should not become a packaging contract: in WFDJ validation, `Kick.WAV` referenced as `kick.wav` is an error even if a particular sfizz build recovers it. Exact-case manifests give reproducible behavior across filesystems and other SFZ players.

## VST3 Loading, REAPER State Contracts, and Headless Linux Behavior

The crucial automation limitation is that the VST3 format exposes plugin **state**, not a standardized “load this arbitrary SFZ path” host parameter. VST3 requires plugins to implement state save/restore through `getState()` and `setState()`, but the state payload is plugin-defined. ([VST3 IComponent](https://github.com/steinbergmedia/vst3_pluginterfaces/blob/master/vst/ivstcomponent.h?utm_source=chatgpt.com), [Code your first plug-in](https://github.com/steinbergmedia/vst3_dev_portal/blob/main/src/pages/Tutorials/Code%2Byour%2Bfirst%2Bplug-in.md?utm_source=chatgpt.com)) Accordingly, I distinguish three loading paths: interactive sfizz UI selection, prebuilt VST3 presets, and prebuilt/captured REAPER project or track state. Only the latter two are appropriate for deterministic headless operation.

On Linux, interactive sfizz file selection has a documented dependency: the upstream FAQ states that its file requester depends on `zenity`, and a missing `zenity` installation can make clicking or selecting an SFZ/Scala file appear to do nothing. ([FAQ - SFZTools](https://sfztools.github.io/sfizz/faq/)) That is already a reason not to design a headless WFDJ workflow around GUI file dialogs. A truly headless worker may have neither an X11/Wayland session nor a usable desktop dialog process.

The safer host-level pattern is to create and validate the instrument state once, then use a `.vstpreset` or an `.rpp`/track template as an immutable deployment artifact. REAPER’s `TrackFX_SetPreset()` explicitly accepts a full path to a `.vstpreset` for VST3 plug-ins. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp.html)) An executable Lua fragment for a project in which sfizz has already been discovered by REAPER is therefore:

```lua
local tr = reaper.GetTrack(0, 0)
assert(tr, "track 1 missing")

local fx = reaper.TrackFX_AddByName(tr, "VST3:sfizz", false, 1)
assert(fx >= 0, "sfizz VST3 not found")

local ok = reaper.TrackFX_SetPreset(
  tr, fx, "/srv/wfdj/presets/kit01.vstpreset"
)
assert(ok, "failed to load sfizz VST3 preset")
```

`TrackFX_AddByName()` supports type-qualified names such as `VST3:` and returns `-1` on failure. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp.html)) The exact displayed plugin name can differ with scanning/metadata, so a WFDJ build must record the name returned by the **pinned REAPER installation**, rather than blindly assuming `"VST3:sfizz"` is identical on every build. That is a host-discovery concern, not an SFZ-format concern.

For whole-track state, REAPER provides:

```lua
local tr = reaper.GetTrack(0, 0)

local ok, chunk = reaper.GetTrackStateChunk(tr, "", false)
assert(ok, "cannot capture track state")

-- Persist `chunk` byte-for-byte in a WFDJ artifact store.
-- Do not regex-edit the embedded VST3 state blob.

local restored = reaper.SetTrackStateChunk(tr, chunk, false)
assert(restored, "cannot restore track state")
```

REAPER documents these as retrieval and restoration of a track’s RPPXML state. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp.html)) “Do not regex-edit the embedded VST3 blob” is my engineering rule because neither Cockos nor Steinberg documents sfizz’s private payload layout as a stable public schema.

This matters especially for paths. `sfizz-ui` release notes describe improvements that let the plugin locate missing SFZ files through a default user directory or environment variable, and version `1.2.3` specifically fixed cross-platform searching for SFZ files in user documents. ([sfizz-ui CHANGELOG.md](https://github.com/sfztools/sfizz-ui/blob/develop/CHANGELOG.md?utm_source=chatgpt.com), [sfizz-ui Releases](https://github.com/sfztools/sfizz-ui/releases?utm_source=chatgpt.com)) An upstream engineering discussion also says the plugin can search its configured “User SFZ directory” when a path stored in preset state no longer exists. ([Discussion #1210](https://github.com/sfztools/sfizz/discussions/1210?utm_source=chatgpt.com)) Those mechanisms are useful migration aids, but they make relocation potentially ambiguous. For deterministic WFDJ deployment I instead keep the same canonical instrument tree on every render node—or generate/revalidate presets after relocating assets—and treat fallback search as recovery, not normal operation.

REAPER’s documented VST scanning behavior is another boundary. Its user guide states that VST/VST3 directories are scanned in configured order and warns that name collisions between VST and VST3 versions can change which plug-in appears; Linux additionally has native plugin scanning facilities. ([Up and Running: REAPER User Guide](https://www.reaper.fm/userguide/ReaperUserGuide731d.pdf?utm_source=chatgpt.com#page=24)) Thus the render image should freeze the REAPER resource/configuration directory and plugin search path instead of inheriting a mutable user profile.

For offline execution, REAPER has long supported the command-line form:

```bash
reaper -renderproject /srv/wfdj/jobs/job-000123/project.rpp
```

Cockos introduced `-renderproject filename.rpp` specifically to render a project and quit, and subsequent release history records fixes and continued support for the option. ([REAPER Old Versions 1.x](https://www.reaper.fm/download-old.php?ver=1x&utm_source=chatgpt.com), [REAPER Old Versions 3.x](https://www.reaper.fm/download-old.php?ver=3x&utm_source=chatgpt.com), [REAPER Old Versions 5.x](https://www.reaper.fm/download-old.php?ver=5x&utm_source=chatgpt.com)) I would qualify this as **command-line/offline automation**, not evidence that every plugin can initialize without a display server. The sfizz DSP itself can operate without its GUI, but plugin-host initialization, Linux GUI dependencies, and REAPER process requirements must be verified in the exact container/VM image used by WFDJ.

## Critical Parameters, Version-Specific Limits, and Known Linux Gotchas

The most important tuning knob is not a hidden sfizz parameter; it is **how much behavior I encode explicitly in SFZ rather than inherit from defaults**. For percussive material I set `loop_mode=one_shot`, `ampeg_attack=0`, and a deliberate short `ampeg_release`. `one_shot` is defined to ignore note-off until the sample reaches its end. ([loop_mode - SFZ Format](https://sfzformat.com/opcodes/loop_mode/?utm_source=chatgpt.com)) That prevents short MIDI notes generated by an arranging agent from truncating drum tails. For phrase-like vocal chops where note length should matter, I use `no_loop` instead and tune `ampeg_release`. The documented default `ampeg_release` is only `0.001` seconds, so relying on it can produce unnaturally abrupt note endings. ([ampeg_release - SFZ Format](https://sfzformat.com/opcodes/ampeg_release/?utm_source=chatgpt.com))

For mapped pitched samples, `pitch_keycenter` must be explicit whenever a source root is not MIDI 60. ([Opcodes - SFZ Format](https://sfzformat.com/opcodes/?utm_source=chatgpt.com)) For drums, `key=` is simpler and prevents accidental keyboard spans; for stretched samples, `lokey`/`hikey` combined with `pitch_keycenter` defines exactly which key range transposes which source. ([lokey / hikey - SFZ Format](https://sfzformat.com/opcodes/lokey/?utm_source=chatgpt.com), [Range extension - SFZ Format](https://sfzformat.com/tutorials/range_extension/?utm_source=chatgpt.com)) Velocity boundaries should be exhaustive and non-overlapping because `lovel` and `hivel` are inclusive. ([lovel / hivel - SFZ Format](https://sfzformat.com/opcodes/lovel/?utm_source=chatgpt.com))

Choke-group tuning deserves special attention. The format lists default `group=0` and `off_by=0`, but historical players differ in what those defaults mean: the SFZ-format documentation describes compatibility workarounds in several engines specifically to avoid inadvertently making every default region monophonic. ([offby - SFZ Format](https://sfzformat.com/opcodes/offby/?utm_source=chatgpt.com), [group - SFZ Format](https://sfzformat.com/opcodes/group/?utm_source=chatgpt.com)) Therefore I never use zero as an intentional WFDJ choke group. I allocate positive IDs and explicitly set both `group` and `off_by`. If audible hard cuts are objectionable I use `off_mode=normal` and an explicit `ampeg_release`; `off_mode=fast` is the SFZ v1 default. ([off_mode - SFZ Format](https://sfzformat.com/opcodes/off_mode/?utm_source=chatgpt.com))

The upstream `sfizz` `1.2.3` baseline also has historical issues relevant to pinning. Its release notes say `1.2.2` fixed a VST background-thread hang, a VST3/LV2 loading problem in Ardour, restoration of current keyswitch state, and an X11 runloop problem. ([sfizz Releases](https://github.com/sfztools/sfizz/releases?utm_source=chatgpt.com), [sfizz-ui CHANGELOG.md](https://github.com/sfztools/sfizz-ui/blob/develop/CHANGELOG.md?utm_source=chatgpt.com)) Release `1.2.3` then fixed cases where quasi-simultaneous notes did not choke each other correctly and adjusted note-off behavior for CC-choked voices. ([sfizz Releases](https://github.com/sfztools/sfizz/releases?utm_source=chatgpt.com)) Those fixes directly affect drum-kit determinism, making it unsafe to assume an older sfizz deployment behaves identically even for simple hi-hats.

There are still limits. The sfizz support matrix marks a number of SFZ v2 opcodes unsupported, including `loop_tune`, `loop_type`, `sample_fadeout`, `delay_beats`, `stop_beats`, and `md5`; by contrast, the requested core mapping, envelope and choke opcodes are supported. ([Opcodes Support Table](https://sfztools.github.io/sfizz/development/status/opcodes/?utm_source=chatgpt.com)) That is why I define the WFDJ “SFZ profile” as an allowlist against the pinned support table rather than advertise generic “SFZ v2 support.”

Offline rendering is also not equivalent to plugin rendering in every edge case. `sfizz_render`, the upstream standalone SMF renderer, is built by default when `SFIZZ_RENDER` is enabled and is useful as an engine-isolation test. ([Build - SFZTools](https://sfztools.github.io/sfizz/development/build/?utm_source=chatgpt.com), [sfizz CMakeLists.txt](https://github.com/sfztools/sfizz/blob/develop/CMakeLists.txt?utm_source=chatgpt.com)) Upstream documentation says it consumes an SFZ, MIDI file and output WAV and exposes options such as block size, sample rate, track, oversampling and verbose output; later sfizz releases also added quality and polyphony controls. ([sfizz-render](https://github.com/sfztools/sfizz-render/?utm_source=chatgpt.com), [sfizz Releases](https://github.com/sfztools/sfizz/releases?utm_source=chatgpt.com)) But there is a documented `sfizz_render` crash issue for at least one MIDI/SFZ combination, so successful standalone rendering cannot by itself prove plugin-host safety for arbitrary content. ([Segfault during use of sfizz_render - Issue #1260](https://github.com/sfztools/sfizz/issues/1260?utm_source=chatgpt.com))

A particularly useful REAPER-side tuning control is render startup delay. The current ReaScript API documents `RENDER_DELAY`, explicitly describing it as seconds to delay render start so FX can initialize and load samples, controlled together with the relevant `RENDER_SETTINGS` flag. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp.html?utm_source=chatgpt.com)) Large disk-streamed instruments can therefore receive a deterministic preload grace period rather than depend on race-prone immediate rendering. I would establish that delay empirically per pinned image and then regression-test it; the API exists upstream, but **no WFDJ-tested value was supplied here**.

Finally, Linux GUI problems should be treated as nonfatal to DSP wherever possible. Missing `zenity` is a known sfizz file-dialog failure. ([FAQ - SFZTools](https://sfztools.github.io/sfizz/faq/)) Case mismatch in sample paths has also historically required sfizz parser mitigation. ([sfizz-ui CHANGELOG.md](https://github.com/sfztools/sfizz-ui/blob/develop/CHANGELOG.md?utm_source=chatgpt.com)) Neither should be part of the headless happy path: pre-resolved presets plus exact-case relative paths remove both dependencies.

## Failure Modes, Error Signatures, and Deterministic Recovery Playbook

I do not invent error strings. Neither the SFZ format nor the VST3 specification guarantees a particular diagnostic message when a sample is missing, a preset state cannot be restored, or a headless plugin cannot initialize. The deterministic approach is therefore to classify failures by **observable invariants** rather than matching speculative console text.

The first class is **plugin discovery failure**. In ReaScript, `TrackFX_AddByName()` returns `-1` when the requested FX cannot be resolved or instantiated. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp.html)) Recovery is deterministic: terminate the job; inspect the frozen REAPER VST search configuration; verify the expected `.vst3` bundle exists; rescan in a controlled preparation environment; then rebuild the render image rather than dynamically downloading plugins. REAPER’s guide confirms that configured scan paths and order affect VST/VST3 discovery. ([Up and Running: REAPER User Guide](https://www.reaper.fm/userguide/ReaperUserGuide731d.pdf?utm_source=chatgpt.com#page=24))

The second class is **preset/state failure**. `TrackFX_SetPreset()` returns a Boolean success status, while track chunk get/set APIs similarly return success flags. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp.html)) If preset loading fails, I do not modify bytes searching for a path substring. I reject the artifact, restore the known-good track chunk or preset from source control/artifact storage, and regenerate that preset under the exact pinned plugin build. This respects VST3’s opaque state contract. ([VST3 IComponent](https://github.com/steinbergmedia/vst3_pluginterfaces/blob/master/vst/ivstcomponent.h?utm_source=chatgpt.com), [Code your first plug-in](https://github.com/steinbergmedia/vst3_dev_portal/blob/main/src/pages/Tutorials/Code%2Byour%2Bfirst%2Bplug-in.md?utm_source=chatgpt.com))

The third class is **sample resolution failure**. SFZ specifies that `sample=` normally names a path relative to the SFZ file, and a missing sample leaves the region unable to play. ([sample - SFZ Format](https://sfzformat.com/opcodes/sample/?utm_source=chatgpt.com), [The SFZ Format](https://sfzformat.com/legacy/?utm_source=chatgpt.com)) Before REAPER is launched I therefore parse every emitted `sample=` path, resolve it against the SFZ directory, reject escape from the approved tree, verify exact case, verify regular-file status, and hash the asset. I also resolve any `default_path` policy I allow. The upstream format permits absolute paths in sfizz for `default_path`, but WFDJ’s proposed profile should reject them to retain relocatability. ([default_path - SFZ Format](https://sfzformat.com/opcodes/default_path/?utm_source=chatgpt.com))

The fourth class is **audible silence or incorrect triggering despite valid files**. I use a generated MIDI probe containing one note per region, one velocity in every declared layer, and explicit tests around each boundary. For `lovel=1 hivel=63` and `lovel=64 hivel=127`, probes must include 1, 63, 64 and 127 because those bounds are inclusive. ([lovel / hivel - SFZ Format](https://sfzformat.com/opcodes/lovel/?utm_source=chatgpt.com)) For pitched maps I probe `lokey`, `pitch_keycenter`, and `hikey`; for one-shots I use short MIDI notes to confirm note-off is ignored as specified by `loop_mode=one_shot`. ([loop_mode - SFZ Format](https://sfzformat.com/opcodes/loop_mode/?utm_source=chatgpt.com), [lokey / hikey - SFZ Format](https://sfzformat.com/opcodes/lokey/?utm_source=chatgpt.com)) For hi-hats I render open→closed and closed→open sequences separately because choke direction is musically meaningful and implemented through `group`/`off_by`. ([offby - SFZ Format](https://sfzformat.com/opcodes/offby/?utm_source=chatgpt.com), [group - SFZ Format](https://sfzformat.com/opcodes/group/?utm_source=chatgpt.com))

The fifth class is **GUI/file-dialog failure on Linux**. If interactive sfizz selection appears inert, missing `zenity` is an upstream-documented cause. ([FAQ - SFZTools](https://sfztools.github.io/sfizz/faq/)) In WFDJ headless mode, the recovery is not “install a desktop”: it is to use the prevalidated preset/project state path. GUI dependencies belong in a workstation authoring image, not the render worker.

I use a two-stage smoke test to separate engine faults from REAPER-host faults. Stage A invokes the standalone sfizz renderer when available:

```bash
sfizz-render \
  --sfz /srv/wfdj/instruments/kit01/kit.sfz \
  --midi /srv/wfdj/tests/kit01-probe.mid \
  --wav /srv/wfdj/tests/out/kit01-engine.wav
```

The upstream standalone renderer documents exactly the required SFZ/MIDI/WAV relationship; current sfizz builds enable the renderer by default unless configured otherwise. ([sfizz-render](https://github.com/sfztools/sfizz-render/?utm_source=chatgpt.com), [Build - SFZTools](https://sfztools.github.io/sfizz/development/build/?utm_source=chatgpt.com)) Stage B runs the actual REAPER host artifact:

```bash
reaper -renderproject /srv/wfdj/tests/kit01-smoke.rpp
```

The `-renderproject` command is an official Cockos command-line facility for rendering a project and quitting. ([REAPER Old Versions 1.x](https://www.reaper.fm/download-old.php?ver=1x&utm_source=chatgpt.com), [REAPER Old Versions 3.x](https://www.reaper.fm/download-old.php?ver=3x&utm_source=chatgpt.com)) The two outputs are not required to be bit-identical, because host block size, routing, output configuration and plugin/standalone settings can differ; the deterministic acceptance test should instead assert duration, channel count, non-silence in expected windows, silence where mappings should not fire, peak bounds, and—if WFDJ requires stronger reproducibility—an audio-feature or PCM hash under a completely frozen environment. That acceptance scheme is a **proposed WFDJ procedure**, not an upstream test result.

Safe state round-tripping completes the recovery loop. I capture the pristine track with `GetTrackStateChunk()`, restore it into a fresh project with `SetTrackStateChunk()`, save, close, reopen, render the same MIDI probe, then compare acceptance metrics. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp.html)) I likewise call `TrackFX_GetPreset()` after `TrackFX_SetPreset()` and record the result in the job manifest. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp.html)) A state artifact graduates to WFDJ production only when this cold-start round trip succeeds in the pinned render image.

The final operational rule is simple: **SFZ text is the source of truth for instrument mapping; samples are content-addressed assets; VST3 state is opaque; REAPER projects/presets are reproducible host artifacts; and the render image—not an assumed upstream “latest”—is the deployment unit.** Upstream `sfizz` is now archived at `1.2.3`, so any future WFDJ adoption of forks, distro patches or downstream maintenance branches should be treated as a new compatibility baseline and rerun the complete opcode, choke, path-resolution, preset-round-trip and headless-render suite before promotion. ([sfizz Releases](https://github.com/sfztools/sfizz/releases?utm_source=chatgpt.com), [sfizz-ui Releases](https://github.com/sfztools/sfizz-ui/releases?utm_source=chatgpt.com))