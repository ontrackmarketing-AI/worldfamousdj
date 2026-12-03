# December 3 private studio qualification evidence

The authorized procedural mix is 64 seconds, mono PCM16 at 44.1 kHz, 5,644,844 bytes, SHA-256 `3d9a56da7ada30bc51a9033d7f39d529c2b5eeb16da24be08ec52948cae0d1e5`. The production upload validator accepted it locally. The production upload and GPU job have not run.

## Actual separation and analysis

The Windows diagnostic used the integrated stage code through `80138de` (equivalent separation code in release `1bbb97b`), RTX 5060 Ti 16 GiB, Torch/TorchAudio 2.8.0+cu128, audio-separator 0.30.2, HTDemucs 4.0.1, ONNX Runtime 1.22.1 and FFmpeg 9.0.1. A real CUDA tensor calculation passed. After the shallow package import missed a dependency, the real Separator import failed on missing `onnxruntime`; the explicit pin and deeper import passed locally and are in release `22110c0`. The root's WSL package installation was interrupted by the intermittent WSL service and produced no Linux CUDA result.

The production normalization function reported −21.3 LUFS and 64,000 ms. Both production separation wrappers ran with stub mode disabled, BS-RoFormer in 27.922 seconds and HTDemucs in 16.343 seconds. All five encoded FLACs decoded with FFmpeg and measured 64.000 seconds, stereo 44.1 kHz and 24 bits. Local outputs are in `.tmp/dec3-win-separation`. These timings cover only the separation steps under that local environment.

| Stem | Bytes | SHA-256 |
| --- | ---: | --- |
| Vocals | 19,888 | `e47c8d8aa3b5bf2d41f4af43f7dcc166058cf9f6bd84b0b01de986373d2b190e` |
| Instrumental | 1,428,399 | `e4d987962da088a3fe4e51fedb87153f4afc978a2c1d14dd7fe5d0b08c56643e` |
| Drums | 2,445,996 | `e6f2d08e43c457a795a3b9acdd3080fcf4a8bb9edff9a061526069762a6bb6c3` |
| Bass | 2,000,278 | `8703559236c79139e6494960664cb255587ec61ddff1ed52568bfacffba2873e` |
| Other | 2,208,120 | `9500f078f01c3aff1328fe21863b9dae4d1aef6d7369dd594e3df994828f6ff7` |

BS-RoFormer checkpoint was verified at SHA-256 `5b84f37e8d444c8cb30c79d77f613a41c05868ff9c9ac6c7049c00aefae115aa`. The four cached HTDemucs SHA-256 values were `f3cf25b222c4eed7cd49dd8b2c9597d50c18bd154090f7b919cfa5f93cf22c49`, `ef3bcb9c8b40d14ae5d51b6db2587339cc12c6b77c0be151ce6d69002e087bf2`, `e57c48e6b0e38af4f7118d7bd08c49f0a0c0edf7d09143bdd902ea0d237303e6` and `ba3fe64ae8ef66ac9a4857222ce48efbdc5eb3ad375cb79dd13debee5aaa4066`.

Linux [run 47217865217](https://github.com/ontrackmarketing-AI/worldfamousdj/actions/runs/47217865217) used release `c275970` to verify the source digest, seed model weights, normalize and run the production allin1 wrapper with networking disabled. It reported 125 BPM, 134 beats and five segments in 63.076 seconds. The earlier direct Demucs test bypassed stereo normalization and failed on overlapping tensor memory from mono expansion. A second test lacked runner FFmpeg. The corrected run fed the production-normalized stereo WAV.

All five allin1 sections were labeled `intro`; the structural boundary at 31,880 ms is close to the designed 32,000 ms drop. The local real stems and measured envelope at that boundary showed +6.96 dB mix, +18.31 dB bass, +21.08 dB sub-bass and +1.95 kick onsets/s. The automatic detector returned no drop under the specified §8.2 label filter. The approved fixture can use a real human highlight as allowed by §15.2, once the normal card path represents that highlight as a human section. Key detection on actual RoFormer instrumental output returned A minor, 8A, confidence 0.594. This combined diagnostic used different operating systems and no R2, application embeddings, production rows or qualified image digest.

## Private REAPER and Vital

The downloaded Linux Vital Basic ZIP contained a 1.0.7 VST3. The ZIP and extracted/repacked VST3 are staged owner-only on `ttt-ci` in `$HOME/.local/share/wfdj/private-vendor/`. Linux module SHA-256 `47491a97ad38be906962b5640debae00953e0dab0b5e8017f83d37f2d356c3e8`; private VST3 archive SHA-256 `bf7d27653d04cdda48cf6706a7be0ecbde9f9153074335f0a2498d734b4eca0b`. The explicitly requested REAPER 7.86 download was also moved there. It matched `c2f9d8616bd1dc6175993b82451e1c6e352c6761e7ae6d72400a3f3dfb03bedb`.

A disposable Linux network and mount namespace loaded only this Vital module using hashed official REAPER builds. The first dependency scan found missing `libsecret-1.so.0`, which informed `libsecret-1-0` in the candidate. Private Xvfb then needed the packaged `xkbcomp`; a private overlay supplied it without host installation. Both REAPER 7.35 and 7.86 instantiated the plugin and rendered the same original MIDI note from its default state using explicit WAV settings. Both WAVs were stereo 44.1 kHz, 2.000 seconds, and non-silent.

| REAPER | Peak | WAV SHA-256 |
| --- | ---: | --- |
| 7.35 | −8.9 dBFS | `9465d6876faf8432852e14b5bc339c2e138ae07996becac4418807dc870e632f` |
| 7.86 | −8.7 dBFS | `753767e551949accb24c85480df79d919666d7ff543d332cf483d0dcb1518682` |

Fifty sequential new-headless-instance renders of the same 2-second original MIDI project and default patch on REAPER 7.35 exited without a dialog and decoded using FFmpeg. The final WAV in that repeat run matched SHA-256 `c00597e8b5a744ae22c6251197e6973df58c9e6625603d76c2cdc637b2f0c89a`. Bryson approved qualifying the supplied 1.0.7 bundle for release. The exact module identity is pinned in public candidate `c62433c` and the private binary remains on `ttt-ci`.

Both REAPER versions applied a native `.vstpreset` generated from the authorized Vital module's state. The same Volume parameter changed from 0.7397 to 0.2500. On REAPER 7.35 the result rendered at −39.8 dBFS, SHA-256 `2a8e854abc8f20dcc2b3751b971c79af5da4385efdf1d2d229c0367f73c8db9d`. On 7.86 it rendered at −39.7 dBFS, SHA-256 `3dae847fd6c0515a4bd3a73f424db1543226c55a84f59c697996230091a24ebd`. Both WAVs decoded. The bridge now requires REAPER to report a successful load; its former fallback reapplied the original track state unchanged. The preset test used the private standalone runner. The curated preset bank, listening sign-off, image preflight and qualified RunPod trial remain open.

The private Linux bridge probe used release `f8bbe4d`'s `wfdj_bridge.lua`, original SHA-256 `3641032dbcf6a651cad59fe80a92e1b61c3bffec6ee9ee5f9cc65dbb7259c5e9`, with only its fixed bridge directory pointed at the disposable namespace. Three real REAPER 7.35 processes generated `e25fd288-dbde-4f5c-8ad6-c46bec39bc0f`, `9b730135-2d6d-4f38-b8be-29c37331bf94` and `8896e5a7-2fe6-4e05-b838-ad70867f1f84`. The current `project_status` request passed each time and the second and third processes rejected the previous identity with `stale_bridge_instance`. Worker retry and incident handling remain unverified on the real DSH session.
