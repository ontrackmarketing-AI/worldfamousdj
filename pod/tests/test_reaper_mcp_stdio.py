from __future__ import annotations

import io
import json

from wfdj_pod.reaper_mcp_stdio import serve
from wfdj_pod.reaper_proxy import VERB_SPECS, ProxyEngine


def test_stdio_keeps_only_proxy_tools_and_requires_a_trusted_active_job():
    adapter_calls = []

    class Bridge:
        def call_verb(self, verb, args):
            adapter_calls.append((verb, args))
            return {"ready": True}

    engine = ProxyEngine(adapter=Bridge(), require_active_job=True)
    requests = [
        {"id": 1, "method": "initialize"},
        {"method": "notifications/initialized"},
        {"id": 2, "method": "tools/list"},
        {"id": 3, "method": "tools/call", "params": {"name": "session__heartbeat"}},
        {"id": 4, "method": "tools/call", "params": {"name": "project__open", "arguments": {"template": "BassHouse_126.rpp"}}},
        {"id": 5, "method": "tools/call", "params": {"name": "bash"}},
        {"id": 6, "method": "wfdj/activate"},
    ]
    source = io.BytesIO(b"".join(json.dumps({"jsonrpc": "2.0", **r}).encode() + b"\n" for r in requests))
    dest = io.BytesIO()
    serve(source, dest, engine.handle_jsonrpc)
    replies = {r["id"]: r for r in map(json.loads, dest.getvalue().splitlines())}
    assert set(replies) == set(range(1, 7))
    assert {t["name"] for t in replies[2]["result"]["tools"]} == {v.replace(".", "__") for v in VERB_SPECS}
    assert replies[3]["result"]["isError"] is False
    assert replies[4]["result"]["wfdj"]["error"] == "no_active_job"
    assert replies[5]["error"]["code"] == -32602
    assert replies[6]["error"]["code"] == -32601
    assert adapter_calls == [("session.heartbeat", {})]
