#!/usr/bin/env bash
# Offline checks required before the image can be published or used for a trial.
set -euo pipefail

source /opt/studio/versions.lock
failed=0
missing() {
  echo "Preflight failed: $*" >&2
  failed=1
}

if [[ ! -x /opt/REAPER/reaper && -f /run/wfdj-reaper-archive.tar.xz ]]; then
  bash /opt/wfdj/tools/install-private-reaper.sh /run/wfdj-reaper-archive.tar.xz "$REAPER_SHA256" \
    || missing 'private REAPER archive installation failed'
fi
for binary in /opt/REAPER/reaper /usr/local/bin/wfdj-dsh /usr/local/bin/wfdj-master-reaper runpodctl tailscale tailscaled ffmpeg ffprobe; do
  command -v "${binary}" >/dev/null || missing "missing executable ${binary}"
done

ffmpeg_release="$(ffmpeg -version 2>/dev/null | sed -nE '1s/^ffmpeg version ([0-9]+)\..*/\1/p' || true)"
if [[ ! "${ffmpeg_release}" =~ ^[0-9]+$ ]] || (( ffmpeg_release < ${FFMPEG_MIN_VERSION%%.*} )); then
  missing "FFmpeg ${FFMPEG_MIN_VERSION} or later is required"
fi
if ! ffmpeg -hide_banner -filters 2>/dev/null | grep ' subtitles ' >/dev/null; then
  missing 'FFmpeg subtitles filter (libass) is unavailable'
fi
probe_dir="$(mktemp -d)"
probe_video="${probe_dir}/probe.mp4"
printf '1\n00:00:00,000 --> 00:00:00,200\nprobe\n' > "${probe_dir}/probe.srt"
if ! ffmpeg -v error -f lavfi -i 'color=black:s=64x64:r=10:d=0.2' -vf "subtitles=${probe_dir}/probe.srt" -c:v libx264 -y "${probe_video}" \
  || ! ffprobe -v error -select_streams v:0 -show_entries stream=codec_name -of csv=p=0 "${probe_video}" | grep -qx h264 \
  || ! ffmpeg -v error -i "${probe_video}" -f null -; then
  missing 'FFmpeg H.264 encode/decode probe failed'
fi
probe_wav="${probe_dir}/soxr.wav"
if ! ffmpeg -v error -f lavfi -i 'sine=frequency=440:sample_rate=48000:duration=0.2' \
  -af 'aresample=resampler=soxr:precision=28' -ar 44100 -ac 2 -c:a pcm_s24le -y "${probe_wav}" \
  || ! ffprobe -v error -select_streams a:0 -show_entries stream=codec_name,sample_rate,channels -of csv=p=0 "${probe_wav}" \
    | grep -qx 'pcm_s24le,44100,2'; then
  missing 'FFmpeg soxr normalization to 44.1 kHz stereo PCM24 failed'
fi
rm -rf "${probe_dir}"

for plugin in SurgeXT Vital sfizz lsp-plugins AirwindowsConsolidated; do
  bundle="/usr/local/lib/vst3/${plugin}.vst3"
  if [[ "${plugin}" == SurgeXT ]]; then
    bundle='/usr/local/lib/vst3/Surge XT.vst3'
  fi
  binary="$(find -L "${bundle}" -type f -name '*.so' -print -quit 2>/dev/null || true)"
  if [[ "${plugin}" == lsp-plugins ]]; then
    binary=/usr/local/lib/vst3/lsp-plugins.vst3/Contents/x86_64-linux/lsp-plugins.so
  elif [[ "${plugin}" == Vital ]]; then
    binary=/usr/local/lib/vst3/Vital.vst3/Contents/x86_64-linux/Vital.so
  fi
  if [[ -z "${binary}" || ! -s "${binary}" ]]; then
    missing "missing VST3 binary for ${plugin}"
  elif ! ldd "${binary}" > /tmp/wfdj-vst3-ldd.txt 2>&1 || grep -q 'not found' /tmp/wfdj-vst3-ldd.txt; then
    cat /tmp/wfdj-vst3-ldd.txt >&2
    missing "unresolved VST3 shared libraries for ${plugin}"
  fi
  if [[ "${plugin}" == Vital && -n "${binary}" && -s "${binary}" ]]; then
    if ! printf '%s  %s\n' "${VITAL_SHA256}" "${binary}" | sha256sum --check --status; then
      missing 'Vital module does not match the approved 1.0.7 pin'
    fi
  fi
done

python - <<'PY' || missing 'Python image dependencies are incomplete'
from importlib.metadata import PackageNotFoundError, version

packages = ('vllm', 'transformers', 'matchering')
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
for module in vllm transformers matchering; do
  python -c 'import importlib, sys; importlib.import_module(sys.argv[1])' "${module}" \
    || missing "Python import failed: ${module}"
done
/opt/wfdj/mir/bin/python -c 'from audio_separator.separator import Separator; from audio_separator.utils.cli import main; from demucs.pretrained import get_model; from whisperx import load_model, load_align_model; import onnxruntime, torch, torchaudio; from importlib.metadata import version; assert torch.__version__ == "2.8.0+cu128" and torchaudio.__version__ == "2.8.0+cu128" and all(version(n) == v for n, v in (("audio-separator", "0.30.2"), ("demucs", "4.0.1"), ("whisperx", "3.3.1"), ("onnxruntime", "1.22.1")))' \
  || missing 'isolated separation and WhisperX imports failed'
/opt/wfdj/mir/bin/python -c 'import hashlib, pathlib, whisperx; p = pathlib.Path(whisperx.__file__).parent / "assets/pytorch_model.bin"; assert hashlib.sha256(p.read_bytes()).hexdigest() == "0b5b3216d60a2d32fc086b47ea8c67589aaeb26b7e07fcbe620d6d0b83e209ea"' \
  || missing 'WhisperX bundled VAD checkpoint is missing or mismatched'
/opt/wfdj/python311/venv/bin/python -c 'import allin1, madmom, torch, natten; from importlib.metadata import version; from natten.functional import natten1dav, natten1dqkrpb, natten2dav, natten2dqkrpb; assert torch.__version__ == "2.0.0+cpu" and version("allin1") == "1.1.0" and version("natten") == "0.14.6+torch200cpu"' \
  || missing 'isolated allin1 CPU dependencies are incomplete'

if (( failed == 0 )); then
  WFDJ_REAPER_PROBE_VITAL=1 bash /opt/wfdj/tools/probe-reaper-vst3.sh || missing 'offline REAPER plugin scan/load failed'
fi
exit "${failed}"
