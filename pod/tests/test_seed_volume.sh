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
echo 'seed preflight full-seed refusal, dry-run and digest mismatch: PASS'
