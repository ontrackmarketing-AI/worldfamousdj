import json
import subprocess
import sys
from pathlib import Path


def test_listener_counts_process_starts_and_marks_event_loss(tmp_path: Path):
    script = Path(__file__).resolve().parents[1] / "tools" / "reaper_event_counter.py"
    state, pid = tmp_path / "state.json", tmp_path / "supervisor.pid"
    pid.write_text("fixture-supervisor", encoding="utf-8")
    bootstrap = ("import importlib.util, pathlib; "
                 f"s=importlib.util.spec_from_file_location('counter', {str(script)!r}); "
                 "m=importlib.util.module_from_spec(s); s.loader.exec_module(m); "
                 f"m.STATE=pathlib.Path({str(state)!r}); m.PIDFILE=pathlib.Path({str(pid)!r}); m.main()")
    proc = subprocess.Popen([sys.executable, "-u", "-c", bootstrap], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    try:
        for serial in (0, 1, 3):
            assert proc.stdout.readline().strip() == b"READY"
            body = b"processname:reaper groupname:reaperd from_state:STOPPED"
            header = f"eventname:PROCESS_STATE_STARTING poolserial:{serial} len:{len(body)}\n".encode()
            proc.stdin.write(header + body)
            proc.stdin.flush()
            assert proc.stdout.readline().strip() == b"RESULT 2"
            assert proc.stdout.read(2) == b"OK"
        result = json.loads(state.read_text(encoding="utf-8"))
        assert result["starts"] == 3
        assert result["healthy"] is False
    finally:
        proc.stdin.close()
        proc.wait(timeout=5)
