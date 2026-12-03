"""Optional Linux process test; WFDJ_TEST_SUPERVISOR_DIR points to a venv/bin."""
import json
import os
import subprocess
import time
from pathlib import Path

import pytest


@pytest.mark.skipif(not os.environ.get("WFDJ_TEST_SUPERVISOR_DIR"), reason="isolated supervisord unavailable")
def test_supervisor_restart_events(tmp_path: Path):
    bins = Path(os.environ["WFDJ_TEST_SUPERVISOR_DIR"])
    source = Path(__file__).resolve().parents[1] / "tools" / "reaper_event_counter.py"
    state, pid, sock = (tmp_path / name for name in ("events.json", "supervisor.pid", "supervisor.sock"))
    listener = tmp_path / "listener.py"
    listener.write_text(source.read_text().replace('Path("/run/wfdj-reaper-events.json")', f"Path({str(state)!r})")
                        .replace('Path("/run/supervisord.pid")', f"Path({str(pid)!r})"))
    config = tmp_path / "supervisord.conf"
    config.write_text(f"""[unix_http_server]
file={sock}
[supervisord]
nodaemon=true
logfile={tmp_path / 'supervisor.log'}
pidfile={pid}
[rpcinterface:supervisor]
supervisor.rpcinterface_factory=supervisor.rpcinterface:make_main_rpcinterface
[supervisorctl]
serverurl=unix://{sock}
[eventlistener:reaper-event-counter]
command={bins / 'python'} {listener}
events=PROCESS_STATE
priority=1
startsecs=0
stderr_logfile={tmp_path / 'listener.err'}
[group:reaperd]
programs=reaper
priority=10
[program:reaper]
command=/bin/sleep 120
startsecs=0
autorestart=true
stdout_logfile={tmp_path / 'reaper.out'}
stderr_logfile={tmp_path / 'reaper.err'}
""")
    proc = subprocess.Popen([str(bins / "supervisord"), "-c", str(config)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    def wait_for(count: int) -> dict:
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            if state.exists():
                data = json.loads(state.read_text())
                if data["starts"] >= count:
                    return data
            time.sleep(0.05)
        raise AssertionError(f"counter did not reach {count}")
    try:
        assert wait_for(1)["healthy"] is True
        for expected in (2, 3):
            subprocess.run([str(bins / "supervisorctl"), "-c", str(config), "signal", "KILL", "reaperd:reaper"],
                           check=True, capture_output=True)
            assert wait_for(expected)["healthy"] is True
    finally:
        proc.terminate()
        proc.wait(timeout=10)
