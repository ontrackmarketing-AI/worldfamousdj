#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
if WORKSPACE_DIR="$tmp/full" bash "$root/pod/tools/seed_volume.sh" >"$tmp/full.log" 2>&1; then
  echo 'full seed falsely succeeded' >&2; exit 1
fi
test ! -e "$tmp/full"
WORKSPACE_DIR="$tmp/dry" bash "$root/pod/tools/seed_volume.sh" --dry-run --separation-only > "$tmp/dry.log"
test ! -e "$tmp/dry"
mkdir -p "$tmp/bad/hf/checkpoints/audio-separator"
printf bad > "$tmp/bad/hf/checkpoints/audio-separator/model_bs_roformer_ep_317_sdr_12.9755.ckpt"
if WORKSPACE_DIR="$tmp/bad" bash "$root/pod/tools/seed_volume.sh" --separation-only > "$tmp/bad.log" 2>&1; then
  echo 'bad checkpoint falsely succeeded' >&2; exit 1
fi
grep -q 'digest mismatch' "$tmp/bad.log"
mkdir -p "$tmp/bad-btc/hf/checkpoints/btc"
printf bad > "$tmp/bad-btc/hf/checkpoints/btc/btc_model_large_voca.pt"
if WORKSPACE_DIR="$tmp/bad-btc" bash "$root/pod/tools/seed_volume.sh" --btc-only > "$tmp/bad-btc.log" 2>&1; then
  echo 'bad BTC checkpoint falsely succeeded' >&2; exit 1
fi
grep -q 'BTC checkpoint digest mismatch' "$tmp/bad-btc.log"
# Fake the downloader to exercise path, pin and manifest handling without
# presenting this fixture as a real model download.
mkdir -p "$tmp/fake"
cat > "$tmp/fake/huggingface_hub.py" <<'PY'
import json
from pathlib import Path

def snapshot_download(repo_id, revision, allow_patterns, local_dir=None):
    if repo_id == "taejunkim/allinone":
        import os
        p = Path(os.environ["HF_HOME"]) / "hub" / "models--taejunkim--allinone" / "snapshots" / revision
        p.mkdir(parents=True, exist_ok=True)
        for i in range(8):
            (p / f"harmonix-fold{i}-fixture.pth").write_text("fixture")
        return str(p)
    p = Path(local_dir)
    (p / "request.json").write_text(json.dumps({"repo": repo_id, "revision": revision}))
    for name in ("config.json", "model.bin", "tokenizer.json"):
        (p / name).write_text("fixture")
PY
WORKSPACE_DIR="$tmp/whisper" PYTHONPATH="$tmp/fake" bash "$root/pod/tools/seed_volume.sh" --whisper-only > "$tmp/whisper.log"
model_dir="$tmp/whisper/hf/checkpoints/whisperx/large-v3-turbo"
grep -q '0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf' "$model_dir/request.json"
(cd "$model_dir" && sha256sum --check --status SHA256SUMS)
WORKSPACE_DIR="$tmp/allin1" PYTHONPATH="$tmp/fake" bash "$root/pod/tools/seed_volume.sh" --allin1-only > "$tmp/allin1.log"
test -s "$tmp/allin1/hf/hub/models--taejunkim--allinone/snapshots/379e5fd010b3fdd0ee8381ff8cbcfa51d70b5c19/harmonix-fold0-fixture.pth"
echo 'seed modes, pinned Whisper/allin1 fixtures and BTC digest checks: PASS'
