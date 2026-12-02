"""WFDJ REAPER CLI (`wfdj-reaper`).

Single agent entry point (`WFDJ-PRD.md` v2.1 §4.5, §8.4):
    wfdj-reaper --json <group> <verb> [flags]

Speaks JSON-lines to `wfdj-reaper-proxy` over `/run/wfdj-proxy/mcp.sock`
(or `tcp://127.0.0.1:<port>` for local dev/Windows) and exits with the exact
WR1-WR3 exit codes:
    0 = ok
    1 = rejected by rule, budget, path jail, or gate (do not retry unchanged)
    2 = usage error or unknown verb
    3 = runtime or bridge error (retry once)
"""

from __future__ import annotations

import json
import os
import socket
import sys
from collections.abc import Callable
from typing import Any

DEFAULT_SOCKET = "/run/wfdj-proxy/mcp.sock"


def _coerce_value(raw: str) -> Any:
    lowered = raw.lower()
    if lowered == "true":
        return True
    if lowered == "false":
        return False
    if raw.startswith(("{", "[")):
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            return raw
    try:
        if "." in raw:
            return float(raw)
        return int(raw)
    except ValueError:
        return raw


def parse_cli_args(argv: list[str]) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    """Parse `wfdj-reaper [--json] [--socket S] <group> <verb> [--flag val ...]`."""
    tokens = list(argv)
    socket_addr = os.environ.get("WFDJ_PROXY_SOCKET", DEFAULT_SOCKET)
    job_id: str | None = os.environ.get("WFDJ_JOB_ID")
    generation_id: str | None = os.environ.get("WFDJ_GENERATION_ID")
    positional: list[str] = []
    flags: dict[str, Any] = {}

    i = 0
    while i < len(tokens):
        tok = tokens[i]
        if tok == "--json":
            i += 1
            continue
        if tok == "--socket" and i + 1 < len(tokens):
            socket_addr = tokens[i + 1]
            i += 2
            continue
        if tok == "--job-id" and i + 1 < len(tokens):
            job_id = tokens[i + 1]
            i += 2
            continue
        if tok == "--generation-id" and i + 1 < len(tokens):
            generation_id = tokens[i + 1]
            i += 2
            continue
        if tok.startswith("--"):
            key_raw = tok[2:]
            if "=" in key_raw:
                k, v = key_raw.split("=", 1)
                flags[k.replace("-", "_")] = _coerce_value(v)
                i += 1
            elif i + 1 < len(tokens) and not tokens[i + 1].startswith("--"):
                flags[key_raw.replace("-", "_")] = _coerce_value(tokens[i + 1])
                i += 2
            else:
                flags[key_raw.replace("-", "_")] = True
                i += 1
            continue
        positional.append(tok)
        i += 1

    if len(positional) < 2:
        # Support dotted single positional verb like `project.status` or unknown dotted verbs
        if len(positional) == 1 and "." in positional[0]:
            verb = positional[0]
        else:
            return None, {
                "ok": False,
                "verb": None,
                "exit_code": 2,
                "error": "invalid_args",
                "rule": None,
                "detail": {"argv": argv},
                "hint": "Usage: wfdj-reaper --json <group> <verb> [flags]",
            }
    else:
        verb = f"{positional[0]}.{positional[1]}"

    req: dict[str, Any] = {"verb": verb, "args": flags}
    if job_id:
        req["job_id"] = job_id
    if generation_id:
        req["generation_id"] = generation_id
    return {"socket": socket_addr, "request": req}, None


def send_over_socket(socket_addr: str, request: dict[str, Any], timeout_sec: float = 120.0) -> dict[str, Any]:
    """Send a JSON-line request to `wfdj-reaper-proxy` and decode the JSON-line response."""
    payload = (json.dumps(request, separators=(",", ":")) + "\n").encode("utf-8")

    try:
        if socket_addr.startswith("tcp://"):
            host, port_str = socket_addr[len("tcp://") :].rsplit(":", 1)
            sock = socket.create_connection((host, int(port_str)), timeout=timeout_sec)
        else:
            if not hasattr(socket, "AF_UNIX"):
                raise OSError("AF_UNIX not supported on this platform")
            sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            sock.settimeout(timeout_sec)
            sock.connect(socket_addr)
    except OSError as exc:
        return {
            "ok": False,
            "verb": request.get("verb"),
            "exit_code": 3,
            "error": "bridge_down",
            "rule": None,
            "detail": {"socket": socket_addr, "reason": str(exc)},
            "hint": "Unable to connect to wfdj-reaper-proxy socket; retry once after checking service health.",
        }

    with sock:
        sock.sendall(payload)
        chunks: list[bytes] = []
        while True:
            chunk = sock.recv(65536)
            if not chunk:
                break
            chunks.append(chunk)
            if b"\n" in chunk:
                break
        raw = b"".join(chunks).decode("utf-8", errors="replace").strip()
        if not raw:
            return {
                "ok": False,
                "verb": request.get("verb"),
                "exit_code": 3,
                "error": "bridge_down",
                "rule": None,
                "detail": {"reason": "Empty response from proxy"},
                "hint": "Proxy closed connection without response.",
            }
        return dict(json.loads(raw.splitlines()[0]))


def run_cli(
    argv: list[str],
    *,
    transport: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
) -> tuple[int, dict[str, Any]]:
    """Programmatic entrypoint returning `(exit_code, response_dict)`."""
    parsed, err = parse_cli_args(argv)
    if err is not None:
        return int(err["exit_code"]), err
    assert parsed is not None

    request = parsed["request"]
    if transport is not None:
        resp = transport(request)
    else:
        resp = send_over_socket(parsed["socket"], request)

    exit_code = int(resp.get("exit_code", 0 if resp.get("ok") else 3))
    if exit_code not in (0, 1, 2, 3):
        exit_code = 3
    return exit_code, resp


def main(argv: list[str] | None = None) -> int:
    code, resp = run_cli(sys.argv[1:] if argv is None else argv)
    sys.stdout.write(json.dumps(resp, separators=(",", ":")) + "\n")
    sys.stdout.flush()
    return code


if __name__ == "__main__":
    raise SystemExit(main())
