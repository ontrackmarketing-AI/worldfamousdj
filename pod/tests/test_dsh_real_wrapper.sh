#!/usr/bin/env bash
# Disposable Linux image. Downloads pinned Node and DSH packages; no GPU or provider credentials.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
docker run -i --rm -v "$root/pod:/fixture:ro" python:3.11-slim bash -se <<'SCRIPT'
set -euo pipefail
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nodejs npm sudo >/dev/null
mkdir -p /opt/dsh-runtime
cd /opt/dsh-runtime
npm install --no-audit --no-fund node@22.22.0 @deepseek-ai/dsh@0.2.0-rc.2 @deepseek-ai/dsh-mcp-client@0.2.0-rc.2
ln -s /opt/dsh-runtime/node_modules/node/bin/node /usr/local/bin/node
ln -s /opt/dsh-runtime/node_modules/.bin/dsh /usr/bin/dsh
chmod -R a+rX,go-w /opt/dsh-runtime
groupadd -g 10003 studio
useradd -m -u 10003 -g 10003 studio
mkdir -p /run/wfdj-studio /etc/wfdj/dsh-headless
cp -a /fixture/assets/dsh-headless/. /etc/wfdj/dsh-headless/
cp /fixture/tools/wfdj-dsh /usr/local/bin/wfdj-dsh
touch /etc/wfdj/dsh-profile-verified
printf 'VLLM_API_KEY=fixture-key\nWFDJ_FAKE_KEY=fixture-key\n' > /run/wfdj-studio/vllm.env
chown studio:studio /run/wfdj-studio/vllm.env
chmod 0600 /run/wfdj-studio/vllm.env
chmod 0755 /usr/local/bin/wfdj-dsh
chmod -R a+rX,go-w /etc/wfdj

# Adapt only the fixture endpoints and invocation. The wrapper and its profile
# are copied unchanged; the deterministic provider and MCP server remain local.
python - <<'PY'
from pathlib import Path
src = Path('/fixture/tests/dsh_runtime_fixture.py').read_text()
src = src.replace('root = pathlib.Path(tempfile.mkdtemp(prefix="wfdj-dsh-fake-"))',
                  'root = pathlib.Path(tempfile.mkdtemp(prefix="wfdj-dsh-fake-")); root.chmod(0o755)')
src = src.replace('base = pathlib.Path(__file__).resolve().parents[1] / "assets" / "dsh-candidate.patch.yml"',
                  'base = pathlib.Path("/fixture/assets/dsh-candidate.patch.yml")')
src = src.replace('patch = root / "patch.yml"', 'patch = pathlib.Path("/etc/wfdj/dsh-candidate.patch.yml")')
start, end = src.index('cmd = ['), src.index('\ntry:\n', src.index('cmd = ['))
src = src[:start] + 'cmd = ["sudo", "-n", "-u", "studio", "--", "/usr/local/bin/wfdj-dsh"]\n' + src[end:]
negative = '''\n    # Break only the MCP command and rerun the same production wrapper as studio.\n    with patch.open("a") as f:\n        f.write("\\n- id: mcp-reaper\\n  config:\\n    command: /nonexistent/wfdj-mcp-fixture\\n    args: []\\n    failOnStartupError: true\\n")\n    failed = subprocess.run(cmd, env=env, input="fixture task", capture_output=True, text=True, timeout=120)\n    assert "fixture-key" not in failed.stdout + failed.stderr\n    assert failed.returncode != 0 or "did not activate" in failed.stderr or "tool synchronization failed" in failed.stderr\n    print("negative MCP activation is visible to worker: PASS", "exit", failed.returncode)\n'''
src = src.replace('\nexcept subprocess.TimeoutExpired as exc:', negative + '\nexcept subprocess.TimeoutExpired as exc:')
Path('/tmp/real-wrapper-fixture.py').write_text(src)
PY
python /tmp/real-wrapper-fixture.py
SCRIPT
