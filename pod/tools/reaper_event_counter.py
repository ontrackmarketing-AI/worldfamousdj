#!/usr/bin/env python3
"""Root supervisor listener: persist REAPER starts without exposing control RPC."""
from __future__ import annotations

import json
import os
import queue
import sys
import tempfile
import threading
import time
from pathlib import Path

STATE = Path("/run/wfdj-reaper-events.json")
PIDFILE = Path("/run/supervisord.pid")


def fields(raw: str) -> dict[str, str]:
    return dict(item.split(":", 1) for item in raw.split() if ":" in item)


def write_state(state: dict) -> None:
    fd, tmp = tempfile.mkstemp(prefix=".reaper-events-", dir=STATE.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as output:
            json.dump(state, output)
            output.flush()
            os.fsync(output.fileno())
        os.chmod(tmp, 0o644)
        os.replace(tmp, STATE)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def main() -> None:
    supervisor_pid = PIDFILE.read_text(encoding="utf-8").strip()
    if STATE.exists():
        state = json.loads(STATE.read_text(encoding="utf-8"))
        if state.get("supervisor_pid") != supervisor_pid:
            state["healthy"] = False
    else:
        state = {"supervisor_pid": supervisor_pid, "starts": 0, "poolserial": None, "healthy": True}
    state["heartbeat_epoch_ms"] = int(time.time() * 1000)
    write_state(state)
    incoming: queue.Queue[tuple[dict[str, str], dict[str, str]] | None] = queue.Queue()

    def read_events() -> None:
        try:
            while header := sys.stdin.buffer.readline():
                event = fields(header.decode("utf-8"))
                body = fields(sys.stdin.buffer.read(int(event["len"])).decode("utf-8"))
                incoming.put((event, body))
        finally:
            incoming.put(None)

    threading.Thread(target=read_events, daemon=True).start()
    while True:
        sys.stdout.write("READY\n")
        sys.stdout.flush()
        try:
            while True:
                try:
                    incoming_event = incoming.get(timeout=1)
                    break
                except queue.Empty:
                    state["heartbeat_epoch_ms"] = int(time.time() * 1000)
                    write_state(state)
            if incoming_event is None:
                return
            event, body = incoming_event
            serial = int(event["poolserial"])
            previous = state.get("poolserial")
            if (previous is None and serial != 0) or (previous is not None and serial != previous + 1):
                state["healthy"] = False
            state["poolserial"] = serial
            if (event.get("eventname") == "PROCESS_STATE_STARTING"
                    and body.get("groupname") == "reaperd" and body.get("processname") == "reaper"):
                state["starts"] += 1
            state["heartbeat_epoch_ms"] = int(time.time() * 1000)
            write_state(state)
        except Exception as exc:
            print(f"reaper event counter: {exc}", file=sys.stderr, flush=True)
            # No ACK: fail closed rather than allowing an unaccounted restart.
            return
        sys.stdout.write("RESULT 2\nOK")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
