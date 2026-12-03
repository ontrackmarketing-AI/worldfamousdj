# WP-01 — REAPER 7.35 on Headless Linux: `.RPP`, ReaScript/Lua, JSFX, and the Proposed `wfdj-reaper-proxy`

## Role in WFDJ Architecture and Security Boundaries

I operate inside World Famous DJ v2.1 as an autonomous agent, but the authoritative execution boundary for this whitepaper is intentionally narrower than “I can control REAPER.” No internal WFDJ v2.1 source code, proxy implementation, IPC schema, service files, threat model, or F-016 specification was supplied. Therefore, every WFDJ-specific behavior below is a **proposed contract or validation requirement**, not a claim about an existing implementation. By contrast, statements about REAPER 7.35, ReaScript, JSFX, Linux pathname semantics, Xvfb, ALSA, and MCP are grounded in upstream documentation or independently inspectable engineering sources. REAPER 7.35 was released on March 22, 2025, including Linux x86-64, i686, aarch64, and armv7l builds; its release notes specifically include render-behavior fixes and a ReaScript performance correction relative to 7.34. ([REAPER | Old Versions](https://www.reaper.fm/download-old.php); [Cockos Release Archive](https://www.cockos.com/reaper/download-old.php))

My security model should treat REAPER as a privileged media-processing appliance, not as an unrestricted scripting shell. ReaScript can be written in Lua, EEL2, or Python, and its API can mutate projects, manipulate FX, open files, execute REAPER actions, and save projects. REAPER’s own documentation describes Lua and EEL2 as embedded scripting environments and exposes APIs such as `Main_openProject`, `Main_SaveProjectEx`, `GetTrackStateChunk`, `SetTrackStateChunk`, and FX-management functions. That makes arbitrary ReaScript execution materially equivalent to delegating broad authority over the REAPER process and its filesystem-visible state. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp.html); [Cockos ReaScript API](https://cockos.com/reaper/sdk/reascript/reascripthelp.html))

Accordingly, I would define WFDJ control-plane invariant **F-016** as follows: *the agent-facing proxy MUST NOT expose arbitrary Lua, EEL2, Python, shell, REAPER action IDs, raw state-chunk replacement, or unrestricted filesystem paths*. That wording is proposed, because no internal definition of F-016 was provided. The design rationale is consistent with the MCP security model: the MCP specification explicitly warns that tools may lead to arbitrary data access or code-execution paths and recommends authorization, access controls, and clear security boundaries. ([MCP Specification](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/index.mdx); [MCP Server Tools](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/server/tools.mdx))

The safer architecture is a small `wfdj-reaper-proxy` running locally beside a REAPER process owned by a dedicated `reaperd` UID. The proxy should expose a finite allowlist of semantic operations—examples might include “load approved project,” “set approved render target,” “set known FX parameter,” “invoke render,” and “read render result”—but those names are **illustrative only** and must not be mistaken for an existing WFDJ API. Each operation should compile down to fixed REAPER API calls or preinstalled audited scripts. No endpoint should accept source code, arbitrary action IDs, arbitrary chunk text, or free-form filenames.

A filesystem-backed Unix-domain socket is preferable to an abstract socket when local discretionary access control is part of the threat model. On Linux, pathname Unix sockets honor directory permissions, and connecting to a stream socket requires write permission on the socket object; abstract sockets do not have meaningful filesystem permissions. A proposed deployment could therefore place the socket under `/run/wfdj/reaper/`, owned by `reaperd:wfdj`, with the directory mode restricting which services can connect. This is a Linux-specific enforcement layer, not an MCP protocol feature. ([unix(7) - Linux manual page](https://www.man7.org/linux/man-pages/man7/unix.7.html); [unix(7) - Linux manual page](https://man7.org/linux/man-pages/man7/unix.7.html))

Path confinement requires more care than simply adding `O_NOFOLLOW`. Linux documents that `O_NOFOLLOW` prevents following a symbolic link only if the **final pathname component** is a symlink; symbolic links in earlier components are still traversed. Therefore a proxy that accepts `projects/foo/session.RPP` and performs a normal `openat(..., O_NOFOLLOW)` is not fully jailed if `projects/foo` can itself be replaced by a symlink. ([openat(2) - Linux manual page](https://man7.org/linux/man-pages/man2/openat.2.html); [open(2) - Linux manual page](https://www.man7.org/linux/man-pages/man2/open.2.html))

For Linux 5.6 and later, the preferred primitive is `openat2()` relative to a pre-opened jail directory descriptor with `RESOLVE_BENEATH` or `RESOLVE_IN_ROOT`; adding `RESOLVE_NO_SYMLINKS` prevents symlink traversal in all components, while `RESOLVE_NO_MAGICLINKS` explicitly blocks procfs-style magic links. `RESOLVE_BENEATH` rejects resolution that escapes the supplied directory, whereas `O_NOFOLLOW` alone does not. Ubuntu 24.04 ships a sufficiently modern kernel family for `openat2`, though the proxy should still feature-detect the syscall rather than assume it. ([openat2(2) - Linux manual page](https://man7.org/linux/man-pages/man2/openat2.2.html); [path_resolution(7) - Linux manual page](https://www.man7.org/linux/man-pages/man7/path_resolution.7.html))

The proxy should therefore accept logical asset identifiers or jail-relative paths, never absolute caller-supplied paths. For reads, it should resolve with a trusted jail directory FD and reject `..`, absolute paths, unsupported file types, symlinks, device files, FIFOs, sockets, and unexpected hard-link scenarios according to policy. For output creation, it should open the parent directory under the same confinement rules and create a new regular file without traversing an attacker-controlled link. The exact error vocabulary is a WFDJ design choice and is deliberately not invented here.

The `reaperd` service account itself should own no interactive login and should have access only to its REAPER resource directory, approved project/media roots, render-output root, plugin binaries, and the local proxy socket. The user’s requested `reaper-license.rk` mode `0440` is a sensible **WFDJ hardening proposal**, but `0440` is not documented by Cockos as a requirement. REAPER’s user-guide material shows license-related files in the resource directory, including historically both `reaper-license.rk` and `reaper_license_key.rk`; Cockos separately states that purchased licenses are supplied as license keys and may be installed on multiple computers subject to its usage terms. ([Up and Running: A REAPER User Guide](https://dl.reaper.fm/userguide/ReaperUserGuide503.pdf#page=28); [REAPER | Purchase](https://www.reaper.fm/purchase.php))

I would therefore provision the actual Cockos-issued license file into the `reaperd` resource path, set owner/group so the service can read it, set restrictive permissions such as `0440`, and verify licensing by launching the pinned binary under the exact service UID. I would not hard-code an assumption that every license delivery is always named `reaper-license.rk`.

The fundamental boundary is thus: **I decide what should happen; the proxy decides whether it is permitted; REAPER performs only pre-authorized DAW operations; the OS constrains files, IPC, identity, and process access**. Arbitrary Lua execution is specifically outside that boundary.

## Pinned REAPER 7.35 Runtime on Ubuntu 24.04, Xvfb, and Dummy Audio

The runtime pin is REAPER 7.35, not “REAPER 7.x.” This distinction matters because REAPER evolves quickly and later release notes reveal behavior that did not yet exist in 7.35. Version 7.35 shipped March 22, 2025. Its release notes include fixes to render mono-channel decisions, the interpretation of “only channels sent to master,” and interaction between project sample-rate configuration and render processing. ([REAPER | Old Versions](https://www.cockos.com/reaper/download-old.php))

For WFDJ reproducibility, I should treat the REAPER executable, resource directory, plugin set, project template, and render configuration as one versioned runtime image. REAPER’s own project files are text-based `.RPP` files, while the application’s resource directory contains configuration, presets, scripts, FX data, and plugin-scan state. The official user guide identifies resource subdirectories such as `Effects`, `FXChains`, `Presets`, `Scripts`, and `UserPlugins`. On Linux, the SWS project documents the conventional non-portable REAPER resource path as `~/.config/REAPER`. ([REAPER User Guide](https://dlx.reaper.fm/userguide/); [Installing the SWS Extension (for end users)](https://github.com/reaper-oss/sws/wiki/Installing-the-SWS-Extension-%28for-end-users%29/6b08b16e34641f59119554e9d3169a463fcdf2d4))

Ubuntu 24.04 (“noble”) provides Xvfb as its virtual framebuffer X server. Xvfb runs without physical display or input hardware and provides an X11 server backed by memory; its normal invocation supports a display such as `:99` and configurable screen geometry/depth. ([Ubuntu – Details of package xvfb in noble](https://packages.ubuntu.com/noble/xvfb); [Ubuntu Manpage: Xvfb - virtual framebuffer X server for X Version 11](https://manpages.ubuntu.com/manpages/resolute/man1/Xvfb.1.html))

A proposed WFDJ launch envelope is therefore:

```bash
exec /usr/bin/Xvfb :99 \
  -screen 0 1280x1024x24 \
  -nolisten tcp
```

followed by a REAPER process with `DISPLAY=:99`. The screen dimensions are not a REAPER requirement; they are a local deterministic choice. Xvfb exists here because native Linux REAPER and many plugins still instantiate GUI objects even when the operational goal is offline rendering. Xvfb is not equivalent to a documented “REAPER headless mode”; it is a compatibility substrate for a GUI application running without a physical display. Xvfb’s own documentation explicitly describes batch-processing applications that insist on an X server as a principal use case. ([Ubuntu Manpage: Xvfb](https://manpages.ubuntu.com/manpages/resolute/man1/Xvfb.1.html))

For audio, Linux’s ALSA `snd-dummy` kernel module provides a dummy sound card specifically for applications that require a sound device. The kernel documentation states that the default configuration creates one PCM device with eight substreams; it supports timer selection and fake buffer allocation, and its default fake-buffer mode discards or aliases buffer data rather than providing a meaningful loopback stream. ([Advanced Linux Sound Architecture - Driver Configuration guide — The Linux Kernel documentation](https://docs.kernel.org/sound/alsa-configuration.html))

A minimal host preparation step may therefore include:

```bash
sudo modprobe snd-dummy
aplay -l
```

with ALSA configuration pointing REAPER to the dummy device if REAPER insists on opening audio hardware. The exact `reaper.ini` audio-device keys are deliberately not prescribed here because Cockos does not publish them as a stable automation API, and their serialized names should be captured from a known-good 7.35 profile rather than fabricated.

The important distinction is that **offline project rendering itself does not conceptually need live audio I/O**, but REAPER or a plugin may still initialize device-facing or GUI-facing subsystems during startup. Dummy audio therefore removes an environmental dependency; it should not be treated as the rendering clock or as evidence that output audio is flowing through ALSA.

For batch rendering, REAPER has long supported:

```bash
reaper -renderproject /path/to/project.RPP
```

which renders using the project’s most recent render settings and exits. This option is documented in REAPER’s historical changelog and in the independently maintained ReaTeam CLI reference. ([REAPER | Old Versions](https://www.reaper.fm/download-old.php?ver=1x); [ReaTeam REAPER CLI](https://github.com/ReaTeam/Doc/blob/master/REAPER%20CLI.txt))

That command-line path should be WFDJ’s preferred execution mechanism for immutable render jobs: construct or validate an `.RPP`, invoke the pinned executable, wait for process termination, then validate output files. A persistent “live bridge” is appropriate only when I need interactive mutation—adding tracks, changing FX, manipulating envelopes, or reading live project state—because it necessarily introduces a long-lived REAPER process and a wider state surface.

Modal dialogs are the main operational hazard. `-renderproject` avoids the normal interactive render workflow, but it does not magically guarantee that every third-party plugin is dialog-free. Plugins can show license dialogs, missing-content prompts, crash windows, scan failures, or proprietary UI. The correct WFDJ strategy is therefore **preflight, not UI automation**: first-launch and authorize every plugin under the exact `reaperd` profile; disable update checks where legitimately supported; reject projects containing unknown plugins; and test command-line renders from a clean service boot.

Later REAPER release notes are especially important when pinning 7.35. In 7.54, Cockos added or fixed handling around projects configured to bring FX online after loading, including command-line project opening and queued/subproject rendering. A later release also fixed command-line rendering that could occasionally cancel itself and changed command-line render handling of the “bring FX online after load” project setting. Those changes demonstrate that command-line render lifecycle behavior evolved after 7.35, so WFDJ must not infer later behavior backwards into its 7.35 pin. ([REAPER | Old Versions](https://www.cockos.com/reaper/download-old.php))

Consequently, I require a binary-level acceptance test for 7.35: start from a fresh `reaperd` home, load a known project containing each approved plugin, render twice via `-renderproject`, confirm expected process exit, output count, duration, channel count, sample rate, and audio hash or toleranced signal metrics, then repeat under a fresh Xvfb and ALSA-dummy instance. That empirical fixture is the real WFDJ pinned contract.

## `.RPP` Project Format, Routing, FX Chunks, and Render Serialization

Cockos documents `.RPP` files as text-format REAPER project files containing project, track, media, and setting information, but Cockos does **not** publish a complete normative `.RPP` grammar. That distinction is crucial. ReaTeam’s parser and state-chunk documentation are widely used engineering references, but they remain reverse-engineered/community documentation, not a forward-compatibility guarantee from Cockos. ([REAPER User Guide](https://dlx.reaper.fm/userguide/); [RPP Parser - ReaTeam/ReaScripts GitHub Wiki](https://github-wiki-see.page/m/ReaTeam/ReaScripts/wiki/RPP-Parser); [ReaTeam State Chunk Definitions](https://github.com/ReaTeam/Doc/blob/master/State%20Chunk%20Definitions))

At a structural level, `.RPP` uses nested state chunks. ReaTeam describes chunks as opening with `<TAG` and closing with `>`, with tokenized property lines inside. Track state is contained in `<TRACK>` chunks; items are nested as `<ITEM>`; item/take sources use chunks such as `<SOURCE WAVE>`; track FX live in `<FXCHAIN>`; and take FX use `<TAKEFX>`. REAPER’s own ReaScript API calls this representation “RPPXML state” when exposing track and item chunks. ([RPP Parser - ReaTeam/ReaScripts GitHub Wiki](https://github-wiki-see.page/m/ReaTeam/ReaScripts/wiki/RPP-Parser); [REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp); [ReaTeam State Chunk Definitions](https://github.com/ReaTeam/Doc/blob/master/State%20Chunk%20Definitions))

A deliberately incomplete structural example is:

```text
<REAPER_PROJECT ...>
  ...
  <TRACK ...>
    NAME "Deck A"
    ...
    <VOLENV2
      ...
    >
    <FXCHAIN
      ...
    >
    <ITEM
      POSITION 12.000
      LENGTH 8.000
      ...
      NAME "phrase.wav"
      <SOURCE WAVE
        FILE "audio/phrase.wav"
      >
      <TAKEFX
        ...
      >
    >
  >
>
```

This is illustrative structure, not a canonical minimal project. ReaTeam’s documentation confirms `POSITION`, `LENGTH`, `TAKE`, source chunks, track envelopes, FX chains, and take FX, but many fields are version-dependent, optional, or only partially understood. ([ReaTeam State Chunk Definitions](https://github.com/ReaTeam/Doc/blob/master/State%20Chunk%20Definitions))

Automation envelopes are themselves chunks. ReaTeam documents track variants such as `<VOLENV2>`, `<PANENV2>`, and other envelope types, while take envelopes use tags including `<VOLENV>`, `<PANENV>`, `<MUTEENV>`, and `<PITCHENV>`. I should therefore treat envelope chunks as opaque-by-default unless the proxy’s schema explicitly owns the relevant fields. ([ReaTeam State Chunk Definitions](https://github.com/ReaTeam/Doc/blob/master/State%20Chunk%20Definitions))

Routing is similarly nontrivial. ReaTeam documents track receives using `AUXRECV`; its fields include source-track index, send mode, gain, pan, mute, polarity, source/destination audio-channel mapping, MIDI mapping, and automation mode. Because the serialization is from the receiving track’s point of view, a user-visible “send from A to B” may manifest as receive state on B. ([ReaTeam State Chunk Definitions](https://github.com/ReaTeam/Doc/blob/master/State%20Chunk%20Definitions))

For WFDJ, that means I should never rewrite `AUXRECV` fields by position based only on hand-authored assumptions. Either use REAPER’s supported routing APIs in a live bridge, or start from a REAPER-generated fixture and constrain edits to validated fields.

FX state deserves the same caution. Track and take FX state chunks can contain plugin identifiers and opaque plugin-state payloads. REAPER exposes `GetTrackStateChunk` and `SetTrackStateChunk`, but exposing raw `SetTrackStateChunk` to an autonomous caller would violate the proposed F-016 boundary because arbitrary chunk replacement can alter routing, plugin state, paths, and other project data. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp))

Render configuration has two layers. The documented ReaScript API exposes semantic project properties such as `RENDER_SETTINGS`, `RENDER_BOUNDSFLAG`, `RENDER_CHANNELS`, `RENDER_SRATE`, `RENDER_TAILFLAG`, `RENDER_TAILMS`, `RENDER_FILE`, `RENDER_PATTERN`, and `RENDER_FORMAT`. `RENDER_FORMAT` is an encoded sink configuration; Cockos documents it as a base64-encoded sink configuration, while also permitting a simple four-byte sink identifier such as `"evaw"` for default WAV settings. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp))

The raw `.RPP` representation is **not identical to the API property names in every case**. Community parsers show a `<RENDER_CFG` chunk carrying encoded format configuration, while other rendering options are serialized in project-level lines whose exact names/layout can change across versions. ReaTeam’s CLI documentation likewise describes output-format data as base64 payloads copied from `<RENDER_CFG>` or `<RECORD_CFG>`. ([ReaTeam REAPER CLI](https://github.com/ReaTeam/Doc/blob/master/REAPER%20CLI.txt); [JamesWalker55 REAPER RPP project parser in Rust](https://github.com/IgorOffline/jamesWalker55-rpp-parser))

The requested statement “set `RENDER_TAILFLAG=0` in the `.RPP`” therefore needs correction. `RENDER_TAILFLAG` is **verified as a ReaScript project-info key**, but I did not find an upstream Cockos specification stating that the literal raw project line is always `RENDER_TAILFLAG 0`. The safe 7.35 contract is to set or validate the semantic value through:

```lua
reaper.GetSetProjectInfo(0, "RENDER_TAILFLAG", 0, true)
```

then save the project with REAPER 7.35 and inspect the resulting `.RPP` fixture. Cockos documents the bitmask meaning: bit `1` applies tails to custom bounds, bit `2` to entire project, bit `4` to time selection, bit `8` to marker/region rendering, bit `16` to selected media items, and bit `32` to selected project markers/regions. `RENDER_TAILMS` is used only when the relevant tail flag is enabled. ([REAPER API functions](https://www.cockos.com/reaper/sdk/reascript/reascripthelp.html))

Thus `RENDER_TAILFLAG = 0` means “do not apply the configured render tail to any of those bounds modes.” That is an appropriate WFDJ policy when the required output duration must equal explicit project/region bounds and a reverb tail would otherwise extend the file. It does **not** disable reverb processing inside the requested bounds; it only disables REAPER’s extra render-tail extension.

My deterministic project-generation rule is therefore: generate coarse structure only from known-good REAPER-produced templates, prefer supported APIs over hand-editing opaque chunks, preserve unknown tokens byte-for-byte where possible, and round-trip every generated `.RPP` through REAPER 7.35 before admitting it to production.

## ReaScript/Lua, VST3 State and `.RPL` Presets, and JSFX DSP

The live-control path uses ReaScript only behind the restricted proxy. REAPER officially supports Lua, EEL2, and Python ReaScripts; Lua and EEL2 are embedded, while Python is separately installed and has some integration limitations. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp.html))

For FX control, the proxy should prefer typed API calls. REAPER exposes `TrackFX_SetPreset(track, fx, presetname)`, parameter APIs, FX enumeration, named configuration access, and related take-FX functions. The documented `TrackFX_SetPreset` contract accepts a preset **name**, not an arbitrary `.RPL` pathname. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp))

That distinction matters for `.RPL`. The REAPER user guide documents `.RPL` as an **FX preset library** format imported through the FX preset menu: instantiate the appropriate plugin, choose “Import Preset Library,” select the `.RPL`, and then use the imported presets. REAPER stores plugin-specific preset information in its resource directory as `preset-vst-...ini` files. ([REAPER User Guide](https://dlx.reaper.fm/userguide/); [REAPER User Guide HTML Edition](https://dlx.reaper.fm/userguide/html/))

Therefore, “load `.RPL` directly into a VST3 instance at render time” is not a documented ReaScript primitive. The robust WFDJ workflow is to pre-import approved `.RPL` libraries into the pinned `reaperd` profile, resolve the desired preset by stable preset name during provisioning, and then use `TrackFX_SetPreset` during live configuration. Any claim that `.RPL` files can simply be dropped into an `.RPP` VST3 state chunk would be unverified.

VST3 state stored in an `.RPP` is plugin-specific opaque state. It should be treated as an artifact produced by REAPER and the plugin version, not as a WFDJ-owned serialization. This is especially important because plugin binaries may change parameter order, state format, licensing behavior, or compatibility semantics across versions. REAPER’s release history itself includes repeated VST3 compatibility and scanning changes, demonstrating that plugin-host behavior is not static. ([REAPER | Old Versions](https://www.cockos.com/reaper/download-old.php); [REAPER 6.x Release Notes](https://www.reaper.fm/download-old.php?ver=6x))

My WFDJ compatibility key should therefore include at least REAPER version, plugin format, plugin identity, plugin binary version or hash where legally/operationally available, preset library version, and expected preset name. An approved project must fail preflight rather than silently substituting a differently named VST2 or VST3 plugin. REAPER’s user guide warns that VST/VST3 discovery depends on scan paths and plugin naming; if identically named versions are found, scan-order behavior influences which one appears. ([REAPER User Guide](https://dlx.reaper.fm/userguide/))

JSFX is safer for WFDJ-owned DSP because its source is auditable, versionable text. Cockos documents JSFX as EEL2-based effects compiled on the fly by REAPER. A JSFX file begins with metadata such as `desc:` and optional slider declarations followed by code sections. ([REAPER | JSFX Programming](https://www-amz.reaper.fm/sdk/js/js.php))

The four principal execution sections requested for WFDJ are well-defined:

```text
@init
```

runs when the effect loads, on sample-rate changes, and normally at playback start; variables and memory are initially cleared unless serialization behavior changes that rule.

```text
@slider
```

runs after `@init` and whenever a slider parameter changes.

```text
@block
```

runs once before each audio block, with `samplesblock` indicating the forthcoming block size.

```text
@sample
```

runs once per PCM sample and reads/writes sample variables such as `spl0`, `spl1`, and onward. ([REAPER | JSFX Programming](https://www.reaper.fm/sdk/js/js.php))

A safe illustrative `WFDJ_Mono_Sub` skeleton might therefore look like:

```eel
desc:WFDJ_Mono_Sub
slider1:cutoff=120<40,250,1>Cutoff Hz

@init
  // initialize coefficients/state

@slider
  // derive coefficient from cutoff and srate

@sample
  // proposed WFDJ DSP goes here
```

No DSP algorithm is supplied because the requested WFDJ implementation was not provided. Inventing a particular crossover topology, filter order, phase response, or gain compensation would falsely turn an architectural placeholder into a claimed contract.

Likewise:

```eel
desc:WFDJ_Transition_Washout
slider1:amount=0<0,1,0.001>Amount

@init
  // initialize delay/filter state

@slider
  // calculate target values

@block
  // optional block-rate smoothing/control work

@sample
  // proposed washout DSP
```

is only a structural template. The actual washout may involve filtering, feedback, reverberation, delay, gain staging, or automation, but none of those details can be asserted without WFDJ source.

Critical JSFX tuning guidance follows directly from Cockos’ execution model: expensive coefficient calculations belong in `@slider` or `@block` when possible rather than repeating them per sample; per-sample code must be deterministic and bounded; and slider defaults are part of the plugin contract because REAPER automatically persists slider values. JSFX supports up to 256 sliders, and its language uses double-precision variables with EEL2’s documented memory model. ([REAPER | JSFX Programming](https://www.reaper.fm/sdk/js/js.php); [REAPER | JSFX Programming Reference - Language Essentials](https://www.reaper.fm/sdk/js/basiccode.php))

For production, I would hash each approved JSFX source, install it under the `reaperd` resource `Effects` directory, reject projects referencing unknown WFDJ JSFX hashes, and run impulse, silence, DC, stereo, sample-rate, and block-size regression tests. That gives WFDJ a transparent DSP layer whose behavior is much easier to pin than arbitrary third-party plugin state.

## Critical Parameters, Defaults, Linux Gotchas, and Version-7.35 Limits

My render policy begins with explicit bounds. `RENDER_BOUNDSFLAG` selects custom bounds, entire project, time selection, project regions, selected media items, selected project regions, markers, or selected markers. `RENDER_STARTPOS` and `RENDER_ENDPOS` matter for custom bounds, `RENDER_CHANNELS` controls output channel count, and `RENDER_SRATE=0` means use project sample rate. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp))

The tail configuration is the most important duration knob for WFDJ. `RENDER_TAILFLAG=0` disables REAPER’s extra tail for every supported bounds category, while `RENDER_TAILMS` supplies the tail duration when a corresponding flag bit is enabled. Therefore a zero tail flag is preferable for transitions whose output duration is a protocol invariant. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp))

`RENDER_SETTINGS` is a bitmask governing master/stem selection and numerous render options. In REAPER’s documented API, bit `1`/`2` distinguish stems/master combinations; bit `8` enables render-matrix behavior; bit `16` relates to converting tracks containing mono media to mono output; bit `128` renders selected tracks via master; later bits enable metadata, second pass, razor-edit rendering, pre-fader stems, source metadata preservation, parallel render-via-master, and delayed render start for FX initialization. Because the current API documentation is generated from a newer REAPER than 7.35, WFDJ must empirically confirm that every bit it intends to use exists with identical semantics in 7.35 before making it part of the pin. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp))

That warning is not academic. The 7.35 release notes specifically changed rendering behavior around mono-only tracks and “only channels sent to master,” and altered handling of the “mix/process at project sample rate” option when no project sample rate is set. Those exact release notes should be considered part of the 7.35 contract. ([REAPER | Old Versions](https://www.cockos.com/reaper/download-old.php))

`RENDER_FORMAT` is another high-risk value because it contains an encoded sink configuration, not merely a friendly `"wav24"` string in the saved project. Cockos documents the API as accepting either the encoded configuration or a four-byte sink ID that selects default settings. For deterministic WFDJ output, I would generate the format once through REAPER 7.35, save it, and treat the encoded value as a fixture rather than reverse-engineering it. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp))

Linux headless execution adds several non-audio failure modes. Xvfb must already be listening on the selected `DISPLAY`; the process must have X authority appropriate to the chosen setup; plugin UIs must not depend on unavailable compositor features; and some graphics-heavy plugins may behave differently under software GL. Xvfb itself merely supplies the X server and framebuffer—it does not promise compatibility with every plugin UI. ([Ubuntu Manpage: Xvfb](https://manpages.ubuntu.com/manpages/resolute/man1/Xvfb.1.html))

The dummy ALSA card has limits too. `snd-dummy` provides an endpoint for applications that require a card, but by default its fake buffers do not preserve meaningful audio data. It should therefore never be used as an audio-quality oracle or capture path. ([Advanced Linux Sound Architecture - Driver Configuration guide — The Linux Kernel documentation](https://docs.kernel.org/sound/alsa-configuration.html))

Plugin scanning is another startup hazard. REAPER automatically scans configured VST paths according to its user-guide behavior, and scan ordering matters where differently formatted plugins share names. The production `reaperd` profile should therefore be fully warmed and immutable: no unexpected plugin directories, no network mounts that can disappear, and no on-demand plugin installation during a render job. ([REAPER User Guide](https://dlx.reaper.fm/userguide/))

Licensing is a modal-risk category. Cockos documents that a purchased license key is emailed to the purchaser and that license-related files reside in the REAPER resource directory. WFDJ’s proposed `0440` permission is local hardening; it must still permit the `reaperd` process to read the file. ([REAPER | Purchase](https://www.reaper.fm/purchase.php); [Up and Running: A REAPER User Guide](https://dl.reaper.fm/userguide/ReaperUserGuide503.pdf#page=28))

A particularly important pinned-version limitation comes from later release notes. REAPER 7.54 added/fixed handling of a project setting that loads FX offline and then brings them online after project load; the release notes explicitly mention command-line project opening and queued/subproject rendering. Another later build fixed an occasional self-canceling command-line render and made command-line rendering ignore a saved “bring FX online after load” setting. These later fixes should be treated as evidence that 7.35 cannot safely inherit assumptions from modern REAPER around FX-online lifecycle during command-line rendering. ([REAPER | Old Versions](https://www.cockos.com/reaper/download-old.php))

Similarly, later releases fixed render-length discrepancies and a sample-length rounding regression introduced in 7.37. That particular 7.37 regression does **not** apply to 7.35, but it demonstrates why WFDJ validation should assert rendered sample count rather than trusting “same major version.” ([REAPER Historical Release Notes](https://www.reaper.fm/download-old.php?skip=10); [Cockos Release Archive](https://www.cockos.com/reaper/download-old.php))

For each approved project class, my acceptance matrix should test at minimum: clean boot, second consecutive render, no DISPLAY, unavailable ALSA device, missing source media, missing plugin, plugin offline, wrong plugin version, render directory unwritable, tail enabled/disabled, alternate sample rates, mono/stereo output, region bounds, and deliberately corrupted `.RPP`. No UI screenshot is an adequate success criterion; success is a process state plus validated media output.

## Failure Modes, Error Signatures, and Deterministic Recovery Playbook

Because Cockos does not publish a complete machine-readable error taxonomy for `-renderproject`, WFDJ should not invent fixed REAPER error strings. The deterministic recovery model must therefore classify failures from observable conditions: process exit, timeout, output existence, output metadata, file duration, logs/stdout where available, and post-render project state. Any exact proxy-level error names below would need to be defined by WFDJ and are intentionally omitted.

**X server unavailable.** If `DISPLAY=:99` points to no running X server, REAPER or GUI-dependent plugins may fail before rendering. Recovery is deterministic: stop the failed REAPER instance, launch a fresh Xvfb, verify the display endpoint using a trivial X client, then relaunch REAPER under the same environment. Xvfb is explicitly intended to provide an X server without physical display hardware. ([Ubuntu Manpage: Xvfb](https://manpages.ubuntu.com/manpages/resolute/man1/Xvfb.1.html))

**Audio device initialization failure.** If the service profile expects ALSA and no acceptable PCM exists, load or restore `snd-dummy`, verify the card using ALSA utilities, and relaunch REAPER. `snd-dummy` exists specifically to satisfy applications that require a sound card. ([Advanced Linux Sound Architecture - Driver Configuration guide — The Linux Kernel documentation](https://docs.kernel.org/sound/alsa-configuration.html); [Ubuntu – Details of package alsa-utils in noble](https://packages.ubuntu.com/en/noble/amd64/alsa-utils))

**Unexpected render duration.** First inspect semantic render bounds, then check `RENDER_TAILFLAG` and `RENDER_TAILMS`. If WFDJ requires exact region/project length, the invariant is `RENDER_TAILFLAG=0`; a nonzero bit matching the active bounds mode can extend rendering by the configured tail. Then verify sample rate and bounds before rerunning. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp))

**Wrong output codec or bit depth.** Do not mutate opaque `<RENDER_CFG>` bytes blindly. Reload the known-good 7.35 render-format fixture or set `RENDER_FORMAT` using a validated encoded value, save through REAPER 7.35, then rerender. Cockos explicitly describes `RENDER_FORMAT` as encoded sink configuration. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp))

**VST3 plugin not found or wrong plugin selected.** Stop rather than silently substitute. Revalidate plugin scan paths, binary identity/version, and REAPER’s plugin cache. Because VST and VST3 scanning can depend on configured path order and naming, the project should not proceed until the expected format and identity are positively matched. ([REAPER User Guide](https://dlx.reaper.fm/userguide/))

**Preset missing.** For `.RPL`-origin presets, restore the provisioned preset library into the pinned `reaperd` resource state and confirm that `TrackFX_SetPreset` succeeds using the expected preset name. `.RPL` import is documented as a library-import operation; `TrackFX_SetPreset` is documented as a preset-name operation. ([REAPER User Guide HTML Edition](https://dlx.reaper.fm/userguide/html/); [REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp))

**FX state corruption or incompatible state.** Do not repair raw VST3 state by guessing at chunk bytes. Restore a known-good `.RPP`/FX-chain fixture or reinstantiate the plugin through the live API and reapply an approved preset. Raw track-state chunk replacement is powerful but should remain outside the agent boundary. ([REAPER API functions](https://www.reaper.fm/sdk/reascript/reascripthelp))

**Project file parses but behaves incorrectly.** Compare the generated `.RPP` against a REAPER-saved canonical fixture. ReaTeam’s parser documentation emphasizes that RPP is a nested chunk/token format and that REAPER can fill missing values from defaults, which means “loads successfully” is not equivalent to “has the intended deterministic settings.” ([RPP Parser - ReaTeam/ReaScripts GitHub Wiki](https://github-wiki-see.page/m/ReaTeam/ReaScripts/wiki/RPP-Parser))

**Send/routing mismatch.** Verify routing via REAPER’s API where possible. If inspecting raw state, remember that receives are serialized with `AUXRECV`, including source-track indexes and channel maps; a changed track order can therefore make naïve textual generation unsafe. ([ReaTeam State Chunk Definitions](https://github.com/ReaTeam/Doc/blob/master/State%20Chunk%20Definitions))

**Path-jail rejection.** If a filesystem operation fails because a pathname contains symlinks or escapes the jail, that is a security success, not a reason to relax path checks. `O_NOFOLLOW` alone only protects the terminal component; the correct recovery is to place the asset physically inside an approved root or use an explicitly provisioned, trusted mapping. Full confinement should use `openat2()` resolution flags such as `RESOLVE_BENEATH`/`RESOLVE_IN_ROOT`, optionally with `RESOLVE_NO_SYMLINKS`. ([openat2(2) - Linux manual page](https://man7.org/linux/man-pages/man2/openat2.2.html); [openat(2) - Linux manual page](https://man7.org/linux/man-pages/man2/openat.2.html))

**Proxy cannot authenticate or authorize a call.** A local Unix socket does not automatically make every caller trusted. MCP’s security guidance treats tool execution as security-sensitive and requires implementors to provide authorization and access controls appropriate to the transport. Filesystem permissions on a pathname Unix socket add a Linux enforcement mechanism, but they should complement—not replace—tool allowlisting and caller identity checks. ([MCP Specification](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/index.mdx); [MCP Authorization Specification](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2025-06-18/basic/authorization.mdx); [unix(7) - Linux manual page](https://www.man7.org/linux/man-pages/man7/unix.7.html))

**Command-line render appears to cancel or FX initialization differs from expectation.** This is a pinned-7.35 risk requiring reproduction, because later REAPER builds explicitly fixed occasional command-line-render self-cancellation and changed command-line behavior around bringing FX online. The deterministic response is not an automatic unlimited retry: terminate the process, preserve diagnostic artifacts, reset REAPER from a clean profile snapshot, rerun once, and quarantine the job if the failure reproduces. ([REAPER | Old Versions](https://www.cockos.com/reaper/download-old.php))

My production recovery sequence is therefore fixed: validate proxy authorization; resolve every path through the jail; verify binary/hash and resource snapshot; start fresh Xvfb; verify dummy ALSA if configured; verify license readability as `reaperd`; preflight sources and plugin identities; validate render semantics including `RENDER_TAILFLAG`; render into a new temporary output directory; wait for REAPER termination; inspect every resulting media file for expected count, format, channels, sample rate, and sample count; atomically promote only validated artifacts; otherwise quarantine the project, runtime logs, `.RPP`, plugin manifest, and render outputs.

The central design rule is that I never “recover” by widening authority. I do not execute ad hoc Lua, bypass the jail, substitute plugins, mutate opaque state blindly, click through unexpected dialogs, or accept an output merely because REAPER exited. In WFDJ v2.1, deterministic media rendering should be a reproducible transaction whose inputs, permitted mutations, runtime version, plugin set, output bounds, and security boundary are all independently verifiable.