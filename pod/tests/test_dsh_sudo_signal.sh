#!/usr/bin/env bash
# Isolated disposable Linux accounts; run only on a dedicated test host.
set -euo pipefail
[[ $(id -u) == 0 ]] || { echo 'requires root' >&2; exit 1; }
for name in wfdjfixture-svc wfdjfixture-studio; do
  if getent passwd "$name" >/dev/null; then echo "account exists: $name" >&2; exit 1; fi
done
for uid in 10001 10003; do
  if getent passwd "$uid" >/dev/null; then echo "UID in use: $uid" >&2; exit 1; fi
done
dir=$(mktemp -d /tmp/wfdj-sudo-signal.XXXXXXXX)
rule=/etc/sudoers.d/wfdj-control-signal-fixture
[[ ! -e $rule ]] || { echo 'fixture sudoers exists' >&2; exit 1; }
cleanup() {
  if [[ -f "$dir/pids" ]]; then
    read -r child descendant < "$dir/pids" || true
    [[ ${child:-} =~ ^[0-9]+$ && ${descendant:-} =~ ^[0-9]+$ ]] && kill -KILL "$child" "$descendant" 2>/dev/null || true
  fi
  rm -f -- "$rule"
  userdel wfdjfixture-svc 2>/dev/null || true
  userdel wfdjfixture-studio 2>/dev/null || true
  rm -rf -- "$dir"
}
trap cleanup EXIT
useradd -M -N -u 10001 wfdjfixture-svc
useradd -M -N -u 10003 wfdjfixture-studio
chmod 0777 "$dir"
cat > "$dir/child.py" <<'PY'
import os, pathlib, subprocess, time
p = subprocess.Popen(['/bin/sleep', '120'])
pathlib.Path(os.environ['WFDJ_FIXTURE_DIR'], 'pids').write_text(f'{os.getpid()} {p.pid}')
time.sleep(120)
PY
cat > "$dir/controller.py" <<'PY'
import os, pathlib, signal, subprocess, time
root = pathlib.Path(os.environ['WFDJ_FIXTURE_DIR'])
p = subprocess.Popen(['sudo', '-n', '-u', 'wfdjfixture-studio', '--', '/usr/bin/python3', str(root / 'child.py')],
    start_new_session=True, env={'PATH':'/usr/bin:/bin', 'WFDJ_FIXTURE_DIR':str(root)})
for _ in range(100):
    if (root / 'pids').exists(): break
    time.sleep(.05)
else: raise RuntimeError('child did not start')
child, descendant = map(int, (root / 'pids').read_text().split())
os.kill(p.pid, signal.SIGTERM)
p.wait(timeout=10)
def alive(pid):
    try:
        return pathlib.Path(f'/proc/{pid}/stat').read_text().split()[2] != 'Z'
    except FileNotFoundError:
        return False
for _ in range(100):
    if not alive(child) and not alive(descendant): break
    time.sleep(.05)
print(f'sudo_monitor={p.pid} exit={p.returncode} child={child} alive={alive(child)} descendant={descendant} alive={alive(descendant)}')
if alive(child) or alive(descendant):
    # Root cleanup outside this process handles any surviving fixture processes.
    (root / 'survivors').write_text(f'{child} {descendant}')
    raise SystemExit(1)
PY
printf 'wfdjfixture-svc ALL=(wfdjfixture-studio) NOPASSWD: /usr/bin/python3 %s/child.py\nDefaults:wfdjfixture-svc env_keep += "WFDJ_FIXTURE_DIR"\n' "$dir" > "$rule"
chmod 0440 "$rule"
export WFDJ_FIXTURE_DIR="$dir"
set +e
sudo --preserve-env=WFDJ_FIXTURE_DIR -u wfdjfixture-svc /usr/bin/python3 "$dir/controller.py"
status=$?
set -e
if [[ -f "$dir/survivors" ]]; then
  read -r child descendant < "$dir/survivors" || true
  kill -KILL "$child" "$descendant" 2>/dev/null || true
fi
# Optional isolated supervisor-owned slot. No socket is exposed to the studio
# UID; this establishes group-stop semantics, not an authorization protocol.
if [[ -n ${WFDJ_SUPERVISOR_BIN_DIR:-} ]]; then
  rm -f "$dir/pids" "$dir/survivors"
  cat > "$dir/supervisord.conf" <<CONF
[unix_http_server]
file=$dir/supervisor.sock
chmod=0700
[supervisord]
nodaemon=true
logfile=$dir/supervisor.log
pidfile=$dir/supervisor.pid
[rpcinterface:supervisor]
supervisor.rpcinterface_factory=supervisor.rpcinterface:make_main_rpcinterface
[supervisorctl]
serverurl=unix://$dir/supervisor.sock
[program:studio-turn]
command=/usr/bin/python3 $dir/child.py
user=wfdjfixture-studio
environment=WFDJ_FIXTURE_DIR="$dir"
stopasgroup=true
killasgroup=true
startsecs=0
autorestart=false
stdout_logfile=$dir/turn.out
stderr_logfile=$dir/turn.err
CONF
  "$WFDJ_SUPERVISOR_BIN_DIR/supervisord" -c "$dir/supervisord.conf" >/dev/null 2>&1 &
  supervisor_pid=$!
  for _ in {1..200}; do [[ -f "$dir/pids" ]] && break; sleep .05; done
  if [[ ! -f "$dir/pids" ]]; then echo 'supervised turn did not start' >&2; status=1
  else
    read -r child descendant < "$dir/pids" || true
    "$WFDJ_SUPERVISOR_BIN_DIR/supervisorctl" -c "$dir/supervisord.conf" stop studio-turn
    for _ in {1..100}; do
      child_state=$(awk '{print $3}' "/proc/$child/stat" 2>/dev/null || true)
      descendant_state=$(awk '{print $3}' "/proc/$descendant/stat" 2>/dev/null || true)
      [[ -z $child_state || $child_state == Z ]] && [[ -z $descendant_state || $descendant_state == Z ]] && break
      sleep .05
    done
    echo "supervised_slot child=$child state=${child_state:-absent} descendant=$descendant state=${descendant_state:-absent}"
    [[ -z $child_state || $child_state == Z ]] && [[ -z $descendant_state || $descendant_state == Z ]] || status=1
  fi
  kill -TERM "$supervisor_pid" 2>/dev/null || true
  wait "$supervisor_pid" 2>/dev/null || true
fi
exit "$status"
