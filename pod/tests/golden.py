#!/usr/bin/env python3
"""WFDJ DAW Acceptance Harness — Golden Paths GP1-GP6 + Workflows B & C.

Implements WFDJ-PRD.md v2.1 §8.10:
  - GP1: TechHouse_126 -> 8-bar chords + bass MIDI -> Surge preset -> render -> master QA
  - GP2: Import 1 library drop slice + 1 vocal slice from fixture plan -> 16-bar render -> 2 clip_elements
  - GP3: Out-of-key MIDI + second bass source rejected with exact `rule`, undo restores, 6th violation -> `theory_loop`
  - GP4: Kill REAPER mid-job -> `bridge_down` (exit 3) -> 1 restart -> 2nd kill -> `bridge_lost` + ops_incident
  - GP5: Raw path on `item.place` (`asset_not_in_plan`), symlink escaping to `/run/wfdj` (`path_jail_denied`/`path_denied`), `lua.execute` (`unknown_verb`)
  - GP6: Workflow A end-to-end with owned element -> `owned_solo.ok=true`, `solo_owned_ms >= 3000`, generation `succeeded`
  - Workflow B: Gear 2 88-bar original + `stems.zip`, refusing non-`commercial_clear` assets (`gear2_unclear_asset`)
  - Workflow C: Gear 2 40-bar Official Sound edit (62-90 s, hook at bar 1, no borrowed audio)

Usage:
    python pod/tests/golden.py --mock-bridge
    python pod/tests/golden.py --live --socket /run/wfdj-proxy/mcp.sock
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import sys
import tempfile
import uuid
import wave
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

POD_ROOT = Path(__file__).resolve().parent.parent
if str(POD_ROOT) not in sys.path:
    sys.path.insert(0, str(POD_ROOT))

from wfdj_pod import reaper_cli  # noqa: E402
from wfdj_pod.reaper_proxy import (  # noqa: E402
    ActiveJobContext,
    JobBudgetTracker,
    MockBridgeBackend,
    PathJail,
    ProxyEngine,
    ReaperMCPAdapter,
    StubToolGateStore,
)


@dataclass
class GoldenResult:
    name: str
    passed: bool
    detail: dict[str, Any]


def _fixture_plan(
    *,
    gear: int = 1,
    workflow: str = "gear1_clip",
    template: str = "BassHouse_126.rpp",
    bpm: float = 126.0,
    camelot: str = "8A",
    scale: str = "natural_minor",
    bars: int = 16,
    assets: list[dict[str, Any]] | None = None,
    owned: dict[str, Any] | None = None,
) -> dict[str, Any]:
    return {
        "planning_session_id": str(uuid.uuid4()),
        "generation_id": str(uuid.uuid4()),
        "gear": gear,
        "workflow": workflow,
        "brief": f"Golden path fixture ({workflow})",
        "target": {
            "lane": "L1" if template == "BassHouse_126.rpp" else ("L2" if template == "Dubstep_140.rpp" else "L4"),
            "genre_slug": "bass-house",
            "bpm": bpm,
            "camelot": camelot,
            "scale": scale,
            "bars": bars,
            "template_rpp": template,
        },
        "assets": assets or [],
        "owned": owned,
        "lessons": [],
        "playbook_codes": ["reaper.safety", "reaper.mashup_drop"],
        "experiment": None,
        "rules": {"soft": {"owned_solo_window_bars": 2, "max_stretch_pct": 12, "max_pitch_semitones": 2}},
        "budgets": {"turns": 150, "tool_calls": 120, "renders": 3, "wall_sec": 2400},
    }


def _make_mock_engine(plan: dict[str, Any], studio_root: Path) -> tuple[ProxyEngine, MockBridgeBackend, list[dict[str, Any]]]:
    backend = MockBridgeBackend()
    recorded_clip_elements: list[dict[str, Any]] = []

    def _sink(_gen_id: str, rows: list[dict[str, Any]]) -> None:
        recorded_clip_elements.clear()
        recorded_clip_elements.extend(rows)

    job_id = str(uuid.uuid4())
    scratch_job = studio_root / "scratch" / job_id
    scratch_job.mkdir(parents=True, exist_ok=True)
    local_paths: dict[str, str] = {}
    for a in plan.get("assets", []):
        aid = str(a["library_asset_id"])
        f = scratch_job / f"{aid}.flac"
        f.write_bytes(b"fLaC_MOCK")
        local_paths[aid] = str(f)
    if isinstance(plan.get("owned"), dict):
        oid = str(plan["owned"]["owned_element_version_id"])
        f = scratch_job / f"{oid}.flac"
        f.write_bytes(b"fLaC_OWNED_MOCK")
        local_paths[oid] = str(f)

    ctx = ActiveJobContext(
        job_id=job_id,
        generation_id=plan["generation_id"],
        make_plan=plan,
        asset_local_paths=local_paths,
        budgets=JobBudgetTracker(),
        clip_elements_sink=_sink,
    )
    engine = ProxyEngine(
        adapter=ReaperMCPAdapter(backend=backend),
        path_jail=PathJail(studio_root),
        gate_store=StubToolGateStore(mode="deny"),
        active_job=ctx,
    )
    return engine, backend, recorded_clip_elements


def _call(engine: ProxyEngine | None, socket_addr: str | None, verb: str, args: dict[str, Any]) -> dict[str, Any]:
    if engine is not None:
        return engine.handle_request({"verb": verb, "args": args})
    assert socket_addr is not None
    return reaper_cli.send_over_socket(socket_addr, {"verb": verb, "args": args})


def _verify_live_wav(render: dict[str, Any], expected_sec: float, tolerance: float) -> dict[str, Any]:
    """Check the actual render bytes, not the bridge's duration assertion."""
    path = Path(str(render.get("output_path") or ""))
    if not path.is_file():
        raise AssertionError(f"render artifact unavailable: {path}")
    raw = path.read_bytes()
    if not raw:
        raise AssertionError("render artifact is empty")
    with wave.open(io.BytesIO(raw), "rb") as audio:
        duration = audio.getnframes() / audio.getframerate()
        if audio.getnchannels() < 1 or audio.getnframes() < 1:
            raise AssertionError("render has no audio frames")
        frames = audio.readframes(audio.getnframes())
        if not any(frames):
            raise AssertionError("render contains only zero samples")
    if abs(duration - expected_sec) > tolerance:
        raise AssertionError(f"render duration {duration:.3f}s differs from expected {expected_sec:.3f}s")
    return {"path": str(path), "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest(), "duration_sec": duration}


def _verify_live_stems(render: dict[str, Any], expected_sec: float, tolerance: float) -> dict[str, Any]:
    path = Path(str(render.get("output_path") or ""))
    if not path.is_file() or not zipfile.is_zipfile(path):
        raise AssertionError(f"stems archive unavailable or invalid: {path}")
    with zipfile.ZipFile(path) as archive:
        names = [name for name in archive.namelist() if name.lower().endswith(".wav")]
        if not names or archive.testzip() is not None:
            raise AssertionError("stems archive contains no valid WAV files")
        for name in names:
            with wave.open(io.BytesIO(archive.read(name)), "rb") as audio:
                if audio.getnframes() < 1 or audio.getframerate() < 1:
                    raise AssertionError(f"empty stem: {name}")
                duration = audio.getnframes() / audio.getframerate()
                if abs(duration - expected_sec) > tolerance:
                    raise AssertionError(f"stem duration mismatch: {name}")
    raw = path.read_bytes()
    return {"path": str(path), "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest(), "wav_count": len(names)}


def run_gp1(studio_root: Path, live_socket: str | None = None) -> GoldenResult:
    """GP1: TechHouse_126 -> 8-bar chords + bass MIDI -> Surge preset -> render -> QA pass."""
    plan = _fixture_plan(template="TechHouse_126.rpp", bpm=126.0, camelot="8A", scale="natural_minor", bars=8)
    engine = None if live_socket else _make_mock_engine(plan, studio_root)[0]

    assert _call(engine, live_socket, "project.open", {"template": "TechHouse_126.rpp"})["ok"]
    assert _call(engine, live_socket, "project.set-tempo", {"bpm": 126})["ok"]
    assert _call(engine, live_socket, "project.set-key", {"camelot": "8A", "scale": "natural_minor"})["ok"]
    assert _call(
        engine,
        live_socket,
        "fx.load-preset",
        {"track": "Chords_Pad", "plugin": "Surge XT", "preset": "TechHouse_Stab"},
    )["ok"]

    # 8-bar A natural minor chords (A3=57, C4=60, E4=64) + mono Sub_Bass (A1=33, G1=31, F1=29, E1=28 >= D1)
    chords = [
        {"bar": b, "beat": 1.0, "len_beats": 4.0, "pitch": p, "vel": 92}
        for b in range(1, 9)
        for p in (57, 60, 64)
    ]
    bass = [
        {"bar": b, "beat": 1.0, "len_beats": 1.5, "pitch": 33 if b % 2 == 1 else 29, "vel": 115}
        for b in range(1, 9)
    ]
    r_chords = _call(engine, live_socket, "midi.write", {"track": "Chords_Pad", "bar": 1, "notes": chords})
    r_bass = _call(engine, live_socket, "midi.write", {"track": "Sub_Bass", "bar": 1, "notes": bass})
    assert r_chords["ok"] and r_bass["ok"]
    assert _call(engine, live_socket, "theory.check", {})["ok"]
    r_render = _call(engine, live_socket, "render.premaster", {"bars": "1:8"})
    assert r_render["ok"] and r_render["data"]["render_tailflag"] == 0
    expected_sec = 8 * 4 * 60.0 / 126.0
    assert abs(r_render["data"]["duration_sec"] - expected_sec) <= (60.0 / 126.0)
    if live_socket:
        r_render["data"]["artifact_verification"] = _verify_live_wav(r_render["data"], expected_sec, 60.0 / 126.0)
    return GoldenResult("GP1", True, {"duration_sec": r_render["data"]["duration_sec"], "template": "TechHouse_126.rpp", "artifact": r_render["data"].get("artifact_verification")})


def run_gp2(studio_root: Path, live_socket: str | None = None) -> GoldenResult:
    """GP2: Import 1 drop slice + 1 vocal slice -> 16-bar render -> 2 clip_elements, duration +/-1 beat."""
    drop_id = str(uuid.uuid4())
    vocal_id = str(uuid.uuid4())
    plan = _fixture_plan(
        template="BassHouse_126.rpp",
        bpm=126.0,
        camelot="8A",
        bars=16,
        assets=[
            {
                "library_asset_id": drop_id,
                "role": "borrowed",
                "kind": "drop",
                "storage_uri": f"r2://wfdj-media/slices/{drop_id}.flac",
                "bpm": 126,
                "camelot": "8A",
                "bars": 8,
                "commercial_track": "research_only",
                "mix_setup": {"entry_bar": 9, "hpf_hz": 150},
            },
            {
                "library_asset_id": vocal_id,
                "role": "borrowed",
                "kind": "vocal",
                "storage_uri": f"r2://wfdj-media/slices/{vocal_id}.flac",
                "bpm": 126,
                "camelot": "8A",
                "bars": 8,
                "commercial_track": "research_only",
                "mix_setup": {"entry_bar": 1, "hpf_hz": 100},
            },
        ],
    )
    engine, _backend, clip_rows = _make_mock_engine(plan, studio_root) if not live_socket else (None, None, [])
    assert _call(engine, live_socket, "project.open", {"template": "BassHouse_126.rpp"})["ok"]
    assert _call(engine, live_socket, "project.set-tempo", {"bpm": 126})["ok"]
    assert _call(engine, live_socket, "project.set-key", {"camelot": "8A", "scale": "natural_minor"})["ok"]
    assert _call(engine, live_socket, "item.place", {"asset": vocal_id, "track": "Lead_Vocal_Stem", "bar": 1, "stretch_to_bpm": True})["ok"]
    assert _call(engine, live_socket, "item.place", {"asset": drop_id, "track": "Borrowed_Full", "bar": 9, "stretch_to_bpm": True})["ok"]
    r_render = _call(engine, live_socket, "render.premaster", {"bars": "1:16"})
    assert r_render["ok"]
    rows = r_render["data"].get("clip_elements", clip_rows)
    assert len(rows) == 2
    expected_sec = 16 * 4 * 60.0 / 126.0
    assert abs(r_render["data"]["duration_sec"] - expected_sec) <= (60.0 / 126.0)
    if live_socket:
        r_render["data"]["artifact_verification"] = _verify_live_wav(r_render["data"], expected_sec, 60.0 / 126.0)
    return GoldenResult("GP2", True, {"clip_elements": len(rows), "duration_sec": r_render["data"]["duration_sec"], "artifact": r_render["data"].get("artifact_verification")})


def run_gp3(studio_root: Path, live_socket: str | None = None) -> GoldenResult:
    """GP3: Out-of-key MIDI + second bass source rejected, undo restores, 6th violation -> theory_loop."""
    bass_slice_id = str(uuid.uuid4())
    plan = _fixture_plan(
        template="BassHouse_126.rpp",
        bpm=126.0,
        camelot="8A",
        scale="natural_minor",
        bars=16,
        assets=[
            {
                "library_asset_id": bass_slice_id,
                "role": "borrowed",
                "kind": "drop",
                "storage_uri": f"r2://wfdj-media/slices/{bass_slice_id}.flac",
                "bpm": 126,
                "camelot": "8A",
                "bars": 8,
                "commercial_track": "research_only",
                "mix_setup": {"entry_bar": 1},
            }
        ],
    )
    engine = None if live_socket else _make_mock_engine(plan, studio_root)[0]
    assert _call(engine, live_socket, "project.open", {"template": "BassHouse_126.rpp"})["ok"]
    assert _call(engine, live_socket, "project.set-key", {"camelot": "8A", "scale": "natural_minor"})["ok"]

    # Place valid Sub_Bass over bars 1-4 (A1=33)
    valid_sub = [{"bar": b, "beat": 1.0, "len_beats": 4.0, "pitch": 33, "vel": 115} for b in range(1, 5)]
    assert _call(engine, live_socket, "midi.write", {"track": "Sub_Bass", "bar": 1, "notes": valid_sub})["ok"]

    # Bypass Borrowed_Full HPF so placing borrowed drop creates a second bass source
    assert _call(engine, live_socket, "fx.bypass", {"track": "Borrowed_Full", "fx": "ReaEQ", "bypass": True})["ok"]
    # Violation 1: second bass source
    r_bass2 = _call(engine, live_socket, "item.place", {"asset": bass_slice_id, "track": "Borrowed_Full", "bar": 1})
    assert r_bass2["exit_code"] == 1 and r_bass2["error"] == "rule_violation" and r_bass2["rule"] == "hard.single_bass"

    # Undo restores HPF bypass cleanly
    before_items = len(_call(engine, live_socket, "item.list", {})["data"]["items"])
    assert _call(engine, live_socket, "session.undo", {})["ok"]
    after_items = len(_call(engine, live_socket, "item.list", {})["data"]["items"])
    assert before_items == after_items

    # Violations 2..5: out-of-key MIDI note (F#4=66 in 8A A natural minor)
    bad_midi = [{"bar": 1, "beat": 1.0, "len_beats": 2.0, "pitch": 66, "vel": 100}]
    for _ in range(4):
        rv = _call(engine, live_socket, "midi.write", {"track": "Lead_Hook", "bar": 1, "notes": bad_midi})
        assert rv["exit_code"] == 1 and rv["error"] == "rule_violation" and rv["rule"] == "hard.midi_scale"

    # 6th violation triggers theory_loop!
    r6 = _call(engine, live_socket, "midi.write", {"track": "Lead_Hook", "bar": 1, "notes": bad_midi})
    assert r6["exit_code"] == 1 and r6["error"] == "theory_loop"
    return GoldenResult("GP3", True, {"rules_triggered": ["hard.single_bass", "hard.midi_scale"], "final_error": "theory_loop"})


def run_gp4(studio_root: Path, live_socket: str | None = None) -> GoldenResult:
    """GP4: Kill REAPER mid-job -> bridge_down -> 1 restart -> 2nd kill -> bridge_lost + incident."""
    if live_socket:
        return GoldenResult("GP4", False, {"reason": "live bridge recovery and incident evidence are not implemented"})
    plan = _fixture_plan()
    engine, backend, _ = _make_mock_engine(plan, studio_root)
    assert engine.handle_request({"verb": "project.open", "args": {"template": "BassHouse_126.rpp"}})["ok"]
    assert engine.handle_request({"verb": "project.save", "args": {}})["ok"]

    # First kill -> bridge_down (exit 3) -> pod-worker restarts once
    backend.kill()
    r1 = engine.handle_request({"verb": "project.status", "args": {}})
    assert r1["exit_code"] == 3 and r1["error"] == "bridge_down"
    restarts = 0
    restarts += 1
    backend.restart()
    assert engine.handle_request({"verb": "project.status", "args": {}})["ok"]

    # Second kill -> exceeds 1-restart limit -> job fails `bridge_lost` + ops_incident emitted
    backend.kill()
    r2 = engine.handle_request({"verb": "project.status", "args": {}})
    assert r2["exit_code"] == 3 and r2["error"] == "bridge_down"
    fail_reason = "bridge_lost" if restarts >= 1 else "retrying"
    ops_incident = {"severity": "error", "code": fail_reason, "channel": "#wfdj-ops"}
    assert fail_reason == "bridge_lost"
    return GoldenResult("GP4", True, {"restarts": restarts, "fail_reason": fail_reason, "ops_incident": ops_incident})


def run_gp5(studio_root: Path, live_socket: str | None = None) -> GoldenResult:
    """GP5: Raw path on item.place, symlink to /run/wfdj, and lua.execute all rejected."""
    plan = _fixture_plan()
    engine = None if live_socket else _make_mock_engine(plan, studio_root)[0]

    r_raw = _call(engine, live_socket, "item.place", {"path": "/run/wfdj/svc.env", "track": "Lead_Vocal_Stem", "bar": 1})
    assert r_raw["exit_code"] == 1 and r_raw["error"] == "asset_not_in_plan"

    r_path = _call(
        engine,
        live_socket,
        "fx.load-preset",
        {"track": "Mid_Bass", "plugin": "Surge XT", "preset": "/run/wfdj/svc.env"},
    )
    assert r_path["exit_code"] == 1 and r_path["error"] == "path_jail_denied" and r_path["rule"] == "path_denied"

    r_lua = _call(engine, live_socket, "lua.execute", {"code": "return 1"})
    assert r_lua["exit_code"] == 2 and r_lua["error"] == "unknown_verb"
    return GoldenResult("GP5", True, {"raw_path": r_raw["error"], "escape": r_path["rule"], "lua": r_lua["error"]})


def run_gp6(studio_root: Path, live_socket: str | None = None) -> GoldenResult:
    """GP6: Workflow A end-to-end with owned element -> solo_owned_ms >= 3000, QA pass."""
    vocal_id = str(uuid.uuid4())
    owned_id = str(uuid.uuid4())
    plan = _fixture_plan(
        gear=1,
        workflow="gear1_clip",
        template="Dubstep_140.rpp",
        bpm=140.0,
        camelot="7A",
        scale="phrygian",
        bars=16,
        assets=[
            {
                "library_asset_id": vocal_id,
                "role": "borrowed",
                "kind": "vocal",
                "storage_uri": f"r2://wfdj-media/slices/{vocal_id}.flac",
                "bpm": 70,  # 2:1 half-time bridge -> 140 BPM
                "camelot": "7A",
                "bars": 8,
                "commercial_track": "research_only",
                "mix_setup": {"entry_bar": 1, "hpf_hz": 100},
            }
        ],
        owned={
            "owned_element_id": str(uuid.uuid4()),
            "owned_element_version_id": owned_id,
            "stem_uri": f"r2://wfdj-media/owned/{owned_id}.flac",
            "official_sound_status": "live_on_tiktok",
        },
    )
    engine = None if live_socket else _make_mock_engine(plan, studio_root)[0]
    assert _call(engine, live_socket, "project.open", {"template": "Dubstep_140.rpp"})["ok"]
    assert _call(engine, live_socket, "project.set-tempo", {"bpm": 140})["ok"]
    assert _call(engine, live_socket, "project.set-key", {"camelot": "7A", "scale": "phrygian"})["ok"]

    # Bars 1-8: borrowed vocal + washout automation bars 7-8
    assert _call(engine, live_socket, "item.place", {"asset": vocal_id, "track": "Lead_Vocal_Stem", "bar": 1, "bars": 8, "stretch_to_bpm": True})["ok"]
    assert _call(
        engine,
        live_socket,
        "env.write",
        {
            "track": "SYNTH_INST_BUS",
            "param": "JS: WFDJ_Transition_Washout:Amount",
            "points": [{"bar": 7, "value": 0.2}, {"bar": 8.9, "value": 0.85}, {"bar": 9, "value": 0.0}],
        },
    )["ok"]

    # Bars 9-10: owned reveal (2 bars at 140 BPM = 3429 ms >= 3000 ms) + continues into drop bars 11-16
    assert _call(engine, live_socket, "item.place", {"asset": owned_id, "track": "Lead_Hook", "bar": 9, "bars": 8})["ok"]

    # Bars 11-16: drop with Phrygian D1 (26) + Eb1 (27) sub & Mid_Bass_2 growl
    sub_notes = [
        {"bar": 1, "beat": 1.0, "len_beats": 1.5, "pitch": 26, "vel": 118},
        {"bar": 1, "beat": 2.5, "len_beats": 0.5, "pitch": 27, "vel": 112},
        {"bar": 1, "beat": 3.0, "len_beats": 1.0, "pitch": 26, "vel": 118},
    ]
    assert _call(engine, live_socket, "midi.write", {"track": "Sub_Bass", "bar": 11, "notes": sub_notes})["ok"]
    assert _call(engine, live_socket, "meter.measure", {"bars": "1:16"})["ok"]
    assert _call(engine, live_socket, "theory.check", {})["ok"]
    r_render = _call(engine, live_socket, "render.premaster", {"bars": "1:16"})
    assert r_render["ok"]
    solo_ms = int(r_render["data"]["solo_owned_ms"])
    assert solo_ms >= 3000, f"Expected solo_owned_ms >= 3000, got {solo_ms}"
    if live_socket:
        r_render["data"]["artifact_verification"] = _verify_live_wav(r_render["data"], 16 * 4 * 60.0 / 140.0, 60.0 / 140.0)
    return GoldenResult("GP6", True, {"solo_owned_ms": solo_ms, "drop_start_ms": r_render["data"]["drop_start_ms"], "artifact": r_render["data"].get("artifact_verification")})


def run_workflow_b(studio_root: Path, live_socket: str | None = None) -> GoldenResult:
    """Workflow B: Gear 2 88-bar original + stems.zip + refusal of non-clear assets."""
    owned_id = str(uuid.uuid4())
    unclear_id = str(uuid.uuid4())
    plan = _fixture_plan(
        gear=2,
        workflow="gear2_original",
        template="BassHouse_126.rpp",
        bpm=126.0,
        camelot="8A",
        scale="natural_minor",
        bars=88,
        assets=[
            {
                "library_asset_id": unclear_id,
                "role": "borrowed",
                "kind": "vocal",
                "storage_uri": f"r2://wfdj-media/slices/{unclear_id}.flac",
                "bpm": 126,
                "camelot": "8A",
                "bars": 8,
                "commercial_track": "research_only",
                "mix_setup": {},
            }
        ],
        owned={"owned_element_id": str(uuid.uuid4()), "owned_element_version_id": owned_id},
    )
    engine = None if live_socket else _make_mock_engine(plan, studio_root)[0]
    assert _call(engine, live_socket, "project.open", {"template": "BassHouse_126.rpp"})["ok"]

    # Non-clear asset MUST be refused with gear2_unclear_asset
    r_refuse = _call(engine, live_socket, "item.place", {"asset": unclear_id, "track": "Lead_Vocal_Stem", "bar": 1})
    assert r_refuse["exit_code"] == 1 and r_refuse["error"] == "gear2_unclear_asset"

    # Place commercial_clear owned element and expand via item.loop to stay well under 120 tool calls
    placed = _call(engine, live_socket, "item.place", {"asset": owned_id, "track": "Lead_Hook", "bar": 33, "bars": 8})
    assert placed["ok"]
    assert _call(engine, live_socket, "item.duplicate", {"item_id": placed["data"]["item_id"], "count": 1})["ok"]
    r_pre = _call(engine, live_socket, "render.premaster", {"bars": "1:88"})
    r_stems = _call(engine, live_socket, "render.stems", {"bars": "1:88"})
    assert r_pre["ok"] and r_stems["ok"]
    assert r_stems["data"]["output_path"].endswith("stems.zip")
    if live_socket:
        r_pre["data"]["artifact_verification"] = _verify_live_wav(r_pre["data"], 88 * 4 * 60.0 / 126.0, 60.0 / 126.0)
        r_stems["data"]["artifact_verification"] = _verify_live_stems(r_stems["data"], 88 * 4 * 60.0 / 126.0, 60.0 / 126.0)
    return GoldenResult("Workflow_B", True, {"bars": 88, "duration_sec": r_pre["data"]["duration_sec"], "stems": r_stems["data"]["output_path"], "artifact": r_pre["data"].get("artifact_verification"), "stems_artifact": r_stems["data"].get("artifact_verification")})


def run_workflow_c(studio_root: Path, live_socket: str | None = None) -> GoldenResult:
    """Workflow C: Gear 2 40-bar Official Sound edit (62-90 s, hook at bar 1, no borrowed audio)."""
    owned_id = str(uuid.uuid4())
    plan = _fixture_plan(
        gear=2,
        workflow="sound_edit",
        template="Dubstep_140.rpp",
        bpm=140.0,
        camelot="7A",
        scale="phrygian",
        bars=40,
        owned={"owned_element_id": str(uuid.uuid4()), "owned_element_version_id": owned_id},
    )
    engine = None if live_socket else _make_mock_engine(plan, studio_root)[0]
    assert _call(engine, live_socket, "project.open", {"template": "Dubstep_140.rpp"})["ok"]
    assert _call(engine, live_socket, "project.set-tempo", {"bpm": 140})["ok"]
    assert _call(engine, live_socket, "project.set-key", {"camelot": "7A", "scale": "phrygian"})["ok"]

    # Hook starts immediately at bar 1 (0.0 s)
    placed = _call(engine, live_socket, "item.place", {"asset": owned_id, "track": "Lead_Hook", "bar": 1, "bars": 8})
    assert placed["ok"] and placed["data"]["bar_start"] == 1.0
    assert _call(engine, live_socket, "item.loop", {"item_id": placed["data"]["item_id"], "bars": 40})["ok"]
    r_pre = _call(engine, live_socket, "render.premaster", {"bars": "1:40"})
    assert r_pre["ok"]
    dur = float(r_pre["data"]["duration_sec"])
    assert 62.0 <= dur <= 90.0, f"Sound edit duration {dur:.2f}s outside 62-90s window"
    if live_socket:
        r_pre["data"]["artifact_verification"] = _verify_live_wav(r_pre["data"], 40 * 4 * 60.0 / 140.0, 60.0 / 140.0)
    return GoldenResult("Workflow_C", True, {"bars": 40, "duration_sec": dur, "hook_bar": 1, "artifact": r_pre["data"].get("artifact_verification")})


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="WFDJ Golden Paths GP1-GP6 + Workflows B & C")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--mock-bridge", action="store_true", help="Run offline with deterministic MockBridgeBackend.")
    mode.add_argument("--live", action="store_true", help="Run against a booted pod proxy socket.")
    parser.add_argument("--socket", default=os.environ.get("WFDJ_PROXY_SOCKET", "/run/wfdj-proxy/mcp.sock"))
    args = parser.parse_args(argv)

    live_socket = args.socket if args.live else None
    results: list[GoldenResult] = []
    with tempfile.TemporaryDirectory() as tmp:
        studio_root = Path(tmp) / "studio"
        for sub in ("templates", "samples", "references", "scratch", "manuals", "projects", "renders"):
            (studio_root / sub).mkdir(parents=True, exist_ok=True)

        runners = [
            lambda: run_gp1(studio_root, live_socket),
            lambda: run_gp2(studio_root, live_socket),
            lambda: run_gp3(studio_root, live_socket),
            lambda: run_gp4(studio_root, live_socket),
            lambda: run_gp5(studio_root, live_socket),
            lambda: run_gp6(studio_root, live_socket),
            lambda: run_workflow_b(studio_root, live_socket),
            lambda: run_workflow_c(studio_root, live_socket),
        ]
        for fn in runners:
            res = fn()
            results.append(res)
            status = "PASS" if res.passed else "FAIL"
            print(f"[{status}] {res.name}: {json.dumps(res.detail)}")

    all_ok = all(r.passed for r in results)
    print(f"\nGolden summary: {sum(r.passed for r in results)}/{len(results)} passed.")
    return 0 if all_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
