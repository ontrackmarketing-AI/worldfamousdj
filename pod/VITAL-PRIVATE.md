# Private studio preflight inputs

Use the owner-controlled Cockos Linux x86-64 REAPER 7.35 archive with SHA-256
`543d95513654622fbbac3086d63a0495a8db7f12e2ada990c30ad48030e9b8f2`.
Set `WFDJ_REAPER_ARCHIVE` to its absolute local path for preflight. A studio pod
loads the same verified archive from `/workspace/private-vendor/reaper-linux.tar.xz`
before starting REAPER. The installer preserves the complete runtime and its
included EULA. Registry builds use the private mount and publish the image with
`/opt/REAPER` empty. The separate `REAPER_EMBED_FOR_DIAGNOSTIC=1` switch is for
local or disposable `--no-push` diagnostics.

Use the owner-approved Linux Vital Basic 1.0.7 package under Vital Audio's terms.
Keep its plugin and factory media private; do not commit them, upload them to CI,
or bake them into an image. Extract the `Vital.vst3` bundle on the Linux build
host. Verify its Linux module matches the approved pin in `versions.lock`, then run:

```sh
export WFDJ_REAPER_ARCHIVE=/absolute/private/path/reaper735_linux_x86_64.tar.xz
export WFDJ_VITAL_VST3_DIR=/absolute/private/path/Vital.vst3
sha256sum "$WFDJ_VITAL_VST3_DIR/Contents/x86_64-linux/Vital.so"
GHCR_OWNER=ontrackmarketing-ai bash pod/build.sh --no-push
```

The expected module digest is `47491a97ad38be906962b5640debae00953e0dab0b5e8017f83d37f2d356c3e8`. Preflight mounts the
bundle read-only into its disposable offline container and checks the module
digest, shared libraries, and actual REAPER scan and instantiation. Use the private
volume below for the running studio. Test the intended patches in the same REAPER
version and retain their load and render evidence separately.

For a studio session, an operator can provision the same bundle on the attached
private `/workspace` volume as `/workspace/private-vendor/Vital.vst3.tar.gz`.
The tarball must contain exactly a top-level `Vital.vst3` directory (with no
links or special files). From its parent directory, create and record it with:

```sh
tar -czf Vital.vst3.tar.gz Vital.vst3
sha256sum Vital.vst3.tar.gz
```

Set `WFDJ_VITAL_ARCHIVE_SHA256` to that recorded lowercase digest in the pod's
authorized configuration. Before REAPER starts, the root entrypoint copies the
archive locally, verifies its digest and the pinned module, safely extracts it and installs the bundle
under `/usr/local/lib/vst3/Vital.vst3` with root-owned, non-writable files. An
absent digest leaves the bundle absent; a configured missing or invalid archive
fails startup. This does not mark the DSH profile verified or prove REAPER load,
preset compatibility, or a licence. The licensed source and private volume must
be controlled by the operator, and content must not enter a public image.

REAPER is also proprietary. Its evaluation is subject to Cockos's terms, and
image distribution requires review of the applicable [distribution agreement](https://www.cockos.com/reaper/dist-agreement.php).
Do not treat a local evaluation as authorization to publish its executable or a
licence key in a registry image.
