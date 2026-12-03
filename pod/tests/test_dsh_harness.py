from __future__ import annotations

import json

import pytest

from wfdj_pod.config import load_pod_config
from wfdj_pod.worker import DshAgentHarness


def test_dsh_exit_zero_does_not_hide_missing_or_unused_mcp(monkeypatch):
    events = [
        {"type": "status", "phase": "turn_end", "reason": {"kind": "completed"}},
        {"type": "final", "text": "fixture done"},
    ]

    class Process:
        returncode = 0
        stderr = b""

        def __enter__(self):
            return self

        def __exit__(self, *_):
            pass

        def communicate(self, input=None, timeout=None):
            assert input == b"test brief"
            return b"\n".join(json.dumps(event).encode() for event in events), self.stderr

    proc = Process()

    def invoke(args, **kwargs):
        assert args == ["sudo", "-n", "-u", "studio", "--", "/usr/local/bin/wfdj-dsh"]
        assert set(kwargs["env"]) == {"PATH", "LANG"}
        return proc

    monkeypatch.setattr("wfdj_pod.worker.subprocess.Popen", invoke)
    harness = DshAgentHarness(load_pod_config({"WFDJ_STUB": "1"}), lambda: False)
    proc.stderr = b"dsh: warning: 1 entry did not activate"
    with pytest.raises(RuntimeError, match="activate the REAPER tools"):
        harness._run_dsh("test brief", 60)
    proc.stderr = b""
    with pytest.raises(RuntimeError, match="without a completed arrangement tool call"):
        harness._run_dsh("test brief", 60)

    events[0:0] = [
        {"type": "tool_call", "callId": "a", "tool": "mcp__wfdj__item__place"},
        {"type": "tool_result", "callId": "b", "status": "completed"},
    ]
    with pytest.raises(RuntimeError, match="without a completed arrangement tool call"):
        harness._run_dsh("test brief", 60)
    events[1]["callId"] = "a"
    harness._run_dsh("test brief", 60)
