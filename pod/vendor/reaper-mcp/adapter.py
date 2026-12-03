"""Vendored, stripped REAPER MCP adapter (SP-REAPER / xDarkzx/Reaper-MCP file-IPC design).

All Lua-eval, script-path execution, shell execution, and arbitrary raw file-path
tools have been physically deleted from this adapter (F-016). This module is
strictly an internal backend for ``wfdj-reaper-proxy`` and is NEVER registered
directly with ``dsh`` or placed on UID ``studio``'s PATH.
"""

from __future__ import annotations

import copy
import json
import os
import sys
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

MANIFEST_PATH = Path(__file__).with_name("manifest.json")

# Security F-016: substrings/tokens that MUST NEVER appear in any exposed tool name
# or parameter schema. Enforced by CI in pod/tests/test_reaper_security_f016.py.
BANNED_TOOL_PATTERNS: tuple[str, ...] = (
    "lua",
    "eval",
    "exec",
    "shell",
    "bash",
    "cmd",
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

# Exact mapping from WFDJ WR verb -> stripped internal adapter tool name.
VERB_TO_TOOL: dict[str, str] = {
    "project.status": "project_status",
    "project.describe": "project_describe",
    "project.open": "project_open_template",
    "project.save": "project_save",
    "project.set-tempo": "project_set_tempo",
    "project.set-key": "project_set_key",
    "project.clear": "project_clear",
    "project.revert": "project_revert",
    "track.list": "track_list",
    "track.describe": "track_describe",
    "track.rename": "track_rename",
    "track.set-volume": "track_set_volume",
    "track.set-pan": "track_set_pan",
    "track.mute": "track_mute",
    "track.solo": "track_solo",
    "track.set-send": "track_set_send",
    "track.create": "track_create",
    "track.delete": "track_delete",
    "track.freeze": "track_freeze",
    "item.list": "item_list",
    "item.place": "item_place_resolved",
    "item.move": "item_move",
    "item.trim": "item_trim",
    "item.split": "item_split",
    "item.fade": "item_fade",
    "item.set-gain": "item_set_gain",
    "item.reverse": "item_reverse",
    "item.duplicate": "item_duplicate",
    "item.loop": "item_loop",
    "item.bounce": "item_bounce",
    "item.mute": "item_mute",
    "item.delete": "item_delete",
    "item.delete_all": "item_delete_all",
    "midi.write": "midi_write",
    "midi.clear": "midi_clear",
    "fx.list": "fx_list",
    "fx.params": "fx_params",
    "fx.set-param": "fx_set_param",
    "fx.bypass": "fx_bypass",
    "fx.load-preset": "fx_load_preset",
    "fx.add": "fx_add",
    "env.write": "env_write",
    "meter.measure": "meter_measure",
    "render.premaster": "render_premaster",
    "render.stems": "render_stems",
    "render.overwrite": "render_overwrite",
    "session.undo": "session_undo",
    "session.redo": "session_redo",
    "session.heartbeat": "session_heartbeat",
    "session.checkpoint": "session_checkpoint",
}

EXPOSED_TOOLS: tuple[dict[str, Any], ...] = tuple(
    {
        "name": tool_name,
        "wr_verb": verb,
        "description": f"Stripped REAPER bridge action for {verb}",
        "mutating": verb
        not in {
            "project.status",
            "project.describe",
            "track.list",
            "track.describe",
            "item.list",
            "fx.list",
            "fx.params",
            "meter.measure",
            "session.heartbeat",
            "session.checkpoint",
        },
    }
    for verb, tool_name in VERB_TO_TOOL.items()
)


def list_exposed_tools() -> list[dict[str, Any]]:
    """Return a copy of the stripped upstream tool catalog (audited by F-016 CI)."""
    return [dict(item) for item in EXPOSED_TOOLS]


class BridgeDownError(RuntimeError):
    """Raised when the REAPER heartbeat is missing or stale (> 10 s)."""


class BridgeTimeoutError(RuntimeError):
    """Raised when REAPER does not answer a file-IPC request before timeout."""


class BridgeExecutionError(RuntimeError):
    """Raised when REAPER returns an execution error for a valid verb."""


class FileIPCBridge:
    """Atomic file-IPC client talking to ``wfdj_bridge.lua`` under ``bridge_dir``."""

    def __init__(
        self,
        bridge_dir: str | Path = "/studio/scratch/bridge",
        heartbeat_max_age_sec: float = 10.0,
        poll_interval_sec: float = 0.05,
        default_timeout_sec: float = 60.0,
    ) -> None:
        self.bridge_dir = Path(bridge_dir)
        self.req_dir = self.bridge_dir / "req"
        self.res_dir = self.bridge_dir / "res"
        self.heartbeat_path = self.bridge_dir / "heartbeat"
        self.heartbeat_max_age_sec = heartbeat_max_age_sec
        self.poll_interval_sec = poll_interval_sec
        self.default_timeout_sec = default_timeout_sec
        self._seq = 0
        self.expected_instance: str | None = None

    def read_heartbeat(self) -> dict[str, Any]:
        """Read and validate the heartbeat file written every 1 s by ``wfdj_bridge.lua``."""
        if not self.heartbeat_path.exists():
            raise BridgeDownError(f"Heartbeat file missing: {self.heartbeat_path}")
        try:
            raw = self.heartbeat_path.read_text(encoding="utf-8")
            hb = json.loads(raw)
        except Exception as exc:
            raise BridgeDownError(f"Corrupt heartbeat file: {exc}") from exc

        epoch_ms = hb.get("epoch_ms")
        if not isinstance(epoch_ms, (int, float)):
            raise BridgeDownError("Heartbeat missing numeric epoch_ms")

        age_sec = max(0.0, (time.time() * 1000.0 - float(epoch_ms)) / 1000.0)
        hb["age_sec"] = round(age_sec, 3)
        if age_sec > self.heartbeat_max_age_sec:
            raise BridgeDownError(
                f"REAPER heartbeat stale ({age_sec:.2f}s > {self.heartbeat_max_age_sec:.1f}s)"
            )
        return hb

    def dispatch(
        self,
        verb: str,
        args: dict[str, Any],
        *,
        undo_block: str | None = None,
        timeout_sec: float | None = None,
    ) -> dict[str, Any]:
        """Dispatch an allowlisted verb to ``wfdj_bridge.lua`` via atomic temp-rename IPC."""
        if verb not in VERB_TO_TOOL:
            raise ValueError(f"Verb not allowed in vendored adapter: {verb}")

        if verb == "session.heartbeat":
            return self.read_heartbeat()

        heartbeat = self.read_heartbeat()
        bridge_instance = heartbeat.get("bridge_instance")
        if not isinstance(bridge_instance, str) or not bridge_instance:
            raise BridgeDownError("Heartbeat missing bridge instance")
        if self.expected_instance is not None and bridge_instance != self.expected_instance:
            raise BridgeDownError("Bridge instance changed during bound job")
        self.req_dir.mkdir(parents=True, exist_ok=True)
        self.res_dir.mkdir(parents=True, exist_ok=True)

        self._seq += 1
        seq = f"{int(time.time() * 1000)}_{self._seq:06d}_{uuid.uuid4().hex[:8]}"
        req_tmp = self.req_dir / f"{seq}.json.tmp"
        req_file = self.req_dir / f"{seq}.json"
        res_file = self.res_dir / f"{seq}.json"

        payload = {
            "seq": seq,
            "action": VERB_TO_TOOL[verb],
            "verb": verb,
            "args": args,
            "undo_block": undo_block,
            "sent_epoch_ms": int(time.time() * 1000),
            "bridge_instance": bridge_instance,
        }
        req_tmp.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
        os.replace(req_tmp, req_file)

        deadline = time.monotonic() + (timeout_sec or self.default_timeout_sec)
        while time.monotonic() < deadline:
            if res_file.exists():
                try:
                    raw = res_file.read_text(encoding="utf-8")
                    result = json.loads(raw)
                except json.JSONDecodeError:
                    time.sleep(self.poll_interval_sec)
                    continue
                finally:
                    try:
                        res_file.unlink(missing_ok=True)
                    except OSError:
                        pass

                if not result.get("ok", False):
                    raise BridgeExecutionError(
                        str(result.get("error") or "Unknown REAPER bridge error")
                    )
                return dict(result.get("data") or {})
            time.sleep(self.poll_interval_sec)

        raise BridgeTimeoutError(f"Timed out waiting for REAPER response to {verb} (seq={seq})")


# ---------------------------------------------------------------------------
# Deterministic Mock Bridge (for WFDJ_STUB=1 & offline CI / golden --mock-bridge)
# ---------------------------------------------------------------------------

TEMPLATE_DEFINITIONS: dict[str, dict[str, Any]] = {
    "BassHouse_126.rpp": {
        "bpm": 126.0,
        "lane": "L1",
        "extra_bass_tracks": [],
        "snare_sidechain": False,
        "sidechain_release_ms": 90.0,
        "sidechain_gr_db": 4.5,
    },
    "Dubstep_140.rpp": {
        "bpm": 140.0,
        "lane": "L2",
        "extra_bass_tracks": ["Mid_Bass_2", "Mid_Bass_3"],
        "snare_sidechain": True,
        "sidechain_release_ms": 65.0,
        "sidechain_gr_db": 10.0,
    },
    "TechHouse_126.rpp": {
        "bpm": 126.0,
        "lane": "L4",
        "extra_bass_tracks": [],
        "snare_sidechain": False,
        "sidechain_release_ms": 90.0,
        "sidechain_gr_db": 4.5,
    },
    "OpenFormat_Mashup.rpp": {
        "bpm": 126.0,
        "lane": "other",
        "extra_bass_tracks": [],
        "snare_sidechain": False,
        "sidechain_release_ms": 90.0,
        "sidechain_gr_db": 4.5,
    },
}


def _default_tracks_for_template(template_name: str) -> list[dict[str, Any]]:
    meta = TEMPLATE_DEFINITIONS.get(template_name, TEMPLATE_DEFINITIONS["BassHouse_126.rpp"])
    bass_children = [
        {
            "name": "Sub_Bass",
            "bus": "BASS_BUS",
            "volume_db": -6.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": [],
            "fx": [
                {"name": "Surge XT", "bypass": False, "preset": "Init Sine Sub", "params": {}},
                {
                    "name": "ReaEQ",
                    "bypass": False,
                    "preset": "LPF_120Hz",
                    "params": {"lpf_hz": 120.0, "lpf_enabled": True},
                },
            ],
        },
        {
            "name": "Mid_Bass",
            "bus": "BASS_BUS",
            "volume_db": -8.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": [],
            "fx": [
                {"name": "Surge XT", "bypass": False, "preset": "Bass House Wobble", "params": {}},
                {
                    "name": "ReaEQ",
                    "bypass": False,
                    "preset": "HPF_120Hz",
                    "params": {"hpf_hz": 120.0, "hpf_slope_db": 24, "hpf_enabled": True},
                },
                {"name": "LSP Multiband Compressor", "bypass": False, "preset": "OTT", "params": {}},
                {"name": "Airwindows Clipper", "bypass": False, "preset": "SoftClip", "params": {}},
            ],
        },
    ]
    for extra_name in meta["extra_bass_tracks"]:
        bass_children.append(
            {
                "name": extra_name,
                "bus": "BASS_BUS",
                "volume_db": -9.0,
                "pan": 0.0,
                "muted": False,
                "solo": False,
                "frozen": False,
                "sends": [],
                "fx": [
                    {"name": "Vital", "bypass": False, "preset": "Riddim Growl", "params": {}},
                    {
                        "name": "ReaEQ",
                        "bypass": False,
                        "preset": "HPF_120Hz",
                        "params": {"hpf_hz": 120.0, "hpf_slope_db": 24, "hpf_enabled": True},
                    },
                    {
                        "name": "LSP Multiband Compressor",
                        "bypass": False,
                        "preset": "OTT",
                        "params": {},
                    },
                    {
                        "name": "Airwindows Clipper",
                        "bypass": False,
                        "preset": "SoftClip",
                        "params": {},
                    },
                ],
            }
        )

    kick_sends = [
        {"target": "BASS_BUS", "dst_channels": "3/4", "level_db": 0.0},
        {"target": "SYNTH_INST_BUS", "dst_channels": "3/4", "level_db": 0.0},
    ]
    snare_sends = (
        [
            {"target": "BASS_BUS", "dst_channels": "3/4", "level_db": 0.0},
            {"target": "SYNTH_INST_BUS", "dst_channels": "3/4", "level_db": 0.0},
        ]
        if meta["snare_sidechain"]
        else []
    )

    return [
        {
            "name": "DRUMS_BUS",
            "is_bus": True,
            "volume_db": -3.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": [],
            "fx": [{"name": "Airwindows Clipper", "bypass": True, "preset": "Light", "params": {}}],
        },
        {
            "name": "Kick",
            "bus": "DRUMS_BUS",
            "volume_db": -6.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": kick_sends,
            "fx": [],
        },
        {
            "name": "Clap_Snare",
            "bus": "DRUMS_BUS",
            "volume_db": -7.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": snare_sends,
            "fx": [],
        },
        {
            "name": "Hats_Tops",
            "bus": "DRUMS_BUS",
            "volume_db": -10.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": [],
            "fx": [],
        },
        {
            "name": "Fills_Builds",
            "bus": "DRUMS_BUS",
            "volume_db": -9.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": [],
            "fx": [],
        },
        {
            "name": "BASS_BUS",
            "is_bus": True,
            "volume_db": -3.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": [],
            "fx": [
                {
                    "name": "ReaComp",
                    "bypass": False,
                    "preset": "Sidechain_3_4",
                    "params": {
                        "ratio": 4.0,
                        "attack_ms": 2.0,
                        "release_ms": meta["sidechain_release_ms"],
                        "detector": "aux_3_4",
                    },
                }
            ],
        },
        *bass_children,
        {
            "name": "SYNTH_INST_BUS",
            "is_bus": True,
            "volume_db": -4.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": [],
            "fx": [
                {
                    "name": "ReaComp",
                    "bypass": False,
                    "preset": "Sidechain_3_4",
                    "params": {"ratio": 3.0, "attack_ms": 2.0, "release_ms": 90.0, "detector": "aux_3_4"},
                },
                {
                    "name": "JS: WFDJ_Transition_Washout",
                    "bypass": False,
                    "preset": "Default",
                    "params": {"amount": 0.0},
                },
            ],
        },
        {
            "name": "Chords_Pad",
            "bus": "SYNTH_INST_BUS",
            "volume_db": -9.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": [],
            "fx": [{"name": "Surge XT", "bypass": False, "preset": "Warm Pad", "params": {}}],
        },
        {
            "name": "Lead_Hook",
            "bus": "SYNTH_INST_BUS",
            "volume_db": -6.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": [],
            "fx": [{"name": "Surge XT", "bypass": False, "preset": "Lead Saw", "params": {}}],
        },
        {
            "name": "Acoustic_SFZ",
            "bus": "SYNTH_INST_BUS",
            "volume_db": -9.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": [],
            "fx": [{"name": "sfizz", "bypass": False, "preset": "Default", "params": {}}],
        },
        {
            "name": "VOX_BUS",
            "is_bus": True,
            "volume_db": -3.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": [],
            "fx": [],
        },
        {
            "name": "Lead_Vocal_Stem",
            "bus": "VOX_BUS",
            "volume_db": -6.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": [{"target": "Short_Vocal_Plate", "dst_channels": "1/2", "level_db": -14.0}],
            "fx": [
                {
                    "name": "ReaEQ",
                    "bypass": False,
                    "preset": "HPF_100Hz",
                    "params": {"hpf_hz": 100.0, "hpf_slope_db": 24, "hpf_enabled": True},
                },
                {
                    "name": "ReaComp",
                    "bypass": False,
                    "preset": "Vocal_3_1",
                    "params": {"ratio": 3.0, "attack_ms": 5.0, "release_ms": 60.0},
                },
            ],
        },
        {
            "name": "Vocal_Chop_Owned",
            "bus": "VOX_BUS",
            "volume_db": -8.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": [],
            "fx": [],
        },
        {
            "name": "BORROWED_BUS",
            "is_bus": True,
            "volume_db": -4.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": [],
            "fx": [],
        },
        {
            "name": "Borrowed_Full",
            "bus": "BORROWED_BUS",
            "volume_db": -6.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": [],
            "fx": [
                {
                    "name": "ReaEQ",
                    "bypass": False,
                    "preset": "HPF_150Hz_24dB",
                    "params": {"hpf_hz": 150.0, "hpf_slope_db": 24, "hpf_enabled": True},
                }
            ],
        },
        {
            "name": "FX_TRANSITION_BUS",
            "is_bus": True,
            "volume_db": -6.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": [],
            "fx": [],
        },
        {
            "name": "Riser_Sweep",
            "bus": "FX_TRANSITION_BUS",
            "volume_db": -8.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": [],
            "fx": [],
        },
        {
            "name": "Impact_Downlifter",
            "bus": "FX_TRANSITION_BUS",
            "volume_db": -6.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": [],
            "fx": [],
        },
        {
            "name": "Short_Vocal_Plate",
            "is_send": True,
            "volume_db": -12.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": [],
            "fx": [{"name": "ReaVerbate", "bypass": False, "preset": "Short Plate", "params": {}}],
        },
        {
            "name": "Big_Drop_Throw_Reverb",
            "is_send": True,
            "volume_db": -12.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": [],
            "fx": [{"name": "ReaVerbate", "bypass": False, "preset": "Big Throw", "params": {}}],
        },
        {
            "name": "Quarter_PingPong_Delay",
            "is_send": True,
            "volume_db": -12.0,
            "pan": 0.0,
            "muted": False,
            "solo": False,
            "frozen": False,
            "sends": [],
            "fx": [{"name": "ReaDelay", "bypass": False, "preset": "Quarter PingPong", "params": {}}],
        },
    ]


@dataclass
class MockBridgeBackend:
    """In-memory deterministic REAPER simulator for offline CI & GP1-GP6 verification."""

    bridge_dir: Path | None = None
    reaper_version: str = "7.22/linux64-mock"
    heartbeat_age_override_sec: float | None = None
    alive: bool = True
    state: dict[str, Any] = field(default_factory=dict)
    undo_stack: list[dict[str, Any]] = field(default_factory=list)
    redo_stack: list[dict[str, Any]] = field(default_factory=list)
    saved_snapshot: dict[str, Any] | None = None
    renders_written: dict[str, dict[str, Any]] = field(default_factory=dict)
    _next_item_id: int = 1

    def __post_init__(self) -> None:
        if not self.state:
            self._load_template("BassHouse_126.rpp")

    def _load_template(self, template_name: str) -> None:
        if not template_name.endswith(".rpp"):
            template_name = f"{template_name}.rpp"
        meta = TEMPLATE_DEFINITIONS.get(template_name)
        if meta is None:
            raise BridgeExecutionError(f"Unknown template: {template_name}")
        tracks = _default_tracks_for_template(template_name)
        self.state = {
            "template": template_name,
            "project_path": f"/workspace/studio/projects/{template_name}",
            "bpm": meta["bpm"],
            "camelot": "8A",
            "key": "Am",
            "scale": "natural_minor",
            "render_tailflag": 0,
            "template_track_count": len(tracks),
            "tracks": tracks,
            "master_fx": [
                {"name": "JS: WFDJ_Mono_Sub", "bypass": False, "params": {"crossover_hz": 120.0}},
                {"name": "ReaEQ", "bypass": False, "params": {"hpf_hz": 20.0}},
                {"name": "ReaComp", "bypass": False, "params": {"ratio": 1.5}},
            ],
            "items": [],
            "envelopes": [],
            "checkpoints": [],
        }
        self.saved_snapshot = copy.deepcopy(self.state)

    def read_heartbeat(self) -> dict[str, Any]:
        if self.bridge_dir is not None and (self.bridge_dir / "heartbeat").exists():
            return FileIPCBridge(self.bridge_dir).read_heartbeat()
        if not self.alive:
            raise BridgeDownError("Mock REAPER bridge is down")
        age = self.heartbeat_age_override_sec if self.heartbeat_age_override_sec is not None else 0.2
        if age > 10.0:
            raise BridgeDownError(f"REAPER heartbeat stale ({age:.2f}s > 10.0s)")
        return {
            "epoch_ms": int((time.time() - age) * 1000),
            "reaper_version": self.reaper_version,
            "project_path": self.state.get("project_path", ""),
            "undo_depth": len(self.undo_stack),
            "age_sec": round(age, 3),
        }

    def kill(self) -> None:
        self.alive = False
        self.heartbeat_age_override_sec = 15.0

    def restart(self) -> None:
        self.alive = True
        self.heartbeat_age_override_sec = 0.1
        if self.saved_snapshot is not None:
            self.state = copy.deepcopy(self.saved_snapshot)

    def _find_track(self, name: str) -> dict[str, Any]:
        for t in self.state["tracks"]:
            if t["name"] == name:
                return t
        raise BridgeExecutionError(f"Track not found: {name}")

    def _push_undo(self) -> None:
        self.undo_stack.append(copy.deepcopy(self.state))
        self.redo_stack.clear()

    def dispatch(
        self,
        verb: str,
        args: dict[str, Any],
        *,
        undo_block: str | None = None,
        timeout_sec: float | None = None,
    ) -> dict[str, Any]:
        del timeout_sec
        if verb not in VERB_TO_TOOL:
            raise ValueError(f"Verb not allowed: {verb}")
        if verb == "session.heartbeat":
            return self.read_heartbeat()
        self.read_heartbeat()

        mutating = verb not in {
            "project.status",
            "project.describe",
            "track.list",
            "track.describe",
            "item.list",
            "fx.list",
            "fx.params",
            "meter.measure",
            "session.undo",
            "session.redo",
            "session.heartbeat",
            "session.checkpoint",
        }
        if mutating and undo_block:
            self._push_undo()

        if verb == "project.status":
            return {
                "ready": True,
                "template": self.state["template"],
                "project_path": self.state["project_path"],
                "bpm": self.state["bpm"],
                "camelot": self.state["camelot"],
                "scale": self.state["scale"],
                "track_count": len(self.state["tracks"]),
                "item_count": len(self.state["items"]),
                "render_tailflag": self.state["render_tailflag"],
                "undo_depth": len(self.undo_stack),
            }
        if verb == "project.describe":
            return copy.deepcopy(self.state)
        if verb == "project.open":
            tpl = str(args.get("template") or "BassHouse_126.rpp")
            self._load_template(tpl)
            return {"template": self.state["template"], "bpm": self.state["bpm"]}
        if verb == "project.save":
            self.saved_snapshot = copy.deepcopy(self.state)
            return {"saved": True, "project_path": self.state["project_path"]}
        if verb == "project.set-tempo":
            bpm = float(args["bpm"])
            self.state["bpm"] = bpm
            return {"bpm": bpm}
        if verb == "project.set-key":
            if "camelot" in args:
                self.state["camelot"] = str(args["camelot"])
            if "key" in args:
                self.state["key"] = str(args["key"])
            if "scale" in args:
                self.state["scale"] = str(args["scale"])
            return {
                "camelot": self.state["camelot"],
                "key": self.state["key"],
                "scale": self.state["scale"],
            }
        if verb == "project.clear":
            self.state["items"] = []
            self.state["envelopes"] = []
            return {"cleared": True}
        if verb == "project.revert":
            if self.saved_snapshot is not None:
                self.state = copy.deepcopy(self.saved_snapshot)
            return {"reverted": True}
        if verb == "track.list":
            return {
                "tracks": [
                    {
                        "name": t["name"],
                        "bus": t.get("bus"),
                        "is_bus": bool(t.get("is_bus")),
                        "volume_db": t["volume_db"],
                        "pan": t["pan"],
                        "muted": t["muted"],
                        "solo": t["solo"],
                    }
                    for t in self.state["tracks"]
                ]
            }
        if verb == "track.describe":
            t = self._find_track(str(args["track"]))
            items = [i for i in self.state["items"] if i["track"] == t["name"]]
            return {"track": copy.deepcopy(t), "items": copy.deepcopy(items)}
        if verb == "track.rename":
            t = self._find_track(str(args["track"]))
            t["name"] = str(args["new_name"])
            return {"name": t["name"]}
        if verb == "track.set-volume":
            t = self._find_track(str(args["track"]))
            t["volume_db"] = float(args["volume_db"])
            return {"track": t["name"], "volume_db": t["volume_db"]}
        if verb == "track.set-pan":
            t = self._find_track(str(args["track"]))
            t["pan"] = float(args["pan"])
            return {"track": t["name"], "pan": t["pan"]}
        if verb == "track.mute":
            t = self._find_track(str(args["track"]))
            t["muted"] = bool(args.get("muted", True))
            return {"track": t["name"], "muted": t["muted"]}
        if verb == "track.solo":
            t = self._find_track(str(args["track"]))
            t["solo"] = bool(args.get("solo", True))
            return {"track": t["name"], "solo": t["solo"]}
        if verb == "track.set-send":
            t = self._find_track(str(args["track"]))
            target = str(args["target"])
            level_db = float(args.get("level_db", -12.0))
            dst_ch = str(args.get("dst_channels", "1/2"))
            for s in t["sends"]:
                if s["target"] == target:
                    s["level_db"] = level_db
                    s["dst_channels"] = dst_ch
                    return {"track": t["name"], "send": s}
            send = {"target": target, "dst_channels": dst_ch, "level_db": level_db}
            t["sends"].append(send)
            return {"track": t["name"], "send": send}
        if verb == "track.create":
            name = str(args["name"])
            new_track = {
                "name": name,
                "bus": args.get("bus"),
                "volume_db": float(args.get("volume_db", -6.0)),
                "pan": 0.0,
                "muted": False,
                "solo": False,
                "frozen": False,
                "sends": [],
                "fx": [],
            }
            self.state["tracks"].append(new_track)
            return {"created": name, "track_count": len(self.state["tracks"])}
        if verb == "track.delete":
            name = str(args["track"])
            self._find_track(name)
            self.state["tracks"] = [t for t in self.state["tracks"] if t["name"] != name]
            self.state["items"] = [i for i in self.state["items"] if i["track"] != name]
            return {"deleted": name}
        if verb == "track.freeze":
            t = self._find_track(str(args["track"]))
            t["frozen"] = True
            return {"track": t["name"], "frozen": True}
        if verb == "item.list":
            track_filter = args.get("track")
            items = self.state["items"]
            if track_filter:
                items = [i for i in items if i["track"] == track_filter]
            return {"items": copy.deepcopy(items)}
        if verb == "item.place":
            track_name = str(args["track"])
            self._find_track(track_name)
            item_id = f"item_{self._next_item_id}"
            self._next_item_id += 1
            item = {
                "item_id": item_id,
                "kind": "audio",
                "track": track_name,
                "asset_id": args.get("asset_id"),
                "asset_role": args.get("asset_role"),
                "asset_kind": args.get("asset_kind"),
                "commercial_track": args.get("commercial_track", "commercial_clear"),
                "resolved_path": args.get("resolved_path"),
                "bar_start": float(args.get("bar", 1)),
                "bars": float(args.get("bars", 4)),
                "stretch_to_bpm": bool(args.get("stretch_to_bpm", False)),
                "pitch_st": int(args.get("pitch", 0)),
                "gain_db": 0.0,
                "reversed": False,
                "muted": False,
                "fade_in_ms": 3.0,
                "fade_out_ms": 5.0,
                "bpm": args.get("asset_bpm"),
                "camelot": args.get("asset_camelot"),
            }
            self.state["items"].append(item)
            return copy.deepcopy(item)
        if verb in {"item.move", "item.trim", "item.split", "item.fade", "item.set-gain", "item.reverse", "item.duplicate", "item.loop", "item.bounce", "item.mute", "item.delete"}:
            return self._handle_item_mutation(verb, args)
        if verb == "item.delete_all":
            track_name = args.get("track")
            if track_name:
                self.state["items"] = [i for i in self.state["items"] if i["track"] != track_name]
            else:
                self.state["items"] = []
            return {"deleted_all": True, "track": track_name}
        if verb == "midi.write":
            track_name = str(args["track"])
            self._find_track(track_name)
            bar_start = float(args.get("bar", 1))
            notes = list(args.get("notes", []))
            max_bar = bar_start
            for n in notes:
                n_bar = float(n.get("bar", 1)) + (float(n.get("beat", 1.0)) - 1.0 + float(n.get("len_beats", 1.0))) / 4.0
                if bar_start - 1.0 + n_bar > max_bar:
                    max_bar = bar_start - 1.0 + n_bar
            item_id = f"midi_{self._next_item_id}"
            self._next_item_id += 1
            item = {
                "item_id": item_id,
                "kind": "midi",
                "track": track_name,
                "bar_start": bar_start,
                "bars": max(1.0, round(max_bar - bar_start, 3)),
                "notes": notes,
                "muted": False,
            }
            self.state["items"].append(item)
            return {"item_id": item_id, "track": track_name, "note_count": len(notes)}
        if verb == "midi.clear":
            track_name = str(args["track"])
            self._find_track(track_name)
            self.state["items"] = [
                i for i in self.state["items"] if not (i["track"] == track_name and i["kind"] == "midi")
            ]
            return {"cleared": True, "track": track_name}
        if verb == "fx.list":
            t = self._find_track(str(args["track"]))
            return {"track": t["name"], "fx": copy.deepcopy(t["fx"])}
        if verb == "fx.params":
            t = self._find_track(str(args["track"]))
            fx_name = str(args["fx"])
            for fx in t["fx"]:
                if fx["name"] == fx_name:
                    return {"track": t["name"], "fx": fx_name, "params": copy.deepcopy(fx["params"])}
            raise BridgeExecutionError(f"FX not found on {t['name']}: {fx_name}")
        if verb == "fx.set-param":
            t = self._find_track(str(args["track"]))
            fx_name = str(args["fx"])
            param = str(args["param"])
            val = args["value"]
            for fx in t["fx"]:
                if fx["name"] == fx_name:
                    fx["params"][param] = val
                    return {"track": t["name"], "fx": fx_name, "param": param, "value": val}
            raise BridgeExecutionError(f"FX not found on {t['name']}: {fx_name}")
        if verb == "fx.bypass":
            t = self._find_track(str(args["track"]))
            fx_name = str(args["fx"])
            bypass = bool(args.get("bypass", True))
            for fx in t["fx"]:
                if fx["name"] == fx_name:
                    fx["bypass"] = bypass
                    return {"track": t["name"], "fx": fx_name, "bypass": bypass}
            raise BridgeExecutionError(f"FX not found on {t['name']}: {fx_name}")
        if verb == "fx.load-preset":
            t = self._find_track(str(args["track"]))
            plugin = str(args["plugin"])
            preset = str(args["preset"])
            for fx in t["fx"]:
                if fx["name"] == plugin:
                    fx["preset"] = preset
                    return {"track": t["name"], "plugin": plugin, "preset": preset, "loaded": True}
            t["fx"].append({"name": plugin, "bypass": False, "preset": preset, "params": {}})
            return {"track": t["name"], "plugin": plugin, "preset": preset, "loaded": True}
        if verb == "fx.add":
            t = self._find_track(str(args["track"]))
            fx_name = str(args["fx"])
            t["fx"].append({"name": fx_name, "bypass": False, "preset": "Default", "params": {}})
            return {"track": t["name"], "fx": fx_name, "added": True}
        if verb == "env.write":
            t = self._find_track(str(args["track"]))
            env = {
                "track": t["name"],
                "param": str(args["param"]),
                "points": list(args.get("points", [])),
            }
            self.state["envelopes"].append(env)
            return env
        if verb == "meter.measure":
            bars_spec = str(args.get("bars", "1:16"))
            return {
                "bars": bars_spec,
                "peak_dbfs": -6.1,
                "lufs_i": -13.2,
                "sub120_rms_dbfs": -16.4,
                "mono_sub_delta_db": 0.12,
            }
        if verb in {"render.premaster", "render.stems", "render.overwrite"}:
            bars_spec = str(args.get("bars", "1:16"))
            start_b, end_b = (int(x) for x in bars_spec.split(":", 1))
            bars_count = max(1, end_b - start_b + 1)
            bpm = float(self.state["bpm"])
            duration_sec = round(bars_count * 4.0 * 60.0 / bpm, 4)
            self.state["render_tailflag"] = 0
            out_dir = str(args.get("output_dir") or "/workspace/studio/renders/mock")
            out_file = f"{out_dir}/premaster.wav" if verb != "render.stems" else f"{out_dir}/stems.zip"
            record = {
                "output_path": out_file,
                "bars": bars_spec,
                "bar_count": bars_count,
                "bpm": bpm,
                "duration_sec": duration_sec,
                "render_tailflag": 0,
                "qa_stems": [
                    f"{out_dir}/DRUMS_BUS.wav",
                    f"{out_dir}/BASS_BUS.wav",
                    f"{out_dir}/SYNTH_INST_BUS.wav",
                    f"{out_dir}/VOX_BUS.wav",
                    f"{out_dir}/Lead_Vocal_Stem.wav",
                    f"{out_dir}/BORROWED_BUS.wav",
                    f"{out_dir}/FX_TRANSITION_BUS.wav",
                ],
            }
            self.renders_written[out_file] = record
            return record
        if verb == "session.undo":
            if not self.undo_stack:
                return {"undone": False, "undo_depth": 0}
            self.redo_stack.append(copy.deepcopy(self.state))
            self.state = self.undo_stack.pop()
            return {"undone": True, "undo_depth": len(self.undo_stack)}
        if verb == "session.redo":
            if not self.redo_stack:
                return {"redone": False, "undo_depth": len(self.undo_stack)}
            self.undo_stack.append(copy.deepcopy(self.state))
            self.state = self.redo_stack.pop()
            return {"redone": True, "undo_depth": len(self.undo_stack)}
        if verb == "session.checkpoint":
            cp = {
                "at_epoch_ms": int(time.time() * 1000),
                "label": str(args.get("label", "checkpoint")),
                "item_count": len(self.state["items"]),
            }
            self.state["checkpoints"].append(cp)
            self.saved_snapshot = copy.deepcopy(self.state)
            return cp

        raise BridgeExecutionError(f"Unhandled verb in mock bridge: {verb}")

    def _handle_item_mutation(self, verb: str, args: dict[str, Any]) -> dict[str, Any]:
        item_id = str(args.get("item_id", ""))
        item = next((i for i in self.state["items"] if i["item_id"] == item_id), None)
        if item is None:
            raise BridgeExecutionError(f"Item not found: {item_id}")

        if verb == "item.move":
            item["bar_start"] = float(args["bar"])
            if "track" in args:
                self._find_track(str(args["track"]))
                item["track"] = str(args["track"])
            return copy.deepcopy(item)
        if verb == "item.trim":
            if "bars" in args:
                item["bars"] = float(args["bars"])
            if "bar_start" in args:
                item["bar_start"] = float(args["bar_start"])
            return copy.deepcopy(item)
        if verb == "item.split":
            split_bar = float(args["bar"])
            orig_end = float(item["bar_start"]) + float(item["bars"])
            if not (float(item["bar_start"]) < split_bar < orig_end):
                raise BridgeExecutionError("Split bar must lie strictly inside item bounds")
            right = copy.deepcopy(item)
            right["item_id"] = f"item_{self._next_item_id}"
            self._next_item_id += 1
            right["bar_start"] = split_bar
            right["bars"] = round(orig_end - split_bar, 4)
            item["bars"] = round(split_bar - float(item["bar_start"]), 4)
            self.state["items"].append(right)
            return {"left": copy.deepcopy(item), "right": right}
        if verb == "item.fade":
            if "fade_in_ms" in args:
                item["fade_in_ms"] = float(args["fade_in_ms"])
            if "fade_out_ms" in args:
                item["fade_out_ms"] = float(args["fade_out_ms"])
            return copy.deepcopy(item)
        if verb == "item.set-gain":
            item["gain_db"] = float(args["gain_db"])
            return copy.deepcopy(item)
        if verb == "item.reverse":
            item["reversed"] = not bool(item.get("reversed", False))
            return copy.deepcopy(item)
        if verb == "item.duplicate":
            count = int(args.get("count", 1))
            created = []
            cursor = float(item["bar_start"]) + float(item["bars"])
            for _ in range(max(1, count)):
                dup = copy.deepcopy(item)
                dup["item_id"] = f"item_{self._next_item_id}"
                self._next_item_id += 1
                dup["bar_start"] = cursor
                cursor += float(dup["bars"])
                self.state["items"].append(dup)
                created.append(dup)
            return {"duplicated": len(created), "items": created}
        if verb == "item.loop":
            item["bars"] = float(args["bars"])
            item["looped"] = True
            return copy.deepcopy(item)
        if verb == "item.bounce":
            item["bounced"] = True
            item["kind"] = "audio"
            return copy.deepcopy(item)
        if verb == "item.mute":
            item["muted"] = bool(args.get("muted", True))
            return copy.deepcopy(item)
        if verb == "item.delete":
            self.state["items"] = [i for i in self.state["items"] if i["item_id"] != item_id]
            return {"deleted": item_id}
        raise BridgeExecutionError(f"Unsupported item verb: {verb}")


class ReaperMCPAdapter:
    """Stripped MCP server facade wrapping ``FileIPCBridge`` or ``MockBridgeBackend``."""

    def __init__(self, backend: FileIPCBridge | MockBridgeBackend | None = None) -> None:
        if backend is not None:
            self.backend = backend
        elif os.environ.get("WFDJ_STUB") == "1":
            self.backend = MockBridgeBackend()
        else:
            self.backend = FileIPCBridge(
                bridge_dir=os.environ.get("WFDJ_BRIDGE_DIR", "/studio/scratch/bridge")
            )

    @staticmethod
    def list_exposed_tools() -> list[dict[str, Any]]:
        return list_exposed_tools()

    def call_verb(
        self,
        verb: str,
        args: dict[str, Any],
        *,
        undo_block: str | None = None,
    ) -> dict[str, Any]:
        return self.backend.dispatch(verb, args, undo_block=undo_block)

    def serve_stdio(self) -> None:
        """Minimal JSON-RPC 2.0 MCP stdio loop for internal proxy subprocess mode."""
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            req = json.loads(line)
            req_id = req.get("id")
            method = req.get("method")
            params = req.get("params") or {}
            try:
                if method == "tools/list":
                    resp = {"jsonrpc": "2.0", "id": req_id, "result": {"tools": list_exposed_tools()}}
                elif method == "tools/call":
                    tool_name = params.get("name", "")
                    verb = next((v for v, t in VERB_TO_TOOL.items() if t == tool_name), None)
                    if verb is None:
                        raise ValueError(f"Unknown or stripped tool: {tool_name}")
                    data = self.call_verb(
                        verb,
                        dict(params.get("arguments") or {}),
                        undo_block=params.get("undo_block"),
                    )
                    resp = {"jsonrpc": "2.0", "id": req_id, "result": data}
                else:
                    resp = {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "error": {"code": -32601, "message": f"Method not found: {method}"},
                    }
            except Exception as exc:
                resp = {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32000, "message": str(exc)},
                }
            sys.stdout.write(json.dumps(resp) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    ReaperMCPAdapter().serve_stdio()
