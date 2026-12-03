#!/usr/bin/env bash
set -euo pipefail

[[ "$#" -eq 0 ]] || exit 2
IFS= read -r project
canonical="$(realpath -e -- "$project")"
[[ "$canonical" =~ ^/workspace/studio/renders/[a-f0-9-]{36}/attempt-[0-9]+-[a-z0-9_]+/masters/(club|stream)\.finalize\.rpp$ ]] || exit 2
[[ -f "$canonical" ]] || exit 2

exec /usr/bin/timeout --kill-after=5s 165s /usr/bin/env -i \
  HOME=/home/reaperd USER=reaperd DISPLAY=:99 PATH=/usr/bin:/bin LANG=C.UTF-8 \
  /opt/REAPER/reaper -newinst -nosplash -ignoreerrors -renderproject "$canonical"
