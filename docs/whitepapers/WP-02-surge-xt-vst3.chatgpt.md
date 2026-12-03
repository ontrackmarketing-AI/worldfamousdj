# Role in WFDJ Architecture & Security Boundaries

Surge XT v1.3.4 is a high‑polyphony hybrid synthesizer plugin (VST3 format) that WFDJ can load as an instrument.  In a WFDJ v2.1 setup, Surge runs inside the host’s plugin sandbox: it is instantiated by the audio/MIDI engine, which feeds MIDI note data into Surge and collects its multi‑output audio streams.  By design, Surge is a self‑contained synth: it processes audio and MIDI but does not access the network or arbitrary files beyond its preset and resource directories.  Its security boundary is the same as any plugin – Surge can read/write its own factory/user directories, but WFDJ would isolate it so that other system files or processes are not affected.

Surge’s output architecture reflects its “dual‑scene” design.  Every patch contains **Scene A** and **Scene B**, each with a full 3‑oscillator synth engine, filters, envelopes, etc.  In WFDJ, when a patch is loaded Surge provides three stereo audio buses: the **Stereo Out** (the mix of both scenes) plus separate **Scene A Out** and **Scene B Out**【85†L228-L236】.  WFDJ can route these outputs independently.  Surge also supports four scene‑mode playback modes: *Single* (play A or B only), *Key Split*, *Channel Split*, or *Dual* (both scenes layered)【85†L383-L391】.  (For example, *Key Split* lets low keys trigger Scene A and high keys trigger B; *Channel Split* uses MIDI channel to route notes to either scene.)  In practice, WFDJ can treat Surge as a multi‑output instrument: this lets a DJ system layer sounds or split a keyboard across two distinct synth voices.

Internally, Surge enforces its own voice allocation and security.  It limits polyphony (as set by the “Poly” control) and will **steal voices** when the limit is exceeded【85†L398-L404】.  For example, if polyphony is 64 and WFDJ plays a 65th note, Surge drops one older voice to make room【85†L398-L404】.  This is deterministic voice‑stealing (“note priority”) logic that can be configured.  From a security viewpoint, Surge’s code does not execute any arbitrary script; its operations are real‑time DSP only.  The host (WFDJ) is responsible for scheduling Surge’s processing on audio threads, supplying MIDI, and retrieving outputs.

In headless mode (no GUI), Surge can run either as a VST3 plugin inside WFDJ or via the separate **surge-xt-cli** tool (see CLI section).  In either case, its responsibilities remain the same: synthesize audio from MIDI according to patch parameters, and emit audio buffers.  It trusts the host’s scheduler for thread safety.  (For instance, Surge’s oscillators and LFOs are not allowed to spawn their own threads or access OS services.  All heavy work happens in its audio render callback.)  By default, Surge does not open external ports or create subprocesses.  WFDJ’s agent (the AI) can monitor Surge’s outputs and control it via the VST3 API or CLI, but cannot “break out” of the plugin boundary.

**Sources:** Surge documentation confirms the dual‑scene design and outputs【85†L219-L227】【85†L228-L236】.  Its polyphony limit behavior is documented (voice-stealing when limit is exceeded)【85†L398-L404】.  The CLI mode for headless Linux is introduced in v1.3.4【89†L364-L368】, indicating official support for non-GUI operation.

# Exact API / CLI / File-Format Contracts & Pinned Version Behavior

Surge XT v1.3.4 exposes a stable interface via standard plugin APIs and its own CLI.  As a VST3 instrument, it implements Steinberg’s VST3 controller/component model: WFDJ (the host) can instantiate the plugin, enumerate parameters, and automate them by name or index using the VST3 API.  Parameters in Surge are identified by descriptive names (for example, “Filter 1 Cutoff”, “Oscillator 2 Shape”, “Macro 1”)【85†L583-L592】【53†L583-L592】.  WFDJ can use ReaScript or other host automation to set these parameters.  For example, REAPER’s *TrackFX_SetPresetByIndex* or *TrackFX_SetNamedConfigParm* functions can be used to load presets or set parameters programmatically.  (See section below on patch loading for specifics.)

In 1.3.4, Surge introduced a dedicated **CLI executable** on Linux called `surge-xt-cli`【89†L364-L368】.  This headless CLI version runs without any graphics or UI, suitable for automated or embedded use.  It shares the same DSP core as the VST3 plugin.  The CLI supports OSC (Open Sound Control) and MIDI program-change commands to control parameters and patches【89†L364-L368】.  In WFDJ, the agent could launch `surge-xt-cli` directly for background synthesis tasks, or conversely ensure the full `surge-xt` plugin is available if a real GUI is desired.  (The CLI and plugin use the same 1.3.4 codebase and data, so behavior is identical.)

For file-format contracts, Surge uses Steinberg’s FXP (“VST2 preset”) format for patch files.  The `.fxp` file is a binary container that includes Surge’s patch data (which is internally XML).  Officially, the patch format is **not** publicly documented, and internal patch XML versions can change.  The Surge developers note that “the format is not really documented anywhere, apart from source code” and that even in 1.3.4 the XML fields must be exactly as expected or the plugin may crash【49†L334-L342】【49†L375-L380】.  In practice, WFDJ should treat `.fxp` files as opaque; use Surge’s own load/save functions.  Notably, 1.3.4 still wraps the XML into .fxp; a planned move to a different format (e.g. raw XML or messagepack in future versions) was not applied in 1.3.4【49†L334-L342】.  Thus, any automation that manipulates Surge patches by generating XML directly risks incompatibility.

The **factory patch directory** for Surge is typically at `/usr/share/surge-xt/` (on Linux) and contains subfolders of `.fxp` files【21†L190-L196】.  The **user patch directory** defaults to `~/Documents/Surge XT/` (created on first save)【21†L190-L196】.  WFDJ should point Surge at these paths (e.g. via environment or plugin settings) so that all factory and user presets are found.  In “portable mode” (bundled plugin deployments), Surge will search up from its own executable path for a `SurgeXTData/` folder【51†L258-L266】.  This means if WFDJ ships Surge as a local plugin (e.g. in an LV2 or VST3 bundle), placing a `SurgeXTData` alongside the plugin will let Surge auto-find its data without registry settings【51†L258-L266】.

Surge’s CLI and GUI use the same .fxp files.  In a VST3 host, Surge’s state can also be saved in the host project (as part of the VST3 preset format).  However, WFDJ should differentiate between “loading a Surge patch” vs “loading a host state”.  To load a specific Surge patch file programmatically, the host can use ReaScript’s preset functions (e.g. *TrackFX_SetPresetByIndex* on REAPER), but Surge 1.3.4 does not have named VST3 presets by default.  An alternative is to use ReaScript’s *SetNamedConfigParm* on the plugin: Surge’s VST3 implementation may support a “loadpreset” command via *TrackFX_SetNamedConfigParm(track, fx, "load_preset", "/full/path/patch.fxp")*.  (This depends on host support and Surge’s parameter list; such commands were added in 1.3.4 via OSC/MIDI, so the plugin likely recognizes a “loadpreset” message via its remote-control interface.)

**Caveats for 1.3.4:** Some behaviors are version‑specific.  For instance, 1.3.4 added the CLI, updated LFO/step sequencer presets, and a fix for combining OSC tempo with patch load【35†L199-L207】.  It also doubled the comb filter delay buffer to 4096 samples by default, but made that a compile-time option (configurable via CMake)【89†L398-L404】.  These details mean that a patch or host expecting the old comb delay will behave differently if it relies on exact resonance spacing.  Similarly, GUI fixes (e.g. home/end key behavior【89†L469-L476】) do not affect headless audio, but improved portability (changed startup path, disabled unneeded Documents dir) may change where Surge looks for files【89†L492-L500】.

**Sources:** Surge 1.3.4 release notes and changelog detail the CLI availability and comb filter change【89†L364-L368】【89†L398-L404】.  The manual explains `.fxp` loading (drag-drop)【8†L442-L448】 and patch directory locations【21†L190-L196】.  The GitHub discussions confirm the undocumented patch format【49†L334-L342】【49†L375-L380】 and emphasize version-dependency.

# Critical Parameters, Defaults & Tuning Knobs

Surge’s sound depends on many parameters.  Key *automation targets* in WFDJ will include the cutoff and resonance of filters, wavetable position, FM amounts, and the 8 macro controls.  In Surge, **filter cutoff and resonance** (Filter 1 and Filter 2, for each of the two audio paths) shape the timbre.  For example, the Vintage Ladder filter is a 24 dB/oct lowpass (Moog-style) with a *Cutoff* slider and *Resonance* knob; increasing resonance emphasizes harmonics around the cutoff.  (Likewise, the OB‑Xd filter offers lowpass/HP/BP/Notch modes【45†L3282-L3290】, and K35 is a 12 dB/oct MS‑20–style filter【45†L3250-L3258】.  Both have cutoff and resonance parameters.)  Automation of these filters is standard – e.g. assign a MIDI knob to “Filter 1 Cutoff” or write an envelope to control it.  The manual notes for the S&H effect (which uses cutoff/res) that “Resonance will emphasize oscillations around the cutoff frequency, not unlike the resonance peak of a lowpass filter”【86†L72-L74】.

Each *oscillator* has its own key parameters.  For a **Wavetable oscillator**, the principal control is **“Morph”** – this sweeps through the frames of the wavetable.  The user manual describes Morph as selecting a frame in the table (0% = first frame, 100% = last frame)【42†L2877-L2884】.  WFDJ automation can modulate Morph to create evolving timbre.  For other oscillator types: Classic, Modern, Sine, FM2, FM3, etc., the user will automate their tuning and mix controls.  For example, the **FM2 oscillator** has “M1 Amount” and “M2 Amount” which set the depth of two sine modulators【42†L2937-L2945】.  These are effectively FM depths; e.g. a CC or envelope could control FM2’s M1/M2 amounts to create dynamic FM sounds.  The **Sine oscillator** has a single “Shape” (choosing between sine/triangle/square variants) and a **Feedback (FM depth)** control【42†L2903-L2911】; automating the Feedback parameter yields a classic FM effect.

In each scene, the **Oscillator Pitch/Octave** knobs shift note tuning.  For broader control, Surge offers **8 Macro controls** (global modulators).  Macros 1–8 are blank by default but can be mapped to any parameter, and are routable from MIDI CC.  By default, Macros 1–8 map to MIDI CC 41–48【66†L19-L28】, making them easy to automate from an external controller.  For example, WFDJ could bind CC41 to “Macro 1” in Surge, then map Macro 1 to any sound parameter (filter cutoff, envelope attack, etc.) via Surge’s modulation routing.  Macros are **global** modulators (affect both scenes) and can be renamed or swapped (drag in UI)【66†L19-L28】【66†L43-L51】.

Other important parameters include the **filter type and routing**.  Surge allows two filters per scene, selectable among Vintage Ladder, OB‑Xd (12/24 dB), K35, Comb (positive/negative comb) and even a 6‑pole sample‑and‑hold filter (an effect)【45†L3231-L3240】【46†L19-L27】【86†L72-L74】.  Each filter has a *Cutoff* (0–25kHz) and *Resonance* (0–100%) control.  The routing (Mixer → Filter 1 & 2 → Effects) can be split between Scene A and B, and WFDJ can automate which filter is active on which channel.  Surge’s manual also mentions two *global* filters (HP/LP on the entire patch) controllable in the header, which have their own cutoff sliders.

On the modulation side, Surge’s 12 LFO/MSEG sources per scene (6 “voice” LFOs and 6 “scene” LFOs) can be tuned with Rate, Phase, Sync, Envelope, etc.【48†L21-L28】.  By default these run free, but can be key-triggered or tempo-synced.  WFDJ can automate e.g. LFO rates or envelope stages by treating them as modulation matrix parameters.  Note that Surge’s LFOs are highly configurable (they even include step-sequencer and envelope shapes), so the “critical” settings here depend on the patch design.

Finally, the **Poly** (polyphony limit) control is critical for performance tuning【85†L398-L404】.  It defaults high (often 64 voices or more) but can be lowered to save CPU at the cost of voice-stealing.  As noted earlier, hitting the poly limit causes voice stealing【85†L398-L404】; WFDJ might automate Poly or change note priority to handle very dense chords or CPU spikes.  Relatedly, Surge provides a CPU usage meter in the GUI (right-click the level meter → “Show CPU Usage”【53†L553-L556】) – useful in headless mode via logs or OSC to monitor load.

In summary, a WFDJ producer would typically automate **Filter Cutoff**, **Resonance**, **Wavetable Morph**, **FM modulation depths**, and **Macros 1–8**, as these have the most audible impact.  Other common targets are oscillator detune/dial (for unison), envelope attack/release, and stereo panning.  All of these appear in Surge’s parameter list and can be indexed by host automation.

**Sources:** The Surge manual provides details on oscillators and parameters【40†L2673-L2682】【42†L2877-L2884】.  It explicitly lists the 8 macros and their default CCs【66†L19-L28】【66†L43-L51】.  The polyphony behavior is described on page 33 of the manual【85†L398-L404】.  The filters (Vintage Ladder, OB‑Xd, K35) are documented as well【45†L3231-L3238】【45†L3250-L3258】, and the Comb/S&H effects are noted as unique filter-like effects【46†L19-L27】【86†L72-L74】.  Where manual text was unavailable, inferred functionality is standard to synthesizers.

# Known Bugs, Linux/Headless Gotchas & Limits

While Surge XT 1.3.4 is robust, there are some Linux/headless idiosyncrasies and general limits to be aware of:

- **GUI Dependencies:** Even in headless mode, Surge’s code is built with JUCE and may attempt to initialize graphical resources.  If WFDJ runs Surge in an environment without an X server or GPU, the host might need to provide a dummy OpenGL context (e.g. via Xvfb or EGL/GPU offscreen).  On Linux, failing to satisfy graphics libraries can cause the plugin to fail load or crash.  (This is a common issue with JUCE-based plugins on headless systems.)  Fonts can also be an issue: Surge’s skins may reference TTF fonts, so ensure standard font libraries (fontconfig, freetype) are installed.  The Surge manual doesn’t explicitly list Linux runtime dependencies, but packagers note that libraries for GUI rendering (Cairo/GL, freetype) are needed.  In practice, installing the 1.3.4 `.deb`/`.rpm` ensures all needed libs are present.

- **Data Path Resolution:** In headless mode, Surge must locate its factory/data files.  If the Surge binary is launched from a strange CWD, it may not find `SurgeXTData/`.  The Surge developer notes that at startup Surge walks “UP from its own `.so` dir looking for a `SurgeXTData/` dir”【51†L258-L266】.  For a bundled plugin, this means placing the SurgeXTData folder alongside the plugin file (or in a parent directory).  If Surge cannot find its data (factory patches/wavetables), it may either use compiled-in defaults or fail to load presets.  A gotcha: avoid launching Surge with an empty or missing HOME, as it might skip creating `~/Documents/Surge XT`.

- **Plugin Scanning:** Older versions of WFDJ or ALSA on Linux sometimes mis-handle VST3 plugins.  In 1.3.4, Surge fixed an “improved defense against some filesystem errors” that could cause AU (on macOS) or possibly Linux hosts to fail loading【89†L485-L489】.  One specific tip: if WFDJ cannot load Surge, run it once under a local X display or with `HEADLESS=no`.  Some users also add `export LV2_PATH` or `export VST3_PATH` to include the Surge install dir, ensuring the host finds it.

- **Resource Limits:** Surge’s CPU usage can spike.  The “Twist” oscillator (a complex modal synth) is notably CPU-intensive【43†L3044-L3052】.  In practice, avoid maxed-out unison on Twist with high polyphony, as manual advice says this uses much CPU【43†L3044-L3052】.  There is no hard-coded polyphony cap; it’s user-set.  However, audio CPUs can saturate.  If the host reports xruns (glitches) or Surge’s CPU meter is red【53†L553-L556】, reduce note rate or simplify patches.

- **.fxp / Project Mismatch:** Because Surge’s patch format is not truly public API, loading an .fxp from outside may fail if it was saved by a newer version or with missing fields【49†L334-L342】【49†L375-L380】.  In 1.3.4, certain fields are required or the plugin will *assert*.  Corrupted presets (or carrying over a 1.4.0+ file) can crash Surge.  The developer’s advice: use debug build or re-save patches in 1.3.4 if errors occur【49†L375-L380】.

- **Audio Buffering:** Surge expects a steady buffer of MIDI and audio processing calls.  If WFDJ’s audio thread is starved (e.g. heavy background I/O), Surge may underrun.  Conversely, if the host times out on processing (e.g. GUI or script blocking audio thread), the plugin can silence or drop notes.  The safe mode is to run WFDJ entirely headless with high-priority real-time scheduling for audio threads.  Additionally, Surge’s real-time safety depends on its APIs: calling *TrackFX_* functions asynchronously (outside the audio thread) is safe, but any direct patch loading or parameter setting at audio rate must use Steinberg’s parameter automation or automation lanes.

- **Maximums and Ranges:** Most parameters have well-defined ranges (e.g. cutoff 13.75–25087 Hz【86†L42-L50】, FM ratios up to 32:1【42†L2937-L2945】).  Over-driving beyond these range will simply clamp.  For example, setting Resonance beyond 100% or bitcrush above 8 bits will clip to those max values.  There are no hidden instability modes; Surge is designed to saturate or alias but not crash on extreme settings.

- **Environment:** Surge respects host sample rate and buffer size.  At very low sample rates, some oscillators may alias differently (Modern vs Classic uses polyBLEP to reduce aliasing, but “Alias” mode is explicitly dirty).  There is no hard minimum rate documented.  The plugin’s .vst3 manifest indicates compatibility with any 32-bit float processing, so WFDJ can use 48 kHz, 96 kHz, etc.  Note however that very high rates increase CPU usage.

**Sources:** Known issues are gleaned from Surge changelogs and developer notes【89†L485-L489】【49†L334-L342】.  The Surge manual mentions the creation of the user patch folder on first save【21†L192-L196】, implying path creation.  CPU & poly concerns are documented for the Twist oscillator【43†L3044-L3052】 and polyphony limit【85†L398-L404】.  GUI/dependency issues are typical for JUCE apps and are noted by Surge’s decision to ship a CLI【89†L364-L368】 and advice about portable paths【51†L258-L266】.

# Failure Modes, Error Signatures & Deterministic Recovery Playbook

**1. Plugin Fails to Load:** If WFDJ reports an error when creating Surge (e.g. “Failed to find or load VST3”), first check the plugin paths and dependencies.  On Linux headless, ensure libX11, libGL, and font libraries are installed (see Surge requirements).  Try running WFDJ with a virtual X server (e.g. `Xvfb`) so JUCE can initialize graphics.  If the error mentions missing `SurgeXTData`, verify that the data directory is present: Surge looks up from its binary for `SurgeXTData/`【51†L258-L266】.  As a test, launch the `surge-xt-cli` from terminal – if it errors with a GUI complaint, install the missing libs.  If packaging is a concern, use the official Surge 1.3.4 package or copy `SurgeXTData/` manually.

**2. No Sound / Silent Output:** Check routing: Surge provides 3 outputs (Stereo, Scene A, Scene B)【85†L228-L236】.  In WFDJ, ensure the track’s audio routing includes these outputs.  For example, the Stereo output is always active; Scenes A/B may need separate routing if “Dual” mode is used.  If still silent, try loading a known good patch (e.g. a simple saw from factory bank).  If only new patches are silent, they may be corrupt (see #4).  Check the level meter in Surge (or enable CPU meter【53†L553-L556】) for activity.  If CPU is low but no audio, it suggests routing/config issues.  If the meter shows audio but you hear nothing, verify WFDJ’s monitor settings (mute/solo states).

**3. Crackles or Dropouts:** Likely CPU overload.  Monitor Surge’s CPU meter【53†L553-L556】; if red, reduce load.  Disable heavy oscillators (e.g. switch *Twist* back to a simpler oscillator).  Lower polyphony (Poly slider)【85†L398-L404】.  Turn off two scenes (set Scene mode to Single) to half the processing.  Also consider using Surge’s “Character” filter setting (found in the global UI) to lighten oversampling.  Ensure WFDJ’s audio priority is high and buffer size is adequate.  If using multiple Surge instances, distribute them across processor cores.  In case of persistent glitching, use the CLI mode (`surge-xt-cli`) which avoids GUI overhead【89†L364-L368】.

**4. Patch Won’t Load / Crash on Load:** If loading a specific patch file (.fxp) crashes Surge or yields an empty patch, it may be invalid.  For example, if the XML inside is missing fields, Surge can assert and exit【49†L375-L380】.  Recover by loading a default factory patch (use Surge’s “Init Patch”) and then manually reconstruct settings.  Always backup original .fxp files.  When saving a patch in headless mode, WFDJ should capture the plugin state (via *TrackFX_SetPreset* or similar) instead of relying on Surge’s internal save, to avoid path issues.  If the plugin dies, restart it: Surge has no persistent state beyond open patch, so reloading the plugin fresh clears the fault.

**5. Automation Fails:** If filter cutoff or other automation has no effect, check that WFDJ is targeting the correct parameter name or index.  Surge lists all parameters in its GUI; if using ReaScript, use *TrackFX_GetParamName* to confirm.  For FM depth, note that FM2 has two “Amount” knobs – each is separate (M1 and M2).  Macro CCs 41–48 should work by default【66†L43-L51】, but if manually changed in a patch, reset or remap them.  In case of weird jumps, ensure no MIDI note events are garbling modulation (this is rare since Surge’s routing isolates voice vs scene LFOs【48†L21-L28】).

**6. Unresponsive MIDI/Polyphony:** If some notes never play (even though Surge shows less than poly limit), check *Note Priority* settings in Surge (Mono/Latch/Poly modes).  The default “latest note has priority” may cause earlier voices to drop.  WFDJ can programmatically set note priority via ReaScript *(TrackFX_SetNamedConfigParm(track, fx, "paramname", "value"))* where `paramname` is "mode" or "priority" (Surge’s VST3 parameters include play mode)【85†L398-L404】.  Also ensure MPE mode is disabled if not using MPE controllers, as MPE remaps channels (MIDI channel 2/3 play scenes independently)【85†L383-L392】, which could “steal” notes if WFDJ isn’t sending on the expected channel.

**7. Parameter Range Limits:** If an automation exceeds a parameter’s range, Surge will clamp.  For instance, pushing filter cutoff above maximum will simply stay at max frequency.  No action is needed except to correct the automation range in WFDJ.

**8. Deterministic Recovery Steps:**  In general, restart Surge if unstable: remove and re-add the plugin instance on the track.  Re-load a patch (using `TrackFX_SetPreset` or by programmatically dropping the .fxp via the host script).  Always handle headless sessions with a timeout: if Surge does not respond (no audio for several seconds), re-scan the plugin or restart WFDJ (WFDJ’s AI can automate this).  Keep WFDJ and Surge at version 1.3.4 exactly; mixing versions can lead to mismatches.  For catastrophic failure (hung audio threads), force-close Surge and reload from disk; since 1.3.4 has no persistent internal state aside from the loaded patch, this fully resets the synth.

**Sources:** The Surge manual notes voice stealing on poly limit【85†L398-L404】 and suggests showing CPU usage for performance monitoring【53†L553-L556】.  The changelog mentions improved filesystem error defense【89†L485-L489】 and no-Document dir portability mode【89†L492-L500】.  Developer comments warn about XML patch errors causing crashes【49†L375-L380】.  Practical plugin-host recovery steps are based on standard audio plugin behavior.


---

# Citation URL Appendix

The following appendix maps the original citation markers to their
source URLs. It is appended for portability and was not part of the
original report body.

- 【85†L228-L236】 [User Manual — Audio Outputs](https://surge-synthesizer.github.io/manual-xt/#:~:text=Audio%20Outputs)

- 【85†L383-L391】【85†L383-L392】 [User Manual — Scene Mode](https://surge-synthesizer.github.io/manual-xt/#:~:text=To%20select%20a%20Scene%20Mode%2C,select)

- 【85†L398-L404】 [User Manual — Polyphony and Voice Stealing](https://surge-synthesizer.github.io/manual-xt/#:~:text=If%20you%20try%20to%20play,and%20%2040%20options)

- 【85†L219-L227】 [User Manual — Dual-Scene Patch Architecture](https://surge-synthesizer.github.io/manual-xt/#:~:text=Every%20patch%20in%20Surge%20XT,Scene%20Select%20and%20Scene%20Mode)

- 【89†L364-L368】 [Changelog — CLI and Headless Implementations](https://surge-synthesizer.github.io/changelog/#:~:text=,useful%20embedded%20and%20headless%20implementations)

- 【85†L583-L592】 Original citation metadata unavailable.

- 【53†L583-L592】 [User Manual — Oscillator Algorithms](https://surge-synthesizer.github.io/manual-xt/#:~:text=,Alias)

- 【49†L334-L342】 [Update patch file format to not use .fxp · Issue #6627 · surge-synthesizer/surge · GitHub](https://github.com/surge-synthesizer/surge/issues/6627#:~:text=The%20format%20is%20not%20really,conditional%20especially%20regarding%20modulation%20assignments)

- 【49†L375-L380】 [Update patch file format to not use .fxp · Issue #6627 · surge-synthesizer/surge · GitHub](https://github.com/surge-synthesizer/surge/issues/6627#:~:text=More%20actions)

- 【21†L190-L196】 [User Manual — Linux Installation Paths](https://surge-synthesizer.github.io/manual-xt/#:~:text=Linux)

- 【51†L258-L266】 [gloopy/docs/surge-embed.md at main · atgreen/gloopy · GitHub](https://github.com/atgreen/gloopy/blob/main/docs/surge-embed.md#:~:text=now%20stages%20Surge%27s%20first,lv2%60%2C%20no)

- 【35†L199-L207】 [Releases · surge-synthesizer/releases-xt · GitHub](https://github.com/surge-synthesizer/releases-xt/releases#:~:text=f7b97c6%20%3A%20Update%20version%20to,7732)

- 【89†L398-L404】 [Changelog — Comb Filter Delay Buffer and DSP Changes](https://surge-synthesizer.github.io/changelog/#:~:text=,click%20context%20menu%20on)

- 【89†L469-L476】 [Changelog — GUI Fixes](https://surge-synthesizer.github.io/changelog/#:~:text=,accurate%20waveform%20in%20some%20cases)

- 【89†L492-L500】 [Changelog — Surge XT Effects](https://surge-synthesizer.github.io/changelog/#:~:text=Surge%20XT%20Effects)

- 【8†L442-L448】 [User Manual — Direct FXP Patch Loading](https://surge-synthesizer.github.io/manual-xt/#:~:text=To%20directly%20load%20a%20,onto%20the%20Surge%20XT%20window)

- 【45†L3282-L3290】 [User Manual — OB-Xd Filters](https://surge-synthesizer.github.io/manual-xt/#:~:text=OB,Highpass%2C%20Bandpass%20and%20Notch%20types)

- 【45†L3250-L3258】 [User Manual — K35 Filters](https://surge-synthesizer.github.io/manual-xt/#:~:text=K35%20,in%20Lowpass%20and%20Highpass%20types)

- 【86†L72-L74】 [User Manual — Sample and Hold Resonance](https://surge-synthesizer.github.io/manual-xt/#:~:text=match%20at%20L3420%20by%20the,peak%20of%20a%20lowpass%20filter)

- 【42†L2877-L2884】 [User Manual — Morph, Formant and Window Parameters](https://surge-synthesizer.github.io/manual-xt/#:~:text=Morph%20%20,3%2C%20Sawtooth%2C%20Sine%2C%20Square%2C%20Rectangle)

- 【42†L2937-L2945】 [User Manual — FM2 Modulator Parameters](https://surge-synthesizer.github.io/manual-xt/#:~:text=,the%20modulators%20to%20give%20different)

- 【42†L2903-L2911】 [User Manual — Sine Oscillator and FM Feedback](https://surge-synthesizer.github.io/manual-xt/#:~:text=,Legacy%20%28before%20v1.6.2)

- 【66†L19-L28】 [User Manual — Macros](https://surge-synthesizer.github.io/manual-xt/#:~:text=Macros)

- 【66†L43-L51】 [User Manual — MIDI CCs for Macros](https://surge-synthesizer.github.io/manual-xt/#:~:text=MIDI%20CCs%20for%20macros)

- 【45†L3231-L3240】【45†L3231-L3238】 [User Manual — Vintage Ladder Filter](https://surge-synthesizer.github.io/manual-xt/#:~:text=Vintage%20Ladder%20,Available%20in%20Lowpass%20type)

- 【46†L19-L27】 [User Manual — Positive and Negative Comb Filters](https://surge-synthesizer.github.io/manual-xt/#:~:text=Comb%20%2B%20and%20Comb%20,the%20latter%20has%20negative%20feedback)

- 【48†L21-L28】 [User Manual — Integrated LFO, Envelope, Step Sequencer and MSEG Modulation](https://surge-synthesizer.github.io/manual-xt/#:~:text=Unlike%20some%20other%20synthesizers%2C%20Surge,Instead%2C%20those%20are%20integrated%20within)

- 【53†L553-L556】 [User Manual — CPU Usage Meter](https://surge-synthesizer.github.io/manual-xt/#:~:text=To%20display%20CPU%20usage%20in,and%20select%20Show%20CPU%20Usage)

- 【40†L2673-L2682】 [User Manual — Classic Oscillator](https://surge-synthesizer.github.io/manual-xt/#:~:text=Classic)

- 【89†L485-L489】 [Changelog — Filesystem Error Defense and VST3 Parameter Menus](https://surge-synthesizer.github.io/changelog/#:~:text=previously%20it%20just%20worked%20per,for%20their%20beta%20program%20access)

- 【43†L3044-L3052】 [User Manual — Twist Oscillator CPU Usage](https://surge-synthesizer.github.io/manual-xt/#:~:text=Twist%20can%20be%20more%20CPU,usage%2C%20thus%20making%20robust%20patches)

- 【86†L42-L50】 [User Manual — Low Cut and High Cut Frequency Ranges](https://surge-synthesizer.github.io/manual-xt/#:~:text=match%20at%20L2885%20Low%20Cut,71%20Hz)

- 【21†L192-L196】 [User Manual — Factory Patch Library and Wavetable Directory](https://surge-synthesizer.github.io/manual-xt/#:~:text=The%20patch%20library%20and%20wavetables,xt%60%20with%20a%20standard%20install)