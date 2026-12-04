#!/usr/bin/env bash
# Run with `docker run --network none` in a disposable container. No licence or
# private content is embedded; a first-run modal or scan hang is a failure.
set -euo pipefail
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT
mkdir -p "${work}/home/.config/REAPER"
cat > "${work}/home/.config/REAPER/reaper.ini" <<'EOF'
[REAPER]
vstpath=/usr/local/lib/vst3
EOF
export HOME="${work}/home" WFDJ_REAPER_PROBE_OUTPUT="${work}/result"
export WFDJ_REAPER_PROBE_VITAL="${WFDJ_REAPER_PROBE_VITAL:-0}"
set +e
timeout 180 xvfb-run -a /opt/REAPER/reaper -newinst -nosplash -ignoreerrors \
  -cfgfile "${HOME}/.config/REAPER/reaper.ini" /opt/wfdj/tools/probe-reaper-vst3.lua
rc=$?
set -e
if [[ -f "${work}/result" ]]; then
  cat "${work}/result"
  grep -qx $'RESULT\tPASS' "${work}/result"
else
  [[ ! -f "${work}/result.partial" ]] || cat "${work}/result.partial" >&2
  echo "REAPER scan/load probe did not complete (exit ${rc})" >&2
  exit 1
fi
