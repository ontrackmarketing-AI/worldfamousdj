#!/usr/bin/env bash
# Install the exact Cockos archive supplied by the workspace owner.
set -euo pipefail
umask 077

archive=${1:?missing REAPER archive}
expected=${2:?missing REAPER archive digest}
destination=${3:-/opt/REAPER}
if [[ ! -f "$archive" || ! "$expected" =~ ^[0-9a-f]{64}$ || "$destination" != /* ]]; then
  echo 'Invalid private REAPER archive, digest or destination' >&2
  exit 2
fi
if (( $(stat -c %s -- "$archive") > 67108864 )); then
  echo 'Private REAPER archive exceeds 64 MiB' >&2
  exit 2
fi
if [[ -L "$destination" || ( -e "$destination" && ! -d "$destination" ) ]]; then
  echo 'Invalid REAPER installation destination' >&2
  exit 2
fi

staging=$(mktemp -d "${destination%/*}/.reaper.XXXXXX")
trap 'rm -rf -- "$staging"' EXIT
cp -- "$archive" "$staging/input.tar.xz"
printf '%s  %s\n' "$expected" "$staging/input.tar.xz" | sha256sum --check --status || {
  echo 'Private REAPER archive SHA-256 mismatch' >&2
  exit 2
}

tar --extract --xz --file "$staging/input.tar.xz" --directory "$staging" \
  --no-same-owner --no-same-permissions reaper_linux_x86_64/REAPER
runtime="$staging/reaper_linux_x86_64/REAPER"
if [[ ! -x "$runtime/reaper" || ! -s "$runtime/libSwell.so" || ! -s "$runtime/EULA.txt" || ! -d "$runtime/Plugins" ]]; then
  echo 'Private REAPER archive lacks the complete runtime' >&2
  exit 2
fi
chmod -R a+rX,go-w "$runtime"
if [[ -e "$destination" ]]; then
  rmdir -- "$destination" || { echo 'REAPER installation destination must be empty' >&2; exit 2; }
fi
mv --no-target-directory -- "$runtime" "$destination"
