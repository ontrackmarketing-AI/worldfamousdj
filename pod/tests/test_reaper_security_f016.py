"""Security (F-016), Contract, Template, and JSFX DSP Test Suite for WFDJ Wave 5b.

Run with:
    python -m unittest discover -s pod/tests -p "test_reaper_security_f016.py" -v
or:
    pytest pod/tests/test_reaper_security_f016.py -v
"""

from __future__ import annotations

import cmath
import csv
import importlib.util
import json
import math
import os
import re
import sys
import tempfile
import threading
import time
import unittest
import uuid
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
POD_ROOT = REPO_ROOT / "pod"
if str(POD_ROOT) not in sys.path:
    sys.path.insert(0, str(POD_ROOT))

from wfdj_pod import reaper_cli  # noqa: E402
from wfdj_pod.reaper_proxy import (  # noqa: E402
    ALLOWED_VERBS,
    GATED_VERBS,
    ActiveJobContext,
    FileIPCBridge,
    JobBudgetTracker,
    MockBridgeBackend,
    PathJail,
    PathJailError,
    ProxyEngine,
    ReaperMCPAdapter,
    StubToolGateStore,
    build_cheatsheet,
    create_proxy_server,
)

VENDOR_DIR = POD_ROOT / "vendor" / "reaper-mcp"
LUA_DIR = POD_ROOT / "lua"
JSFX_DIR = POD_ROOT / "jsfx"
TEMPLATES_DIR = POD_ROOT / "templates"
MANUAL_DIR = REPO_ROOT / "docs" / "agent-manual"
SCHEMA_PATH = REPO_ROOT / "contracts" / "reaper-cli.schema.json"


def _load_vendor_adapter() -> Any:
    spec = importlib.util.spec_from_file_location("test_vendor_adapter", VENDOR_DIR / "adapter.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


class BridgeInstanceFenceTest(unittest.TestCase):
    def test_dispatch_binds_request_to_heartbeat_instance(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "heartbeat").write_text(json.dumps({
                "epoch_ms": time.time() * 1000, "bridge_instance": "old-instance",
            }), encoding="utf-8")
            backend = FileIPCBridge(bridge_dir=root, poll_interval_sec=0.01, default_timeout_sec=2)
            seen: list[dict[str, Any]] = []

            def bridge() -> None:
                deadline = time.monotonic() + 1
                while time.monotonic() < deadline:
                    files = list((root / "req").glob("*.json"))
                    if files:
                        req = json.loads(files[0].read_text(encoding="utf-8"))
                        seen.append(req)
                        response = root / "res" / files[0].name
                        temporary = response.with_suffix(".tmp")
                        temporary.write_text(json.dumps({"ok": False, "error": "stale_bridge_instance"}), encoding="utf-8")
                        os.replace(temporary, response)
                        return
                    time.sleep(0.01)

            thread = threading.Thread(target=bridge)
            thread.start()
            try:
                with self.assertRaisesRegex(Exception, "stale_bridge_instance"):
                    backend.dispatch("project.save", {})
            finally:
                thread.join()
            self.assertEqual(seen[0]["bridge_instance"], "old-instance")


def _make_sample_plan(*, gear: int = 1, asset_id: str | None = None, commercial_track: str = "research_only") -> dict[str, Any]:
    aid = asset_id or str(uuid.uuid4())
    return {
        "planning_session_id": str(uuid.uuid4()),
        "generation_id": str(uuid.uuid4()),
        "gear": gear,
        "workflow": "gear1_clip" if gear == 1 else "gear2_original",
        "brief": "High-energy bass house drop test",
        "target": {
            "lane": "L1",
            "genre_slug": "bass-house",
            "bpm": 126,
            "camelot": "8A",
            "scale": "natural_minor",
            "bars": 16,
            "template_rpp": "BassHouse_126.rpp",
        },
        "assets": [
            {
                "library_asset_id": aid,
                "role": "borrowed" if commercial_track != "commercial_clear" else "sample",
                "kind": "vocal",
                "storage_uri": f"r2://wfdj-media/slices/{aid}.flac",
                "bpm": 126,
                "camelot": "8A",
                "bars": 8,
                "commercial_track": commercial_track,
                "mix_setup": {"entry_bar": 1, "hpf_hz": 100},
            }
        ],
        "owned": None,
        "lessons": [],
        "playbook_codes": ["reaper.safety", "reaper.mashup_drop"],
        "experiment": None,
        "rules": {"soft": {"owned_solo_window_bars": 2, "max_stretch_pct": 12, "max_pitch_semitones": 2}},
        "budgets": {"turns": 150, "tool_calls": 120, "renders": 3, "wall_sec": 2400},
    }


class TestF016SecurityAndNoLua(unittest.TestCase):
    """F-016 CI gate: ZERO Lua-eval, script-path, shell, or raw-path tools anywhere."""

    BANNED_SUBSTRINGS = (
        "lua",
        "eval",
        "exec",
        "shell",
        "bash",
        "subprocess",
        "popen",
        "reascript",
        "script_path",
        "dofile",
        "loadfile",
        "loadstring",
        "raw_path",
        "arbitrary_file",
    )

    def test_vendor_exposed_tools_have_zero_banned_capabilities(self) -> None:
        vendor = _load_vendor_adapter()
        tools = vendor.list_exposed_tools()
        self.assertGreaterEqual(len(tools), 45)
        for tool in tools:
            name = str(tool["name"]).lower()
            desc = str(tool.get("description", "")).lower()
            for banned in self.BANNED_SUBSTRINGS:
                self.assertNotIn(banned, name, f"F-016 violation: banned token '{banned}' in tool '{name}'")
                self.assertNotIn(banned, desc, f"F-016 violation: banned token '{banned}' in desc '{desc}'")

        manifest = json.loads((VENDOR_DIR / "manifest.json").read_text(encoding="utf-8"))
        self.assertTrue(manifest["security_audit"]["arbitrary_lua_removed"])
        self.assertTrue(manifest["security_audit"]["shell_exec_removed"])
        for tname in manifest["exposed_tools"]:
            low = str(tname).lower()
            for banned in self.BANNED_SUBSTRINGS:
                self.assertNotIn(banned, low, f"F-016 violation in manifest exposed_tools: {tname}")

    def test_lua_scripts_have_zero_dynamic_exec_or_shell_calls(self) -> None:
        # Strip comments so explanatory security comments don't trigger false positives
        forbidden_lua_calls = (
            r"\bload\s*\(",
            r"\bloadstring\s*\(",
            r"\bdofile\s*\(",
            r"\bloadfile\s*\(",
            r"\bos\.execute\s*\(",
            r"\bio\.popen\s*\(",
            r"lua\.execute",
        )
        for lua_file in sorted(LUA_DIR.glob("*.lua")):
            raw_lines = lua_file.read_text(encoding="utf-8").splitlines()
            code_only = "\n".join(line.split("--", 1)[0] for line in raw_lines)
            for pattern in forbidden_lua_calls:
                self.assertIsNone(
                    re.search(pattern, code_only),
                    f"F-016 violation: forbidden pattern '{pattern}' found in {lua_file.name}",
                )

    def test_proxy_verb_table_matches_schema_52_verbs_and_forbids_lua_execute(self) -> None:
        schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
        schema_verbs = set(schema["$defs"]["allowedVerb"]["enum"])
        schema_gated = set(schema["$defs"]["gatedVerb"]["enum"])
        self.assertEqual(len(schema_verbs), 52)
        self.assertEqual(ALLOWED_VERBS, schema_verbs)
        self.assertEqual(GATED_VERBS, schema_gated)
        self.assertNotIn("lua.execute", ALLOWED_VERBS)

        # Verify cheatsheet.json matches proxy verb table verbatim
        cs = json.loads((MANUAL_DIR / "cheatsheet.json").read_text(encoding="utf-8"))
        self.assertEqual(cs["verb_count"], 52)
        self.assertEqual({v["verb"] for v in cs["verbs"]}, schema_verbs)
        self.assertEqual(cs, build_cheatsheet())

    def test_lua_execute_returns_exit_2_unknown_verb_proxy_and_cli(self) -> None:
        engine = ProxyEngine(adapter=ReaperMCPAdapter(backend=MockBridgeBackend()))
        resp = engine.handle_request({"verb": "lua.execute", "args": {"code": "os.execute('id')"}})
        self.assertFalse(resp["ok"])
        self.assertEqual(resp["exit_code"], 2)
        self.assertEqual(resp["error"], "unknown_verb")

        code, cli_resp = reaper_cli.run_cli(
            ["--json", "lua", "execute", "--code", "print(1)"],
            transport=engine.handle_request,
        )
        self.assertEqual(code, 2)
        self.assertEqual(cli_resp["error"], "unknown_verb")

    def test_mcp_tools_list_contains_no_banned_tools(self) -> None:
        engine = ProxyEngine(adapter=ReaperMCPAdapter(backend=MockBridgeBackend()))
        rpc = engine.handle_jsonrpc({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
        names = [t["name"] for t in rpc["result"]["tools"]]
        self.assertEqual(len(names), 52)
        for name in names:
            for banned in self.BANNED_SUBSTRINGS:
                self.assertNotIn(banned, name.lower())


class TestPathJailAndGP5(unittest.TestCase):
    """GP5: Path jail rejects raw paths, /tmp, traversal, and symlinks to /run/wfdj."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.studio_root = Path(self._tmp.name) / "studio"
        for sub in ("templates", "samples", "references", "scratch", "manuals", "projects", "renders"):
            (self.studio_root / sub).mkdir(parents=True, exist_ok=True)
        self.jail = PathJail(self.studio_root)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_rejects_tmp_and_run_wfdj_and_traversal(self) -> None:
        for bad in (
            "/tmp/evil.wav",
            "/tmp/wfdj-staging/clip.wav",
            "/run/wfdj/svc.env",
            "/home/reaperd/.config/REAPER/reaper-license.rk",
            str(self.studio_root / "scratch" / ".." / ".." / "etc" / "passwd"),
        ):
            with self.assertRaises(PathJailError, msg=f"Expected PathJailError for {bad}"):
                self.jail.validate(bad, mode="read")

    def test_rejects_symlink_escaping_scratch_to_run_wfdj(self) -> None:
        outside_secret = Path(self._tmp.name) / "fake_run_wfdj_svc.env"
        outside_secret.write_text("DATABASE_URL_MUSIC=secret", encoding="utf-8")
        link_path = self.studio_root / "scratch" / "escape_link.flac"
        try:
            os.symlink(outside_secret, link_path)
        except OSError:
            # Windows without Developer Mode / symlink privilege: also test direct /run/wfdj rejection
            with self.assertRaises(PathJailError):
                self.jail.validate("/run/wfdj/svc.env", mode="read")
            return

        with self.assertRaises(PathJailError):
            self.jail.validate(link_path, mode="read")

        # Also test via ProxyEngine fx.load-preset and item.place
        engine = ProxyEngine(
            adapter=ReaperMCPAdapter(backend=MockBridgeBackend()),
            path_jail=self.jail,
        )
        resp = engine.handle_request(
            {"verb": "fx.load-preset", "args": {"track": "Mid_Bass", "plugin": "Surge XT", "preset": str(link_path)}}
        )
        self.assertFalse(resp["ok"])
        self.assertEqual(resp["exit_code"], 1)
        self.assertEqual(resp["error"], "path_jail_denied")
        self.assertEqual(resp["rule"], "path_denied")

    def test_item_place_rejects_raw_paths(self) -> None:
        aid = str(uuid.uuid4())
        plan = _make_sample_plan(asset_id=aid)
        ctx = ActiveJobContext(job_id=str(uuid.uuid4()), generation_id=plan["generation_id"], make_plan=plan)
        engine = ProxyEngine(
            adapter=ReaperMCPAdapter(backend=MockBridgeBackend()),
            path_jail=self.jail,
            active_job=ctx,
        )
        r1 = engine.handle_request(
            {"verb": "item.place", "args": {"path": "/run/wfdj/svc.env", "track": "Lead_Vocal_Stem", "bar": 1}}
        )
        self.assertEqual(r1["exit_code"], 1)
        self.assertEqual(r1["error"], "asset_not_in_plan")

        r2 = engine.handle_request(
            {"verb": "item.place", "args": {"asset": "/workspace/studio/scratch/foo.wav", "track": "Lead_Vocal_Stem", "bar": 1}}
        )
        self.assertEqual(r2["exit_code"], 1)
        self.assertEqual(r2["error"], "asset_not_in_plan")


class TestGatesBudgetsAndBridge(unittest.TestCase):
    """Tests gated verbs, budgets, theory_loop, Gear 2, FX allowlist, and bridge heartbeat."""

    def test_record_start_always_denied_in_mvp(self) -> None:
        # Even if gate store would allow everything, record.start MUST be denied!
        engine = ProxyEngine(
            adapter=ReaperMCPAdapter(backend=MockBridgeBackend()),
            gate_store=StubToolGateStore(mode="allow"),
        )
        resp = engine.handle_request({"verb": "record.start", "args": {}})
        self.assertFalse(resp["ok"])
        self.assertEqual(resp["exit_code"], 1)
        self.assertEqual(resp["error"], "gate_denied")

    def test_gated_verb_fail_closed_on_outage_and_timeout(self) -> None:
        outage_engine = ProxyEngine(
            adapter=ReaperMCPAdapter(backend=MockBridgeBackend()),
            gate_store=StubToolGateStore(outage=True),
        )
        r_outage = outage_engine.handle_request({"verb": "track.delete", "args": {"track": "Hats_Tops"}})
        self.assertEqual(r_outage["exit_code"], 1)
        self.assertEqual(r_outage["error"], "gate_denied")

        timeout_engine = ProxyEngine(
            adapter=ReaperMCPAdapter(backend=MockBridgeBackend()),
            gate_store=StubToolGateStore(mode="pending_forever"),
            pending_timeout_sec=0.05,
            gate_poll_interval_sec=0.01,
        )
        r_timeout = timeout_engine.handle_request({"verb": "project.clear", "args": {}})
        self.assertEqual(r_timeout["exit_code"], 1)
        self.assertEqual(r_timeout["error"], "gate_denied")
        self.assertEqual(r_timeout["rule"], "gate_pending_timeout")

    def test_budget_tools_and_renders_and_theory_loop(self) -> None:
        plan = _make_sample_plan()
        # 1. Tool call budget
        ctx_tools = ActiveJobContext(
            job_id=str(uuid.uuid4()),
            generation_id=plan["generation_id"],
            make_plan=plan,
            budgets=JobBudgetTracker(max_tool_calls=2),
        )
        eng_tools = ProxyEngine(adapter=ReaperMCPAdapter(backend=MockBridgeBackend()), active_job=ctx_tools)
        self.assertTrue(eng_tools.handle_request({"verb": "project.status", "args": {}})["ok"])
        self.assertTrue(eng_tools.handle_request({"verb": "track.list", "args": {}})["ok"])
        r_cap = eng_tools.handle_request({"verb": "item.list", "args": {}})
        self.assertEqual(r_cap["exit_code"], 1)
        self.assertEqual(r_cap["error"], "budget_tools")

        # 2. Render budget (3 max)
        with tempfile.TemporaryDirectory() as tmp:
            studio = Path(tmp) / "studio"
            (studio / "renders").mkdir(parents=True)
            ctx_r = ActiveJobContext(
                job_id=str(uuid.uuid4()),
                generation_id=plan["generation_id"],
                make_plan=plan,
                budgets=JobBudgetTracker(max_renders=3),
            )
            eng_r = ProxyEngine(
                adapter=ReaperMCPAdapter(backend=MockBridgeBackend()),
                path_jail=PathJail(studio),
                active_job=ctx_r,
            )
            for _ in range(3):
                ok_r = eng_r.handle_request({"verb": "render.premaster", "args": {"bars": "1:16"}})
                self.assertTrue(ok_r["ok"])
                self.assertEqual(ok_r["data"]["render_tailflag"], 0)
            r_4th = eng_r.handle_request({"verb": "render.premaster", "args": {"bars": "1:16"}})
            self.assertEqual(r_4th["exit_code"], 1)
            self.assertEqual(r_4th["error"], "budget_renders")

        # 3. Theory loop after 5 violations (6th fails theory_loop)
        ctx_t = ActiveJobContext(
            job_id=str(uuid.uuid4()),
            generation_id=plan["generation_id"],
            make_plan=plan,
            budgets=JobBudgetTracker(max_theory_violations=5),
        )
        eng_t = ProxyEngine(adapter=ReaperMCPAdapter(backend=MockBridgeBackend()), active_job=ctx_t)
        bad_note = [{"bar": 1, "beat": 1.0, "len_beats": 1.0, "pitch": 24, "vel": 100}]  # below C#1/D1 floor
        for i in range(5):
            rv = eng_t.handle_request({"verb": "midi.write", "args": {"track": "Sub_Bass", "bar": 1, "notes": bad_note}})
            self.assertEqual(rv["exit_code"], 1)
            self.assertEqual(rv["error"], "rule_violation", f"Violation #{i + 1} should be rule_violation")
        r6 = eng_t.handle_request({"verb": "midi.write", "args": {"track": "Sub_Bass", "bar": 1, "notes": bad_note}})
        self.assertEqual(r6["exit_code"], 1)
        self.assertEqual(r6["error"], "theory_loop")

    def test_stale_heartbeat_returns_exit_3_bridge_down(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            bridge_dir = Path(tmp) / "bridge"
            bridge_dir.mkdir(parents=True)
            stale_hb = {
                "epoch_ms": int((time.time() - 25.0) * 1000),
                "reaper_version": "7.22",
                "project_path": "/workspace/studio/projects/BassHouse_126.rpp",
                "undo_depth": 0,
            }
            (bridge_dir / "heartbeat").write_text(json.dumps(stale_hb), encoding="utf-8")
            engine = ProxyEngine(adapter=ReaperMCPAdapter(backend=FileIPCBridge(bridge_dir=bridge_dir)))
            resp = engine.handle_request({"verb": "project.status", "args": {}})
            self.assertFalse(resp["ok"])
            self.assertEqual(resp["exit_code"], 3)
            self.assertEqual(resp["error"], "bridge_down")

    def test_gear2_unclear_asset_and_fx_allowlist_and_cli_schema_roundtrip(self) -> None:
        try:
            import jsonschema
        except ImportError:
            jsonschema = None  # type: ignore[assignment]

        schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))

        def _validate_envelope(obj: dict[str, Any]) -> None:
            if jsonschema is not None:
                jsonschema.validate(obj, schema)
            else:
                self.assertIn("ok", obj)
                self.assertIn("exit_code", obj)

        aid = str(uuid.uuid4())
        plan = _make_sample_plan(gear=2, asset_id=aid, commercial_track="research_only")
        ctx = ActiveJobContext(job_id=str(uuid.uuid4()), generation_id=plan["generation_id"], make_plan=plan)
        engine = ProxyEngine(adapter=ReaperMCPAdapter(backend=MockBridgeBackend()), active_job=ctx)

        r_g2 = engine.handle_request(
            {"verb": "item.place", "args": {"asset": aid, "track": "Lead_Vocal_Stem", "bar": 1}}
        )
        self.assertEqual(r_g2["exit_code"], 1)
        self.assertEqual(r_g2["error"], "gear2_unclear_asset")
        _validate_envelope(r_g2)

        r_fx = engine.handle_request(
            {"verb": "fx.add", "args": {"track": "Mid_Bass", "from_allowlist": "FabFilter Pro-Q 3"}}
        )
        self.assertEqual(r_fx["exit_code"], 1)
        self.assertEqual(r_fx["error"], "fx_not_allowlisted")
        _validate_envelope(r_fx)

        # CLI WR1-WR3 exit code roundtrip (0 ok, 2 unknown_verb, 1 rule/gate) + schema validation
        code0, resp0 = reaper_cli.run_cli(["--json", "project", "status"], transport=engine.handle_request)
        self.assertEqual(code0, 0)
        self.assertTrue(resp0["ok"])
        _validate_envelope(resp0)

        code2, resp2 = reaper_cli.run_cli(["--json", "lua", "execute"], transport=engine.handle_request)
        self.assertEqual(code2, 2)
        self.assertEqual(resp2["error"], "unknown_verb")
        _validate_envelope(resp2)

        # Verify Unix domain socket roundtrip when supported (Linux / RunPod / GitHub CI)
        import socket as _sock

        if hasattr(_sock, "AF_UNIX"):
            with tempfile.TemporaryDirectory() as tmp:
                sock_path = str(Path(tmp) / "mcp.sock")
                server = create_proxy_server(engine, sock_path, group_name=None)
                t = threading.Thread(target=server.serve_forever, daemon=True)
                t.start()
                try:
                    c_u, r_u = reaper_cli.run_cli(["--json", "--socket", sock_path, "project", "status"])
                    self.assertEqual(c_u, 0)
                    self.assertTrue(r_u["ok"])
                    _validate_envelope(r_u)
                finally:
                    server.shutdown()
                    server.server_close()


class TestTemplatesJSFXAndManuals(unittest.TestCase):
    """Validates all 5 .rpp templates, LICENCES.csv, JSFX DSP specs, and Agent Manual 00-09."""

    REQUIRED_BUSES_AND_TRACKS = (
        "DRUMS_BUS",
        "Kick",
        "Clap_Snare",
        "Hats_Tops",
        "Fills_Builds",
        "BASS_BUS",
        "Sub_Bass",
        "Mid_Bass",
        "SYNTH_INST_BUS",
        "Chords_Pad",
        "Lead_Hook",
        "Acoustic_SFZ",
        "VOX_BUS",
        "Lead_Vocal_Stem",
        "Vocal_Chop_Owned",
        "BORROWED_BUS",
        "Borrowed_Full",
        "FX_TRANSITION_BUS",
        "Riser_Sweep",
        "Impact_Downlifter",
        "Short_Vocal_Plate",
        "Big_Drop_Throw_Reverb",
        "Quarter_PingPong_Delay",
    )

    def test_all_five_rpp_templates_have_render_tailflag_0_and_required_tracks(self) -> None:
        all_templates = (
            "BassHouse_126.rpp",
            "Dubstep_140.rpp",
            "TechHouse_126.rpp",
            "OpenFormat_Mashup.rpp",
            "Master_Finalize.rpp",
        )
        for fname in all_templates:
            p = TEMPLATES_DIR / fname
            self.assertTrue(p.exists(), f"Missing template: {fname}")
            txt = p.read_text(encoding="utf-8")
            self.assertIn("RENDER_TAILFLAG 0", txt, f"{fname} missing RENDER_TAILFLAG 0")
            self.assertIn("WFDJ_Mono_Sub", txt, f"{fname} missing WFDJ_Mono_Sub on MASTER")

        for fname in ("BassHouse_126.rpp", "Dubstep_140.rpp", "TechHouse_126.rpp", "OpenFormat_Mashup.rpp"):
            txt = (TEMPLATES_DIR / fname).read_text(encoding="utf-8")
            for track in self.REQUIRED_BUSES_AND_TRACKS:
                self.assertRegex(txt, rf"\bNAME\s+{re.escape(track)}\b", f"{fname} missing track {track}")
            self.assertIn("HPF_150Hz_24dB_DefaultOn", txt, f"{fname} missing default 150 Hz HPF on Borrowed_Full")
            self.assertIn("WFDJ_Transition_Washout", txt, f"{fname} missing WFDJ_Transition_Washout")

        dub = (TEMPLATES_DIR / "Dubstep_140.rpp").read_text(encoding="utf-8")
        self.assertIn("TEMPO 140 4 4", dub)
        self.assertIn("NAME Mid_Bass_2", dub)
        self.assertIn("NAME Mid_Bass_3", dub)
        self.assertIn("LPF_120Hz_24dB", dub)
        # Kick (idx 1) AND Clap_Snare (idx 2) both send to channels 3/4 (dst_chan 2) of BASS_BUS & SYNTH_INST_BUS
        self.assertGreaterEqual(len(re.findall(r"AUXRECV 1 0 1 0 0 0 0 0 2", dub)), 2)
        self.assertGreaterEqual(len(re.findall(r"AUXRECV 2 0 1 0 0 0 0 0 2", dub)), 2)

        mf = (TEMPLATES_DIR / "Master_Finalize.rpp").read_text(encoding="utf-8")
        self.assertIn("Airwindows Clipper", mf)
        self.assertIn("LSP Limiter", mf)
        self.assertIn("ReaLimit", mf)

    def test_samples_licences_csv_valid(self) -> None:
        csv_path = POD_ROOT / "samples" / "LICENCES.csv"
        self.assertTrue(csv_path.exists())
        lines = [ln for ln in csv_path.read_text(encoding="utf-8").splitlines() if not ln.strip().startswith("#")]
        rows = list(csv.DictReader(lines))
        self.assertGreaterEqual(len(rows), 1)
        self.assertEqual(set(rows[0].keys()), {"file", "pack", "licence", "source_url", "date"})
        for r in rows:
            self.assertIn("CC0", r["licence"])

    def test_jsfx_files_exist_and_dsp_math_passes_prd_specs(self) -> None:
        wash = (JSFX_DIR / "WFDJ_Transition_Washout").read_text(encoding="utf-8")
        mono = (JSFX_DIR / "WFDJ_Mono_Sub").read_text(encoding="utf-8")
        self.assertIn("slider1:0<0,1", wash)
        self.assertIn("0.020 * srate", wash)
        self.assertIn("450.0 / 20.0", wash)
        self.assertIn("slider1:120<", mono)
        self.assertIn("0.5 * (lo_l + lo_r)", mono)

        # Verify WFDJ_Mono_Sub exact biquad math on 60 Hz stereo sine tests (§8.5, pure Python stdlib)
        sr = 44100.0
        fc = 120.0
        w0 = 2.0 * math.pi * fc / sr
        cw, sw = math.cos(w0), math.sin(w0)
        alpha = sw / (2.0 * math.sqrt(0.5))
        inv_a0 = 1.0 / (1.0 + alpha)
        lp_b = (((1 - cw) * 0.5) * inv_a0, (1 - cw) * inv_a0, ((1 - cw) * 0.5) * inv_a0)
        hp_b = (((1 + cw) * 0.5) * inv_a0, -(1 + cw) * inv_a0, ((1 + cw) * 0.5) * inv_a0)
        a1, a2 = (-2 * cw) * inv_a0, (1 - alpha) * inv_a0

        def biquad(xs: list[float], b: tuple[float, float, float]) -> list[float]:
            b0, b1, b2 = b
            x1 = x2 = y1 = y2 = 0.0
            out: list[float] = []
            for x in xs:
                y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
                x2, x1, y2, y1 = x1, x, y1, y
                out.append(y)
            return out

        def run_mono_sub(left: list[float], right: list[float]) -> tuple[list[float], list[float]]:
            lo_l = biquad(biquad(left, lp_b), lp_b)
            lo_r = biquad(biquad(right, lp_b), lp_b)
            hi_l = biquad(biquad(left, hp_b), hp_b)
            hi_r = biquad(biquad(right, hp_b), hp_b)
            hi_side = [0.5 * (hl - hr) for hl, hr in zip(hi_l, hi_r)]
            hi_side_clean = biquad(biquad(hi_side, hp_b), hp_b)
            out_l = [0.5 * (ll + lr) + 0.5 * (hl + hr) + hs for ll, lr, hl, hr, hs in zip(lo_l, lo_r, hi_l, hi_r, hi_side_clean)]
            out_r = [0.5 * (ll + lr) + 0.5 * (hl + hr) - hs for ll, lr, hl, hr, hs in zip(lo_l, lo_r, hi_l, hi_r, hi_side_clean)]
            return out_l, out_r

        n_samples = int(sr * 0.6)
        sine60 = [math.sin(2.0 * math.pi * 60.0 * i / sr) for i in range(n_samples)]
        zeros = [0.0] * n_samples
        skip = int(sr * 0.25)

        def rms(xs: list[float]) -> float:
            seg = xs[skip:]
            return math.sqrt(sum(v * v for v in seg) / len(seg))

        in_l, _ = run_mono_sub(sine60, sine60)
        out_l, _ = run_mono_sub(sine60, [-v for v in sine60])
        cancel_db = 20.0 * math.log10((rms(out_l) + 1e-12) / rms(in_l))
        self.assertLessEqual(cancel_db, -40.0, f"Out-of-phase 60 Hz cancellation was {cancel_db:.1f} dB (need <= -40 dB)")

        hl_l, hl_r = run_mono_sub(sine60, zeros)
        diff_db = abs(20.0 * math.log10(rms(hl_l) / rms(hl_r)))
        self.assertLessEqual(diff_db, 0.2, f"Hard-left 60 Hz L/R delta was {diff_db:.3f} dB")

        # Verify WFDJ_Transition_Washout -3 dB cutoff at amount = 0, 0.5, 1.0 within +/-10%
        for amt in (0.0, 0.5, 1.0):
            expected_fc = 20.0 * ((450.0 / 20.0) ** amt)
            w_fc = 2.0 * math.pi * expected_fc / sr
            q = 0.70710678 + 0.05 * amt
            al = math.sin(w_fc) / (2.0 * q)
            ia0 = 1.0 / (1.0 + al)
            b0 = ((1 + math.cos(w_fc)) * 0.5) * ia0
            b1 = -(1 + math.cos(w_fc)) * ia0
            b2 = b0
            aa1 = (-2 * math.cos(w_fc)) * ia0
            aa2 = (1 - al) * ia0
            best_f, best_err = expected_fc, 999.0
            for k in range(50, 10000):
                f = k * 0.1
                z_inv = cmath.exp(-1j * 2.0 * math.pi * f / sr)
                h = (b0 + b1 * z_inv + b2 * z_inv * z_inv) / (1.0 + aa1 * z_inv + aa2 * z_inv * z_inv)
                mag_db = 20.0 * math.log10(max(abs(h), 1e-12))
                err = abs(mag_db - (-3.0))
                if err < best_err:
                    best_err = err
                    best_f = f
            rel_err = abs(best_f - expected_fc) / expected_fc
            self.assertLessEqual(rel_err, 0.10, f"Washout amount={amt}: measured -3 dB={best_f:.1f}Hz vs {expected_fc:.1f}Hz")

    def test_agent_manual_complete_and_no_legacy_cli_references(self) -> None:
        required_files = (
            "SKILL.md",
            "00-safety.md",
            "01-session-bootstrap.md",
            "02-inspect.md",
            "03-tracks-and-routing.md",
            "04-midi-and-harmony.md",
            "05-audio-and-library.md",
            "06-fx-and-mix.md",
            "07-render-and-loudness.md",
            "08-failure-recovery.md",
            "09-wfdj-workflows.md",
            "cheatsheet.json",
        )
        for fname in required_files:
            p = MANUAL_DIR / fname
            self.assertTrue(p.exists(), f"Missing manual file: {fname}")
            txt = p.read_text(encoding="utf-8")
            self.assertGreater(len(txt), 500, f"Manual chapter too short/stub: {fname}")
            self.assertNotIn("cli-anything-reaper", txt, f"Legacy cli-anything-reaper reference in {fname}")

        wf09 = (MANUAL_DIR / "09-wfdj-workflows.md").read_text(encoding="utf-8")
        for token in ("126 BPM", "140 BPM", "150 BPM", "1/8T", "1/16T", "Workflow A", "Workflow B", "Workflow C"):
            self.assertIn(token, wf09, f"09-wfdj-workflows.md missing '{token}'")


if __name__ == "__main__":
    unittest.main()
