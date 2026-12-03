# Private Vital preflight input

Obtain the Linux Vital Basic package directly from Vital Audio under its terms.
Keep its plugin and factory media private; do not commit them, upload them to CI,
or bake them into an image. Extract the `Vital.vst3` bundle on the Linux build
host. Record the SHA-256 of its single Linux module independently, then run:

```sh
export WFDJ_VITAL_VST3_DIR=/absolute/private/path/Vital.vst3
export WFDJ_VITAL_SHA256="$(sha256sum "$WFDJ_VITAL_VST3_DIR/Contents/x86_64-linux/Vital.so" | cut -d' ' -f1)"
GHCR_OWNER=ontrackmarketing-ai bash pod/build.sh --no-push
```

Confirm the filename from the actual bundle before hashing. Preflight mounts the
bundle read-only into its disposable offline container and checks the module
digest and shared libraries. This does not install or persist the bundle for a
studio session, establish redistribution rights, validate factory content, or
prove REAPER can load it. The runtime needs a separately approved private mount
at the same scan path and a real REAPER scan and preset test.
