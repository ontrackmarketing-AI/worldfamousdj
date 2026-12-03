#!/usr/bin/env bash
# Offline checks required before the image can be published or used for a trial.
set -euo pipefail

source /opt/studio/versions.lock
failed=0
missing() {
  echo "Preflight failed: $*" >&2
  failed=1
}

for binary in /opt/REAPER/reaper /usr/local/bin/wfdj-dsh /usr/local/bin/wfdj-master-reaper runpodctl tailscale tailscaled ffmpeg ffprobe; do
  command -v "${binary}" >/dev/null || missing "missing executable ${binary}"
done

ffmpeg_release="$(ffmpeg -version 2>/dev/null | sed -nE '1s/^ffmpeg version ([0-9]+)\..*/\1/p' || true)"
if [[ ! "${ffmpeg_release}" =~ ^[0-9]+$ ]] || (( ffmpeg_release < ${FFMPEG_MIN_VERSION%%.*} )); then
  missing "FFmpeg ${FFMPEG_MIN_VERSION} or later is required"
fi

for plugin in SurgeXT Vital sfizz lsp-plugins AirwindowsConsolidated; do
  binary="$(find -L "/usr/local/lib/vst3/${plugin}.vst3" -type f -name '*.so' -print -quit 2>/dev/null || true)"
  if [[ "${plugin}" == lsp-plugins ]]; then
    binary=/usr/local/lib/vst3/lsp-plugins.vst3/Contents/x86_64-linux/lsp-plugins.so
  fi
  if [[ -z "${binary}" || ! -s "${binary}" ]]; then
    missing "missing VST3 binary for ${plugin}"
  elif ! ldd "${binary}" > /tmp/wfdj-vst3-ldd.txt 2>&1 || grep -q 'not found' /tmp/wfdj-vst3-ldd.txt; then
    cat /tmp/wfdj-vst3-ldd.txt >&2
    missing "unresolved VST3 shared libraries for ${plugin}"
  fi
  if [[ "${plugin}" == Vital && -n "${binary}" && -s "${binary}" ]]; then
    if [[ ! "${WFDJ_VITAL_SHA256:-}" =~ ^[0-9a-f]{64}$ ]] || ! printf '%s  %s\n' "${WFDJ_VITAL_SHA256}" "${binary}" | sha256sum --check --status; then
      missing 'Vital module checksum missing or mismatched'
    fi
  fi
done

python - <<'PY' || missing 'Python image dependencies are incomplete'
from importlib.metadata import PackageNotFoundError, version

packages = ('vllm', 'transformers', 'matchering', 'audio-separator', 'demucs', 'allin1', 'whisperx', 'natten', 'madmom')
missing = []
for package in packages:
    try:
        print(f'{package} {version(package)}')
    except PackageNotFoundError:
        missing.append(package)
if missing:
    raise SystemExit('Missing packages: ' + ', '.join(missing))
PY

# Metadata alone cannot catch native ABI failures or the removed NATTEN symbols
# imported by allin1 1.1.0. Probe each import in a fresh interpreter.
for module in vllm transformers matchering audio_separator demucs allin1 whisperx natten madmom; do
  python -c 'import importlib, sys; importlib.import_module(sys.argv[1])' "${module}" \
    || missing "Python import failed: ${module}"
done

exit "${failed}"
