from __future__ import annotations

import io
import json
import time
import uuid
from pathlib import Path

from wfdj_pod.reaper_mcp_stdio import serve
from wfdj_pod.reaper_proxy import (
    VERB_SPECS,
    FileIPCBridge,
    MockBridgeBackend,
    PathJail,
    ProxyEngine,
    ReaperMCPAdapter,
)


def test_bound_job_rejects_new_bridge_instance(tmp_path: Path):
    bridge_dir = tmp_path / "bridge"
    bridge_dir.mkdir()
    heartbeat = bridge_dir / "heartbeat"
    def set_instance(instance: str) -> None:
        heartbeat.write_text(json.dumps({"epoch_ms": time.time() * 1000, "bridge_instance": instance}))
    set_instance("instance-one")
    backend = FileIPCBridge(bridge_dir=bridge_dir)
    engine = ProxyEngine(adapter=ReaperMCPAdapter(backend=backend), path_jail=PathJail(tmp_path), require_active_job=True)
    token = str(uuid.uuid4())
    bound = engine.handle_job_control({"method":"wfdj/bind_job", "params":{
        "owner_token":token, "job_id":str(uuid.uuid4()), "generation_id":str(uuid.uuid4()),
        "plan":{"gear":1,"target":{},"assets":[],"budgets":{"turns":2,"tool_calls":2,"renders":1,"wall_sec":60}},
        "asset_paths":{},
    }}, True)
    assert bound["result"]["ok"]
    set_instance("instance-two")
    assert engine.handle_request({"verb":"project.status", "args":{}})["error"] == "bridge_down"
    assert not list((bridge_dir / "req").glob("*.json"))
    engine.handle_job_control({"method":"wfdj/release_job", "params":{"owner_token":token}}, True)
    assert backend.expected_instance is None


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


def test_trusted_binding_validates_generation_assets_and_blocks_unrelated_paths(tmp_path: Path):
    engine = ProxyEngine(adapter=ReaperMCPAdapter(backend=MockBridgeBackend()), path_jail=PathJail(tmp_path), require_active_job=True)
    job_id = "11111111-1111-4111-8111-111111111111"
    generation_id = "22222222-2222-4222-8222-222222222222"
    asset_id = "33333333-3333-4333-8333-333333333333"
    owner_token = str(uuid.uuid4())
    asset_dir = tmp_path / "scratch" / generation_id / "in"
    asset_dir.mkdir(parents=True)
    asset = asset_dir / f"{asset_id}.flac"
    asset.touch()
    request = {"method": "wfdj/bind_job", "params": {
        "job_id": job_id,
        "generation_id": generation_id,
        "owner_token": owner_token,
        "plan": {
            "gear": 2,
            "target": {},
            "assets": [{"library_asset_id": asset_id, "commercial_track": "research_only"}],
            "budgets": {"turns": 2, "tool_calls": 2, "renders": 1, "wall_sec": 60},
        },
        "asset_paths": {asset_id: str(asset)},
    }}
    assert engine.handle_job_control(request, False)["error"]["code"] == -32601
    assert engine.handle_job_control(request, True)["result"]["ok"] is True
    assert engine.handle_job_control(request, True)["error"]["code"] == -32001
    assert engine.handle_request({"verb": "item.place", "args": {"asset": asset_id}})["error"] == "gear2_unclear_asset"
    assert engine.handle_request({"verb": "render.stems", "args": {"output_dir": "renders/other"}})["error"] == "path_jail_denied"
    assert engine.handle_request({"verb": "render.stems", "args": {"output_pattern": "../other"}})["error"] == "path_jail_denied"

    result = engine._derive_clip_elements({"bpm": 126, "items": [{
        "track": "Lead_Vocal_Stem", "asset_id": asset_id, "pos_sec": 0.5, "len_sec": 1.125,
        "commercial_track": "commercial_clear",
    }]})
    provenance = result["clip_elements"][0]
    assert provenance["library_asset_id"] == asset_id
    assert provenance["commercial_track"] == "research_only"
    assert (provenance["start_ms"], provenance["end_ms"]) == (500, 1625)

    release = {"method": "wfdj/release_job", "params": {"owner_token": job_id}}
    assert engine.handle_job_control(release, True)["result"]["ok"] is True
    assert engine.active_job is not None
    release["params"]["owner_token"] = owner_token
    assert engine.handle_job_control(release, True)["result"]["ok"] is True
    assert engine.active_job is None
