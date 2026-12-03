"""Expose the fixed local REAPER proxy to a standard MCP stdio client."""

from __future__ import annotations

import json
import socket
import sys
from collections.abc import Callable
from typing import Any, BinaryIO

PROXY_SOCKET = "/run/wfdj-proxy/mcp.sock"
MAX_MESSAGE_BYTES = 1024 * 1024
MCP_METHODS = frozenset({"initialize", "ping", "tools/list", "tools/call"})


def request_proxy(request: dict[str, Any], socket_path: str = PROXY_SOCKET, timeout: float = 660) -> dict[str, Any]:
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
        # A curator tool gate can remain open for ten minutes.
        conn.settimeout(timeout)
        conn.connect(socket_path)
        conn.sendall(json.dumps(request, separators=(",", ":")).encode("utf-8") + b"\n")
        with conn.makefile("rb") as stream:
            reply = stream.readline(MAX_MESSAGE_BYTES + 1)
    if len(reply) > MAX_MESSAGE_BYTES or not reply.endswith(b"\n"):
        raise ValueError("Invalid REAPER proxy response")
    return json.loads(reply)


def serve(
    source: BinaryIO,
    dest: BinaryIO,
    proxy: Callable[[dict[str, Any]], dict[str, Any]] = request_proxy,
) -> None:
    # OpenAI-compatible providers accept underscores in function names. Keep
    # the CLI's dotted verbs at the internal proxy protocol boundary.
    tool_verbs: dict[str, str] = {}
    while line := source.readline(MAX_MESSAGE_BYTES + 1):
        if len(line) > MAX_MESSAGE_BYTES or not line.endswith(b"\n"):
            return
        request_id = None
        try:
            request = json.loads(line)
            if not isinstance(request, dict) or request.get("jsonrpc") != "2.0":
                response = {"error": {"code": -32600, "message": "Invalid JSON-RPC request"}}
            elif "id" not in request:
                continue
            else:
                request_id = request["id"]
                method = request.get("method")
                if not isinstance(method, str) or method not in MCP_METHODS:
                    response = {"error": {"code": -32601, "message": "Unknown MCP method"}}
                elif method == "tools/call":
                    params = request.get("params")
                    name = params.get("name") if isinstance(params, dict) else None
                    if not isinstance(name, str) or name not in tool_verbs:
                        response = {"error": {"code": -32602, "message": "Unknown REAPER tool"}}
                    else:
                        request["params"] = {**params, "name": tool_verbs[name]}
                        response = proxy(request)
                else:
                    response = proxy(request)
                    if method == "tools/list" and "result" in response:
                        for tool in response["result"]["tools"]:
                            verb = tool["name"]
                            tool["name"] = verb.replace(".", "__")
                            tool_verbs[tool["name"]] = verb
        except (json.JSONDecodeError, UnicodeDecodeError):
            response = {"error": {"code": -32700, "message": "Invalid JSON"}}
        except (OSError, KeyError, TypeError, ValueError):
            response = {"error": {"code": -32603, "message": "REAPER proxy unavailable"}}

        reply = {**response, "jsonrpc": "2.0", "id": request_id}
        dest.write(json.dumps(reply, separators=(",", ":")).encode("utf-8") + b"\n")
        dest.flush()


def main() -> None:
    serve(sys.stdin.buffer, sys.stdout.buffer)


if __name__ == "__main__":
    main()
