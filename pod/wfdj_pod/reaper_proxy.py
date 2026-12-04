"""WFDJ REAPER Proxy (`wfdj-reaper-proxy`).

Serves the 52-verb WR1-WR3 contract (`contracts/reaper-cli.schema.json`) and
MCP JSON-RPC 2.0 over Unix socket `/run/wfdj-proxy/mcp.sock` (`0660 wfdjsvc:studio`).

Security & safety guarantees (WFDJ-PRD.md v2.1 §4.5, §8.3, §8.4):
- Fixed 52-verb allowlist; unknown verbs (including arbitrary Lua exec) -> exit 2 `unknown_verb`.
- Strict `realpath` + `O_NOFOLLOW` path jail over canonicalized `/workspace/studio` roots.
- `--asset <id>` resolved exclusively from the active job's Make Plan (Gear 2 enforces `commercial_clear`).
- Every mutating verb wrapped in `Undo_BeginBlock` / `Undo_EndBlock`.
- Per-job budgets: 150 turns, 120 tool calls, 3 renders, 40 min wall clock, 5 theory violations.
- Gated verbs (`project.clear`, `project.revert`, `track.delete`, `item.delete_all`,
  `render.overwrite`, `record.start`) fail-closed (`gate_denied`) on outage/timeout;
  `record.start` is always denied in MVP.
- Heartbeat > 10 s stale -> exit 3 `bridge_down`.
- `render.premaster` forces `RENDER_TAILFLAG=0` and derives `clip_elements` atomically from final state.
"""

from __future__ import annotations

import argparse
import errno

try:
    import grp
except ImportError:  # Windows
    grp = None  # type: ignore[assignment]
import importlib.util
import json
import os
import re
import socket
import socketserver
import struct
import sys
import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

# ---------------------------------------------------------------------------
# Load vendored stripped REAPER MCP adapter (F-016)
# ---------------------------------------------------------------------------
_VENDOR_ADAPTER_CANDIDATES = (
    Path(__file__).resolve().parent.parent / "vendor" / "reaper-mcp" / "adapter.py",
    Path("/opt/studio/vendor/reaper-mcp/adapter.py"),
)
_VENDOR_ADAPTER_PATH = next(
    (p for p in _VENDOR_ADAPTER_CANDIDATES if p.is_file()),
    _VENDOR_ADAPTER_CANDIDATES[0],
)


def _load_vendor_adapter_module() -> Any:
    spec = importlib.util.spec_from_file_location("wfdj_vendor_reaper_mcp_adapter", _VENDOR_ADAPTER_PATH)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Unable to load vendored REAPER MCP adapter at {_VENDOR_ADAPTER_PATH}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


_vendor_mod = _load_vendor_adapter_module()
BridgeDownError = _vendor_mod.BridgeDownError
BridgeExecutionError = _vendor_mod.BridgeExecutionError
BridgeTimeoutError = _vendor_mod.BridgeTimeoutError
FileIPCBridge = _vendor_mod.FileIPCBridge
MockBridgeBackend = _vendor_mod.MockBridgeBackend
ReaperMCPAdapter = _vendor_mod.ReaperMCPAdapter

# ---------------------------------------------------------------------------
# Exact 52-verb allowlist & FX allowlist (contracts/reaper-cli.schema.json)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class VerbSpec:
    verb: str
    group: str
    action: str
    mutating: bool
    gated: bool
    summary: str
    flags: tuple[str, ...] = ()


VERB_SPECS: dict[str, VerbSpec] = {
    spec.verb: spec
    for spec in (
        # project (8)
        VerbSpec("project.status", "project", "status", False, False, "Inspect project readiness, BPM, track/item counts, and RENDER_TAILFLAG."),
        VerbSpec("project.describe", "project", "describe", False, False, "Return full project state (tracks, buses, FX, items, tempo, key)."),
        VerbSpec("project.open", "project", "open", True, False, "Open one of the 4 allowlisted REAPER templates.", ("--template <name>",)),
        VerbSpec("project.save", "project", "save", True, False, "Save the current REAPER project for crash recovery."),
        VerbSpec("project.set-tempo", "project", "set-tempo", True, False, "Set project tempo (60-200 BPM).", ("--bpm <number>",)),
        VerbSpec("project.set-key", "project", "set-key", True, False, "Set project Camelot key and genre-configured scale.", ("--camelot <code>", "--scale <name>")),
        VerbSpec("project.clear", "project", "clear", True, True, "Clear all items/envelopes (GATED)."),
        VerbSpec("project.revert", "project", "revert", True, True, "Revert project to last save (GATED)."),
        # track (11)
        VerbSpec("track.list", "track", "list", False, False, "List all tracks and buses with levels, pan, mute, solo."),
        VerbSpec("track.describe", "track", "describe", False, False, "Inspect one track's FX, sends, and items.", ("--track <name>",)),
        VerbSpec("track.rename", "track", "rename", True, False, "Rename a track.", ("--track <name>", "--new-name <name>")),
        VerbSpec("track.set-volume", "track", "set-volume", True, False, "Set track fader volume in dB.", ("--track <name>", "--volume-db <db>")),
        VerbSpec("track.set-pan", "track", "set-pan", True, False, "Set track pan (-1.0 to 1.0).", ("--track <name>", "--pan <val>")),
        VerbSpec("track.mute", "track", "mute", True, False, "Mute or unmute a track.", ("--track <name>", "--muted <bool>")),
        VerbSpec("track.solo", "track", "solo", True, False, "Solo or unsolo a track.", ("--track <name>", "--solo <bool>")),
        VerbSpec("track.set-send", "track", "set-send", True, False, "Configure send level/channels from one track to another.", ("--track <name>", "--target <name>", "--level-db <db>")),
        VerbSpec("track.create", "track", "create", True, False, "Create a new track (max 8 beyond template).", ("--name <name>", "--bus <bus_name>")),
        VerbSpec("track.delete", "track", "delete", True, True, "Delete a track (GATED).", ("--track <name>",)),
        VerbSpec("track.freeze", "track", "freeze", True, False, "Freeze a heavy synth/FX track to stereo audio.", ("--track <name>",)),
        # item (14)
        VerbSpec("item.list", "item", "list", False, False, "List media and MIDI items on all tracks or one track.", ("--track <name>",)),
        VerbSpec("item.place", "item", "place", True, False, "Place a Make-Plan asset by asset ID (raw paths forbidden).", ("--asset <id>", "--track <name>", "--bar <n>", "--stretch-to-bpm", "--pitch <st>")),
        VerbSpec("item.move", "item", "move", True, False, "Move an item to a new bar or track.", ("--item-id <id>", "--bar <n>", "--track <name>")),
        VerbSpec("item.trim", "item", "trim", True, False, "Trim an item's start or bar length.", ("--item-id <id>", "--bars <n>")),
        VerbSpec("item.split", "item", "split", True, False, "Split an item at a bar boundary.", ("--item-id <id>", "--bar <n>")),
        VerbSpec("item.fade", "item", "fade", True, False, "Set item fade-in / fade-out milliseconds.", ("--item-id <id>", "--fade-in-ms <ms>", "--fade-out-ms <ms>")),
        VerbSpec("item.set-gain", "item", "set-gain", True, False, "Set clip gain on an item in dB.", ("--item-id <id>", "--gain-db <db>")),
        VerbSpec("item.reverse", "item", "reverse", True, False, "Toggle audio reverse on an item (risers/impacts/fills).", ("--item-id <id>",)),
        VerbSpec("item.duplicate", "item", "duplicate", True, False, "Duplicate an item N times sequentially.", ("--item-id <id>", "--count <n>")),
        VerbSpec("item.loop", "item", "loop", True, False, "Loop an item across N bars.", ("--item-id <id>", "--bars <n>")),
        VerbSpec("item.bounce", "item", "bounce", True, False, "Bounce/glue an item in place for resampling.", ("--item-id <id>",)),
        VerbSpec("item.mute", "item", "mute", True, False, "Mute or unmute a specific item (e.g. solo window bars 9-10).", ("--item-id <id>", "--muted <bool>")),
        VerbSpec("item.delete", "item", "delete", True, False, "Delete one item by ID.", ("--item-id <id>",)),
        VerbSpec("item.delete_all", "item", "delete_all", True, True, "Delete all items globally or on a track (GATED).", ("--track <name>",)),
        # midi (2)
        VerbSpec("midi.write", "midi", "write", True, False, "Write theory-checked MIDI notes onto a track.", ("--track <name>", "--bar <n>", "--notes <json>")),
        VerbSpec("midi.clear", "midi", "clear", True, False, "Clear MIDI items on a track.", ("--track <name>", "--bars <a:b>")),
        # fx (6)
        VerbSpec("fx.list", "fx", "list", False, False, "List FX chain on a track.", ("--track <name>",)),
        VerbSpec("fx.params", "fx", "params", False, False, "List parameter names and values for one FX.", ("--track <name>", "--fx <name>")),
        VerbSpec("fx.set-param", "fx", "set-param", True, False, "Set one FX parameter.", ("--track <name>", "--fx <name>", "--param <name>", "--value <val>")),
        VerbSpec("fx.bypass", "fx", "bypass", True, False, "Bypass or enable one FX.", ("--track <name>", "--fx <name>", "--bypass <bool>")),
        VerbSpec("fx.load-preset", "fx", "load-preset", True, False, "Load an installed REAPER preset or a compatible .vstpreset for Surge XT, Vital, or sfizz.", ("--track <name>", "--plugin <Surge XT|Vital|sfizz>", "--preset <name_or_jailed_path>")),
        VerbSpec("fx.add", "fx", "add", True, False, "Add an allowlisted FX plugin to a track.", ("--track <name>", "--from-allowlist <name>")),
        # env (1)
        VerbSpec("env.write", "env", "write", True, False, "Write automation envelope points (e.g. WFDJ_Transition_Washout amount).", ("--track <name>", "--param <name>", "--points <json>")),
        # meter (1)
        VerbSpec("meter.measure", "meter", "measure", False, False, "Fast peak/LUFS/sub readout without spending a render attempt.", ("--bars <a:b>",)),
        # render (3)
        VerbSpec("render.premaster", "render", "premaster", True, False, "Render premaster + QA bus stems + solo Lead_Vocal_Stem with RENDER_TAILFLAG=0.", ("--bars <a:b>",)),
        VerbSpec("render.stems", "render", "stems", True, False, "Render bus stems WAVs (Gear 2) with RENDER_TAILFLAG=0.", ("--bars <a:b>",)),
        VerbSpec("render.overwrite", "render", "overwrite", True, True, "Overwrite an existing render output (GATED).", ("--bars <a:b>",)),
        # session (4)
        VerbSpec("session.undo", "session", "undo", True, False, "Undo last REAPER undo block."),
        VerbSpec("session.redo", "session", "redo", True, False, "Redo last undone REAPER block."),
        VerbSpec("session.heartbeat", "session", "heartbeat", False, False, "Read REAPER bridge heartbeat freshness and version."),
        VerbSpec("session.checkpoint", "session", "checkpoint", False, False, "Save a named project checkpoint (e.g. on drain signal).", ("--label <name>",)),
        # theory (1)
        VerbSpec("theory.check", "theory", "check", False, False, "Dry-run §8.3 hard theory rules on the current project state."),
        # record (1)
        VerbSpec("record.start", "record", "start", True, True, "Start recording (ALWAYS DENIED in MVP)."),
    )
}

ALLOWED_VERBS: frozenset[str] = frozenset(VERB_SPECS.keys())
GATED_VERBS: frozenset[str] = frozenset(v for v, s in VERB_SPECS.items() if s.gated)

FX_ALLOWLIST: frozenset[str] = frozenset(
    {
        "ReaEQ",
        "ReaComp",
        "ReaDelay",
        "ReaVerbate",
        "ReaLimit",
        "JS: WFDJ_Transition_Washout",
        "LSP Multiband Compressor",
        "LSP Limiter",
        "Airwindows Clipper",
        "Surge XT",
        "Vital",
        "sfizz",
    }
)

PRESET_PLUGINS: frozenset[str] = frozenset({"Surge XT", "Vital", "sfizz"})
ALLOWED_TEMPLATES: frozenset[str] = frozenset(
    {
        "BassHouse_126.rpp",
        "Dubstep_140.rpp",
        "TechHouse_126.rpp",
        "OpenFormat_Mashup.rpp",
    }
)

MAX_EXTRA_TRACKS = 8
MAX_TOOL_RESULT_CHARS = 8000  # ~2,000 tokens head+tail truncation threshold (§7.4)
MAX_REQUEST_BYTES = 1024 * 1024

# ---------------------------------------------------------------------------
# Strict realpath + O_NOFOLLOW Path Jail (§4.5)
# ---------------------------------------------------------------------------


class PathJailError(PermissionError):
    """Raised when a path escapes the allowlisted studio roots or traverses a symlink."""


class PathJail:
    """Enforces canonical `realpath` + `O_NOFOLLOW` containment inside studio roots.

    Read roots:  `<studio_root>/{templates,samples,references,scratch,manuals}`
    Write roots: `<studio_root>/{projects,renders,scratch}`
    `/tmp`, `/run/wfdj`, `/home/reaperd`, and any escaping symlinks are rejected.
    """

    READ_SUBDIRS: tuple[str, ...] = ("templates", "samples", "references", "scratch", "manuals")
    WRITE_SUBDIRS: tuple[str, ...] = ("projects", "renders", "scratch")
    FORBIDDEN_PREFIXES: tuple[str, ...] = ("/tmp", "/run/wfdj", "/home/reaperd", "/home/wfdjsvc", "/etc")  # noqa: S108

    def __init__(self, studio_root: str | Path = "/workspace/studio") -> None:
        self.studio_root = Path(os.path.realpath(str(studio_root)))
        self.read_roots: tuple[Path, ...] = tuple(
            Path(os.path.realpath(str(self.studio_root / sub))) for sub in self.READ_SUBDIRS
        )
        self.write_roots: tuple[Path, ...] = tuple(
            Path(os.path.realpath(str(self.studio_root / sub))) for sub in self.WRITE_SUBDIRS
        )

    @staticmethod
    def _is_within(candidate: Path, root: Path) -> bool:
        try:
            candidate.relative_to(root)
            return True
        except ValueError:
            return False

    def _reject_symlinks_along_path(self, candidate: Path, allowed_root: Path) -> None:
        """Walk every component inside `allowed_root` and reject any symlink."""
        rel_parts = candidate.relative_to(allowed_root).parts
        cur = allowed_root
        for part in rel_parts:
            cur = cur / part
            if os.path.islink(cur):
                raise PathJailError(f"Symlink component rejected by O_NOFOLLOW jail: {cur}")

    def validate(self, raw_path: str | Path, *, mode: str = "read") -> Path:
        """Validate `raw_path` under read or write roots, rejecting `/tmp` and symlinks."""
        raw_str = str(raw_path).strip()
        if not raw_str or "\x00" in raw_str:
            raise PathJailError("Empty or NUL-containing path rejected")

        norm_slashes = raw_str.replace("\\", "/")
        studio_root_norm = str(self.studio_root).replace("\\", "/")
        under_studio_root = norm_slashes == studio_root_norm or norm_slashes.startswith(studio_root_norm + "/")
        for forbidden in self.FORBIDDEN_PREFIXES:
            if (norm_slashes == forbidden or norm_slashes.startswith(forbidden + "/")) and not under_studio_root:
                raise PathJailError(f"Forbidden root path rejected: {raw_str}")

        # Map /studio/<subpath> alias onto canonical studio_root
        if norm_slashes == "/studio" or norm_slashes.startswith("/studio/"):
            suffix = norm_slashes[len("/studio") :].lstrip("/")
            raw_candidate = self.studio_root / suffix
        else:
            raw_candidate = Path(raw_str)
            if not raw_candidate.is_absolute():
                raw_candidate = self.studio_root / raw_candidate

        roots = self.write_roots if mode == "write" else self.read_roots

        # First check lexical path for symlinks before resolution
        resolved = Path(os.path.realpath(str(raw_candidate)))
        res_posix = resolved.as_posix()
        res_under_studio = res_posix == studio_root_norm or res_posix.startswith(studio_root_norm + "/")
        for forbidden in self.FORBIDDEN_PREFIXES:
            if (res_posix == forbidden or res_posix.startswith(forbidden + "/")) and not res_under_studio:
                raise PathJailError(f"Resolved path escapes into forbidden prefix: {resolved}")

        matching_root = next((r for r in roots if self._is_within(resolved, r)), None)
        if matching_root is None:
            raise PathJailError(
                f"Path '{raw_str}' (resolved '{resolved}') is outside allowlisted {mode} roots"
            )

        # Also check that the un-resolved lexical path (if inside the root) contains NO symlinks
        try:
            lexical = Path(os.path.abspath(str(raw_candidate)))
            if self._is_within(lexical, matching_root):
                self._reject_symlinks_along_path(lexical, matching_root)
            elif os.path.islink(lexical):
                raise PathJailError(f"Symlink rejected by path jail: {lexical}")
        except PathJailError:
            raise
        except OSError as exc:
            raise PathJailError(f"Path inspection failed: {exc}") from exc

        # If the target exists on disk, confirm O_NOFOLLOW open succeeds (POSIX) and is not a symlink
        if os.path.lexists(raw_candidate):
            if os.path.islink(raw_candidate):
                raise PathJailError(f"Symlink target rejected (O_NOFOLLOW): {raw_candidate}")
            if hasattr(os, "O_NOFOLLOW") and os.path.isfile(resolved):
                flags = os.O_RDONLY | os.O_NOFOLLOW
                try:
                    fd = os.open(str(raw_candidate), flags)
                    os.close(fd)
                except OSError as exc:
                    if exc.errno in (errno.ELOOP, errno.EACCES, errno.EPERM):
                        raise PathJailError(f"O_NOFOLLOW rejected path: {raw_candidate}") from exc

        return resolved


# ---------------------------------------------------------------------------
# Per-Job Budgets & Theory Engine (§4.5, §8.3)
# ---------------------------------------------------------------------------


@dataclass
class JobBudgetTracker:
    max_turns: int = 150
    max_tool_calls: int = 120
    max_renders: int = 3
    max_wall_sec: float = 2400.0
    max_theory_violations: int = 5
    turns: int = 0
    tool_calls: int = 0
    renders: int = 0
    theory_violations: int = 0
    started_monotonic: float = field(default_factory=time.monotonic)
    clock_fn: Callable[[], float] = time.monotonic

    def elapsed_sec(self) -> float:
        return max(0.0, self.clock_fn() - self.started_monotonic)

    def check_before_call(self, verb: str) -> tuple[str, str] | None:
        if self.elapsed_sec() > self.max_wall_sec:
            return ("budget_time", f"Exceeded wall-clock budget of {int(self.max_wall_sec)}s")
        if self.turns >= self.max_turns:
            return ("budget_turns", f"Exceeded turn budget of {self.max_turns}")
        if self.tool_calls >= self.max_tool_calls:
            return ("budget_tools", f"Exceeded tool-call budget of {self.max_tool_calls}")
        if verb in {"render.premaster", "render.stems", "render.overwrite"} and self.renders >= self.max_renders:
            return ("budget_renders", f"Exceeded render budget of {self.max_renders}")
        return None

    def record_call(self, verb: str) -> None:
        self.tool_calls += 1
        if verb in {"render.premaster", "render.stems", "render.overwrite"}:
            self.renders += 1

    def record_turn(self) -> tuple[str, str] | None:
        self.turns += 1
        if self.turns > self.max_turns:
            return ("budget_turns", f"Exceeded turn budget of {self.max_turns}")
        return None

    def record_theory_violation(self) -> bool:
        """Increment violation counter; return True if 6th violation triggers `theory_loop`."""
        self.theory_violations += 1
        return self.theory_violations > self.max_theory_violations


# Camelot wheel -> root pitch class (C=0 .. B=11)
_CAMELOT_TO_ROOT_PC: dict[str, int] = {
    "1A": 8, "2A": 3, "3A": 10, "4A": 5, "5A": 0, "6A": 7,
    "7A": 2, "8A": 9, "9A": 4, "10A": 11, "11A": 6, "12A": 1,
    "1B": 11, "2B": 6, "3B": 1, "4B": 8, "5B": 3, "6B": 10,
    "7B": 5, "8B": 0, "9B": 7, "10B": 2, "11B": 9, "12B": 4,
}

_SCALE_INTERVALS: dict[str, frozenset[int]] = {
    "natural_minor": frozenset({0, 2, 3, 5, 7, 8, 10}),
    "phrygian": frozenset({0, 1, 3, 5, 7, 8, 10}),
    "harmonic_minor": frozenset({0, 2, 3, 5, 7, 8, 11}),
    "dorian": frozenset({0, 2, 3, 5, 7, 9, 10}),
    "minor_pentatonic": frozenset({0, 3, 5, 7, 10}),
    "major": frozenset({0, 2, 4, 5, 7, 9, 11}),
}

_VALID_TEMPO_RATIOS: tuple[float, ...] = (1.0, 2.0, 0.5, 1.5, 2.0 / 3.0, 4.0 / 3.0, 0.75)
_BASS_BUS_TRACKS: frozenset[str] = frozenset({"Sub_Bass", "Mid_Bass", "Mid_Bass_2", "Mid_Bass_3"})


def _parse_camelot(code: str) -> tuple[int, str] | None:
    m = re.match(r"^(1[0-2]|[1-9])([AB])$", code.strip().upper())
    if not m:
        return None
    return int(m.group(1)), m.group(2)


def _camelot_shift(code: str, semitones: int) -> str | None:
    parsed = _parse_camelot(code)
    if parsed is None:
        return None
    num, letter = parsed
    # Each semitone moves +7 steps on the circle of fifths (mod 12)
    new_num = ((num - 1 + 7 * semitones) % 12) + 1
    return f"{new_num}{letter}"


def _camelot_compatible(code_a: str, code_b: str) -> bool:
    pa, pb = _parse_camelot(code_a), _parse_camelot(code_b)
    if pa is None or pb is None:
        return False
    na, la = pa
    nb, lb = pb
    if la == lb:
        diff = (na - nb) % 12
        return diff in (0, 1, 11)
    return na == nb


def _track_has_150hz_hpf(track: dict[str, Any]) -> bool:
    for fx in track.get("fx", []):
        if fx.get("bypass"):
            continue
        params = fx.get("params") or {}
        hpf_hz = float(params.get("hpf_hz", 0.0) or 0.0)
        slope = float(params.get("hpf_slope_db", 24.0) or 24.0)
        if params.get("hpf_enabled", True) and hpf_hz >= 150.0 and slope >= 24.0:
            return True
    return False


def check_midi_theory(
    track_name: str,
    notes: list[dict[str, Any]],
    camelot: str,
    scale: str,
) -> dict[str, Any] | None:
    """Validate `hard.midi_scale`, Sub_Bass monophony/legato/floor, and low-interval octave rule."""
    root_pc = _CAMELOT_TO_ROOT_PC.get(camelot.upper())
    if root_pc is None:
        return {
            "rule": "hard.midi_scale",
            "detail": {"camelot": camelot},
            "hint": "Set a valid project Camelot key (1A-12B) before writing MIDI.",
        }
    intervals = _SCALE_INTERVALS.get(scale, _SCALE_INTERVALS["natural_minor"])
    allowed_pcs = {(root_pc + iv) % 12 for iv in intervals}

    # Normalize notes to (start_beat, end_beat, pitch, len_beats)
    events: list[tuple[float, float, int, float]] = []
    for n in notes:
        bar = float(n.get("bar", 1))
        beat = float(n.get("beat", 1.0))
        length = float(n.get("len_beats", 0.5))
        pitch = int(n.get("pitch", 60))
        start_b = (bar - 1.0) * 4.0 + (beat - 1.0)
        end_b = start_b + max(0.0, length)
        events.append((start_b, end_b, pitch, length))
    events.sort(key=lambda e: (e[0], e[2]))

    # 1. Scale check (allowing passing tones <= 0.5 beats = 1/8 bar approached & left by step <= 2 st)
    for idx, (s_b, _e_b, pitch, length) in enumerate(events):
        if (pitch % 12) not in allowed_pcs:
            is_passing = False
            if length <= 0.5 and 0 < idx < len(events) - 1:
                prev_p = events[idx - 1][2]
                next_p = events[idx + 1][2]
                if (
                    (prev_p % 12) in allowed_pcs
                    and (next_p % 12) in allowed_pcs
                    and 0 < abs(pitch - prev_p) <= 2
                    and 0 < abs(next_p - pitch) <= 2
                ):
                    is_passing = True
            if not is_passing:
                return {
                    "rule": "hard.midi_scale",
                    "detail": {
                        "track": track_name,
                        "pitch": pitch,
                        "camelot": camelot,
                        "scale": scale,
                        "beat": s_b,
                    },
                    "hint": f"Pitch MIDI {pitch} is outside {camelot} ({scale}); transpose into scale.",
                }

    # 2. Sub_Bass floor (MIDI >= 25, C#1/D1) and monophony (<= 1/16 bar = 0.25 beats legato overlap)
    if track_name == "Sub_Bass":
        for _s_b, _e_b, pitch, _length in events:
            if pitch < 25:
                return {
                    "rule": "hard.midi_scale",
                    "detail": {"track": track_name, "pitch": pitch, "min_midi": 25},
                    "hint": "Sub_Bass notes must be >= MIDI 25 (C#1/D1, 36.7 Hz).",
                }
        for i in range(len(events) - 1):
            _, end_a, pitch_a, _ = events[i]
            start_b, _, pitch_b, _ = events[i + 1]
            overlap = end_a - start_b
            if overlap > 0.25 + 1e-6:  # > 1/16 bar
                return {
                    "rule": "hard.midi_scale",
                    "detail": {
                        "track": track_name,
                        "pitches": [pitch_a, pitch_b],
                        "overlap_beats": round(overlap, 3),
                    },
                    "hint": "Sub_Bass must be monophonic (allow <= 0.25 beat legato glide overlap).",
                }

    # 3. Simultaneous notes below E2 (MIDI 40) must be >= 1 octave (12 st) apart
    for i in range(len(events)):
        s_a, e_a, p_a, _ = events[i]
        if p_a >= 40:
            continue
        for j in range(i + 1, len(events)):
            s_b, _e_b, p_b, _ = events[j]
            if s_b >= e_a - 1e-6:
                break
            if p_b < 40 and 0 < abs(p_b - p_a) < 12:
                return {
                    "rule": "hard.midi_scale",
                    "detail": {"track": track_name, "pitches": [p_a, p_b]},
                    "hint": "Simultaneous notes below E2 (MIDI 40) must be at least an octave apart.",
                }

    return None


def check_project_theory(
    project_state: dict[str, Any],
    *,
    pending_item: dict[str, Any] | None = None,
    max_stretch_pct: float = 12.0,
) -> dict[str, Any] | None:
    """Run deterministic §8.3 hard theory checks over project state (+ optional pending item)."""
    bpm = float(project_state.get("bpm", 126.0))
    proj_camelot = str(project_state.get("camelot", "8A"))
    tracks_by_name = {t["name"]: t for t in project_state.get("tracks", [])}
    items = list(project_state.get("items", []))
    if pending_item is not None:
        items.append(pending_item)

    # Check pending item hard limits: pitch ceiling, tempo ratio/stretch, Camelot, phrase boundary
    if pending_item is not None:
        pitch_st = int(pending_item.get("pitch_st", 0) or 0)
        kind = str(pending_item.get("asset_kind") or "")
        if kind == "drum" and pitch_st != 0:
            return {
                "rule": "hard.pitch_shift_ceiling",
                "detail": {"kind": "drum", "pitch_st": pitch_st},
                "hint": "Drums are never pitch-shifted.",
            }
        if abs(pitch_st) > 3:
            return {
                "rule": "hard.pitch_shift_ceiling",
                "detail": {"pitch_st": pitch_st, "ceiling": 3},
                "hint": "Pitch shift exceeds hard ceiling of +/-3 semitones.",
            }
        src_bpm = pending_item.get("bpm")
        if src_bpm is not None and float(src_bpm) > 0:
            best_err = min(abs(bpm / (r * float(src_bpm)) - 1.0) for r in _VALID_TEMPO_RATIOS)
            limit = min(0.15, max_stretch_pct / 100.0)
            if best_err > limit + 1e-6:
                return {
                    "rule": "hard.tempo_ratio",
                    "detail": {
                        "target_bpm": bpm,
                        "source_bpm": float(src_bpm),
                        "min_stretch_pct": round(best_err * 100.0, 2),
                    },
                    "hint": "Source BPM violates hard.tempo_ratio (exceeds stretch ceiling).",
                }
        src_cam = pending_item.get("camelot")
        if src_cam and kind not in {"drum", "fx"}:
            shifted = _camelot_shift(str(src_cam), pitch_st)
            if shifted and not _camelot_compatible(proj_camelot, shifted):
                return {
                    "rule": "hard.camelot_compat",
                    "detail": {
                        "project_camelot": proj_camelot,
                        "asset_camelot": src_cam,
                        "shifted_camelot": shifted,
                    },
                    "hint": f"Asset key {shifted} is incompatible with project key {proj_camelot}.",
                }
        bar_start = float(pending_item.get("bar_start", 1.0))
        if kind in {"drop", "vocal"} and abs((bar_start - 1.0) % 4.0) > 1e-6:
            return {
                "rule": "hard.phrase_boundary",
                "detail": {"bar": bar_start, "kind": kind},
                "hint": "Section/drop/vocal entries must land on a 4-bar phrase boundary (bars 1, 5, 9, 13...).",
            }

    # Collect active bass sources and lead-vocal sources across bars
    bass_spans: list[tuple[float, float, str]] = []
    vocal_spans: list[tuple[float, float, str]] = []

    for it in items:
        if it.get("muted"):
            continue
        tname = str(it.get("track", ""))
        tr = tracks_by_name.get(tname, {})
        if tr.get("muted"):
            continue
        b_start = float(it.get("bar_start", 1.0))
        b_end = b_start + float(it.get("bars", 1.0))
        kind = str(it.get("asset_kind") or "")

        # Bass source classification (§8.3 hard.single_bass)
        if tname in _BASS_BUS_TRACKS or tr.get("bus") == "BASS_BUS":
            bass_spans.append((b_start, b_end, "BASS_BUS"))
        elif kind in {"bass", "drop"} or tname == "Borrowed_Full" or tr.get("bus") == "BORROWED_BUS":
            if not _track_has_150hz_hpf(tr):
                bass_spans.append((b_start, b_end, tname))

        # Lead vocal classification (§8.3 hard.single_lead_vocal)
        if tname == "Lead_Vocal_Stem":
            vocal_spans.append((b_start, b_end, "Lead_Vocal_Stem"))
        elif kind == "vocal" and tname != "Vocal_Chop_Owned":
            vocal_spans.append((b_start, b_end, tname))

    # Check overlaps > 2 bars between distinct bass sources
    for i in range(len(bass_spans)):
        s1, e1, src1 = bass_spans[i]
        for j in range(i + 1, len(bass_spans)):
            s2, e2, src2 = bass_spans[j]
            if src1 == src2:
                continue
            ov_s, ov_e = max(s1, s2), min(e1, e2)
            if ov_e - ov_s > 2.0 + 1e-6:
                return {
                    "rule": "hard.single_bass",
                    "detail": {"bars": [round(ov_s, 2), round(ov_e, 2)], "sources": [src1, src2]},
                    "hint": f"Mute one bass source or enable HPF >= 150 Hz (24 dB/oct) on {src2}.",
                }

    # Check overlaps > 2 bars between distinct lead vocal sources
    for i in range(len(vocal_spans)):
        s1, e1, src1 = vocal_spans[i]
        for j in range(i + 1, len(vocal_spans)):
            s2, e2, src2 = vocal_spans[j]
            if src1 == src2:
                continue
            ov_s, ov_e = max(s1, s2), min(e1, e2)
            if ov_e - ov_s > 2.0 + 1e-6:
                return {
                    "rule": "hard.single_lead_vocal",
                    "detail": {"bars": [round(ov_s, 2), round(ov_e, 2)], "sources": [src1, src2]},
                    "hint": "Mute one lead vocal source so at most one plays in windows > 2 bars.",
                }

    return None


# ---------------------------------------------------------------------------
# Gated Verbs / Tool-Gate Store (§4.5, §8.4)
# ---------------------------------------------------------------------------


class ToolGateStore:
    """Abstract store for `tool_gate_requests` (in-memory stub or live Postgres)."""

    def create_request(
        self,
        *,
        job_id: str,
        generation_id: str | None,
        verb: str,
        args_summary: dict[str, Any],
        project_diff: dict[str, Any],
    ) -> str:
        raise NotImplementedError

    def poll_status(self, request_id: str) -> dict[str, Any]:
        raise NotImplementedError

    def mark_expired(self, request_id: str) -> None:
        raise NotImplementedError

    def bump_job_progress(self, job_id: str, note: str) -> None:
        del job_id, note


class StubToolGateStore(ToolGateStore):
    """Deterministic stub for offline tests (supports outage/timeout/allowed/asked simulation)."""

    def __init__(self, *, mode: str = "deny", outage: bool = False) -> None:
        self.mode = mode  # "allow" | "deny" | "pending_forever" | "asked_forever" | "asked_then_allow"
        self.outage = outage
        self.requests: dict[str, dict[str, Any]] = {}
        self.progress_bumps: list[tuple[str, str]] = []

    def create_request(
        self,
        *,
        job_id: str,
        generation_id: str | None,
        verb: str,
        args_summary: dict[str, Any],
        project_diff: dict[str, Any],
    ) -> str:
        if self.outage:
            raise ConnectionError("Simulated Neon/Jev gate outage")
        req_id = str(uuid.uuid4())
        initial_status = "pending"
        if self.mode == "allow":
            initial_status = "allowed"
        elif self.mode == "deny":
            initial_status = "denied"
        elif self.mode in {"asked_forever", "asked_then_allow"}:
            initial_status = "asked"
        self.requests[req_id] = {
            "id": req_id,
            "job_id": job_id,
            "generation_id": generation_id,
            "verb": verb,
            "args_summary": args_summary,
            "project_diff": project_diff,
            "status": initial_status,
            "polls": 0,
            "reason": "stub",
        }
        return req_id

    def poll_status(self, request_id: str) -> dict[str, Any]:
        if self.outage:
            raise ConnectionError("Simulated Neon/Jev gate outage")
        rec = self.requests[request_id]
        rec["polls"] += 1
        if self.mode == "asked_then_allow" and rec["polls"] >= 2:
            rec["status"] = "allowed"
            rec["decided_by"] = "U_CURATOR"
        return dict(rec)

    def mark_expired(self, request_id: str) -> None:
        if request_id in self.requests:
            self.requests[request_id]["status"] = "expired"
            self.requests[request_id]["decided_by"] = "timeout"

    def bump_job_progress(self, job_id: str, note: str) -> None:
        self.progress_bumps.append((job_id, note))


class PostgresToolGateStore(ToolGateStore):
    """Live Neon Postgres store using short single-statement transactions (never held across waits)."""

    def __init__(self, database_url: str) -> None:
        self.database_url = database_url

    def _connect(self) -> Any:
        import psycopg

        return psycopg.connect(self.database_url, autocommit=True)

    def create_request(
        self,
        *,
        job_id: str,
        generation_id: str | None,
        verb: str,
        args_summary: dict[str, Any],
        project_diff: dict[str, Any],
    ) -> str:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO tool_gate_requests (job_id, generation_id, verb, args_summary, project_diff, status)
                VALUES (%s, %s, %s, %s::jsonb, %s::jsonb, 'pending')
                RETURNING id::text
                """,
                (job_id, generation_id, verb, json.dumps(args_summary), json.dumps(project_diff)),
            )
            row = cur.fetchone()
            return str(row[0])

    def poll_status(self, request_id: str) -> dict[str, Any]:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                "SELECT status, decided_by, reason FROM tool_gate_requests WHERE id = %s",
                (request_id,),
            )
            row = cur.fetchone()
            if not row:
                return {"status": "denied", "decided_by": "missing", "reason": "Gate row disappeared"}
            return {"status": row[0], "decided_by": row[1], "reason": row[2]}

    def mark_expired(self, request_id: str) -> None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                UPDATE tool_gate_requests
                SET status = 'expired', decided_by = 'timeout', decided_at = now()
                WHERE id = %s AND status IN ('pending', 'asked')
                """,
                (request_id,),
            )

    def bump_job_progress(self, job_id: str, note: str) -> None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                "UPDATE jobs SET progress_at = now(), progress_note = %s WHERE id = %s",
                (note, job_id),
            )


# ---------------------------------------------------------------------------
# Proxy Engine (Core policy enforcement + WR1-WR3 response envelope)
# ---------------------------------------------------------------------------


@dataclass
class ActiveJobContext:
    job_id: str
    generation_id: str
    make_plan: dict[str, Any]
    asset_local_paths: dict[str, str] = field(default_factory=dict)
    budgets: JobBudgetTracker = field(default_factory=JobBudgetTracker)
    clip_elements_sink: Callable[[str, list[dict[str, Any]]], None] | None = None
    owner_token: str | None = None


class ProxyEngine:
    """Policy-enforcing REAPER proxy engine implementing WR1-WR3 and §4.5/§8.3/§8.4."""

    def __init__(
        self,
        *,
        adapter: Any | None = None,
        path_jail: PathJail | None = None,
        gate_store: ToolGateStore | None = None,
        active_job: ActiveJobContext | None = None,
        require_active_job: bool = False,
        pending_timeout_sec: float = 30.0,
        asked_timeout_sec: float = 600.0,
        gate_poll_interval_sec: float = 0.5,
    ) -> None:
        self.adapter = adapter if adapter is not None else ReaperMCPAdapter()
        self.path_jail = path_jail if path_jail is not None else PathJail()
        self.gate_store = gate_store if gate_store is not None else StubToolGateStore(mode="deny")
        self.active_job = active_job
        self.require_active_job = require_active_job
        self.pending_timeout_sec = pending_timeout_sec
        self.asked_timeout_sec = asked_timeout_sec
        self.gate_poll_interval_sec = gate_poll_interval_sec
        self._lock = threading.Lock()
        self._rendered_outputs: set[str] = set()

    def set_active_job(self, ctx: ActiveJobContext) -> None:
        with self._lock:
            self.active_job = ctx
            self._rendered_outputs.clear()

    @staticmethod
    def _err(
        error: str,
        exit_code: int,
        *,
        verb: str | None = None,
        rule: str | None = None,
        detail: Any = None,
        hint: str | None = None,
    ) -> dict[str, Any]:
        return {
            "ok": False,
            "verb": verb,
            "exit_code": exit_code,
            "error": error,
            "rule": rule,
            "detail": detail,
            "hint": hint,
        }

    @staticmethod
    def _ok(
        verb: str,
        data: dict[str, Any],
        *,
        undo_block: str | None = None,
        duration_ms: int = 0,
    ) -> dict[str, Any]:
        serialized = json.dumps(data, separators=(",", ":"))
        truncated = False
        out_data = data
        if len(serialized) > MAX_TOOL_RESULT_CHARS:
            truncated = True
            head = serialized[: MAX_TOOL_RESULT_CHARS // 2]
            tail = serialized[-(MAX_TOOL_RESULT_CHARS // 2) :]
            out_data = {
                "truncated_preview": f"{head}...[TRUNCATED {len(serialized)} chars]...{tail}",
                "original_chars": len(serialized),
            }
        return {
            "ok": True,
            "verb": verb,
            "exit_code": 0,
            "data": out_data,
            "undo_block": undo_block,
            "duration_ms": max(0, int(duration_ms)),
            "truncated": truncated,
        }

    def _run_gate(self, verb: str, args: dict[str, Any]) -> dict[str, Any] | None:
        """Execute §8.4 gate flow. Returns error response dict if denied, None if allowed."""
        if verb == "record.start":
            return self._err(
                "gate_denied",
                1,
                verb=verb,
                rule="record.start_disabled_mvp",
                detail={"verb": verb},
                hint="record.start is permanently disabled in MVP. Do not retry.",
            )

        job_id = self.active_job.job_id if self.active_job else str(uuid.uuid4())
        gen_id = self.active_job.generation_id if self.active_job else None
        try:
            req_id = self.gate_store.create_request(
                job_id=job_id,
                generation_id=gen_id,
                verb=verb,
                args_summary={k: v for k, v in args.items() if k != "resolved_path"},
                project_diff={"verb": verb},
            )
        except Exception as exc:
            # Fail-closed on any outage (§4.5, §7.3, §8.4)
            return self._err(
                "gate_denied",
                1,
                verb=verb,
                rule="gate_outage_fail_closed",
                detail={"reason": str(exc)},
                hint="Tool gate unavailable; failing closed. Do not retry.",
            )

        start = time.monotonic()
        asked_since: float | None = None
        last_bump = 0.0

        while True:
            try:
                st = self.gate_store.poll_status(req_id)
            except Exception as exc:
                return self._err(
                    "gate_denied",
                    1,
                    verb=verb,
                    rule="gate_outage_fail_closed",
                    detail={"reason": str(exc)},
                    hint="Tool gate poll failed; failing closed. Do not retry.",
                )

            status = str(st.get("status", "denied"))
            if status == "allowed":
                return None
            if status in {"denied", "expired"}:
                return self._err(
                    "gate_denied",
                    1,
                    verb=verb,
                    rule=f"gate_{status}",
                    detail={"request_id": req_id, "decided_by": st.get("decided_by"), "reason": st.get("reason")},
                    hint="Gated verb denied; do not retry unchanged.",
                )

            now = time.monotonic()
            if status == "pending":
                if now - start >= self.pending_timeout_sec:
                    self.gate_store.mark_expired(req_id)
                    return self._err(
                        "gate_denied",
                        1,
                        verb=verb,
                        rule="gate_pending_timeout",
                        detail={"request_id": req_id, "timeout_sec": self.pending_timeout_sec},
                        hint="Tool gate timed out waiting for Jev decision; failing closed.",
                    )
            elif status == "asked":
                if asked_since is None:
                    asked_since = now
                if now - last_bump >= 15.0:
                    self.gate_store.bump_job_progress(job_id, "awaiting_tool_gate")
                    last_bump = now
                if now - asked_since >= self.asked_timeout_sec:
                    self.gate_store.mark_expired(req_id)
                    return self._err(
                        "gate_denied",
                        1,
                        verb=verb,
                        rule="gate_asked_timeout",
                        detail={"request_id": req_id, "timeout_sec": self.asked_timeout_sec},
                        hint="Human approval timed out after 10 min; failing closed.",
                    )

            time.sleep(self.gate_poll_interval_sec)

    def _resolve_plan_asset(self, args: dict[str, Any]) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
        """Resolve `--asset <id>` strictly from active Make Plan; forbid raw paths."""
        # Reject any raw file-path parameter outright (GP5 / §8.4)
        for forbidden_key in ("path", "file", "file_path", "filepath", "uri", "source_path"):
            if forbidden_key in args and args[forbidden_key] is not None:
                return None, self._err(
                    "asset_not_in_plan",
                    1,
                    verb="item.place",
                    rule="no_raw_audio_paths",
                    detail={"forbidden_arg": forbidden_key},
                    hint="Never pass file paths to item.place; pass --asset <id> from the Make Plan.",
                )

        asset_id = args.get("asset") or args.get("asset_id")
        if not isinstance(asset_id, str) or not asset_id.strip():
            return None, self._err(
                "invalid_args",
                2,
                verb="item.place",
                hint="item.place requires --asset <id> and --track <name>.",
            )

        # Reject path-like strings passed as --asset
        if "/" in asset_id or "\\" in asset_id or ".." in asset_id or asset_id.endswith((".wav", ".flac", ".mp3")):
            return None, self._err(
                "asset_not_in_plan",
                1,
                verb="item.place",
                rule="no_raw_audio_paths",
                detail={"asset": asset_id},
                hint="Pass a Make Plan asset UUID, never a filesystem path.",
            )

        if self.active_job is None:
            return None, self._err(
                "asset_not_in_plan",
                1,
                verb="item.place",
                detail={"asset": asset_id},
                hint="No active Make Plan loaded in proxy.",
            )

        plan = self.active_job.make_plan
        gear = int(plan.get("gear", 1))

        # Search Make Plan assets list
        found: dict[str, Any] | None = None
        for row in plan.get("assets", []):
            if str(row.get("library_asset_id")) == asset_id:
                found = {
                    "asset_id": asset_id,
                    "role": row.get("role", "borrowed"),
                    "kind": row.get("kind", "other"),
                    "commercial_track": row.get("commercial_track", "research_only"),
                    "bpm": row.get("bpm"),
                    "camelot": row.get("camelot"),
                    "bars": row.get("bars") or 4,
                    "storage_uri": row.get("storage_uri"),
                }
                break

        # Also check owned element version in plan
        owned = plan.get("owned")
        if found is None and isinstance(owned, dict):
            if str(owned.get("owned_element_version_id")) == asset_id:
                found = {
                    "asset_id": asset_id,
                    "role": "owned",
                    "kind": "owned_element",
                    "commercial_track": "commercial_clear",
                    "bpm": plan.get("target", {}).get("bpm"),
                    "camelot": plan.get("target", {}).get("camelot"),
                    "bars": 4,
                    "storage_uri": owned.get("stem_uri"),
                }

        if found is None:
            return None, self._err(
                "asset_not_in_plan",
                1,
                verb="item.place",
                detail={"asset": asset_id},
                hint="Asset ID is not in the active job's Make Plan.",
            )

        # Hard Gear 2 rule: commercial_clear only (§8.3 hard.gear2_clear_only)
        if gear == 2 and found["commercial_track"] != "commercial_clear":
            return None, self._err(
                "gear2_unclear_asset",
                1,
                verb="item.place",
                rule="hard.gear2_clear_only",
                detail={"asset_id": asset_id, "commercial_track": found["commercial_track"]},
                hint="Gear 2 makes accept commercial_clear assets only.",
            )

        local_path = self.active_job.asset_local_paths.get(asset_id)
        if local_path is None and self.require_active_job:
            return None, self._err("asset_unavailable", 1, verb="item.place", hint="The pod did not verify a local asset file.")
        if local_path is None:
            local_path = str(self.path_jail.studio_root / "scratch" / self.active_job.job_id / f"{asset_id}.flac")

        try:
            validated = self.path_jail.validate(local_path, mode="read")
        except PathJailError as exc:
            return None, self._err(
                "path_jail_denied",
                1,
                verb="item.place",
                rule="path_denied",
                detail={"error": str(exc)},
                hint="Resolved asset path escaped studio path jail.",
            )

        found["resolved_path"] = str(validated)
        return found, None

    def _derive_clip_elements(self, project_state: dict[str, Any]) -> dict[str, Any]:
        """Atomically derive `clip_elements` rows + `solo_owned_ms` from final project state."""
        bpm = float(project_state.get("bpm", 126.0))
        ms_per_bar = 4.0 * 60_000.0 / bpm
        items = project_state.get("items") or []
        plan = self.active_job.make_plan if self.active_job else {}
        by_id = {str(a["library_asset_id"]): a for a in plan.get("assets", [])}
        owned = plan.get("owned") or {}
        owned_id = owned.get("owned_element_version_id")
        rows: list[dict[str, Any]] = []
        solo_owned_ms = 0
        drop_start_ms: int | None = None

        def bounds(item: dict[str, Any]) -> tuple[int, int]:
            if "pos_sec" in item and "len_sec" in item:
                start = float(item["pos_sec"]) * 1000
                end = start + float(item["len_sec"]) * 1000
            else:
                start = (float(item.get("bar_start", 1.0)) - 1.0) * ms_per_bar
                end = start + float(item.get("bars", 1.0)) * ms_per_bar
            return round(start), round(end)

        borrowed_spans = sorted(bounds(item) for item in items if not item.get("muted") and (
            item.get("track") in {"Lead_Vocal_Stem", "Borrowed_Full"}
            or by_id.get(item.get("asset_id"), {}).get("role") == "borrowed"
        ))
        for it in items:
            if it.get("muted"):
                continue
            asset_id = it.get("asset_id")
            if not asset_id:
                continue
            asset = by_id.get(asset_id)
            is_owned = bool(owned_id and owned_id == asset_id)
            if self.require_active_job and not asset and not is_owned:
                raise BridgeExecutionError("Rendered asset is absent from the bound Make Plan")
            start_ms, end_ms = bounds(it)
            if is_owned:
                role = "owned"
                commercial_track = "commercial_clear"
            elif asset:
                role = str(asset.get("role") or "borrowed")
                commercial_track = asset.get("commercial_track", "research_only")
            else:
                role = str(it.get("asset_role") or "borrowed")
                commercial_track = it.get("commercial_track", "research_only")
            item_solo_ms = 0
            if role == "owned":
                covered = 0
                last_end = start_ms
                for bs, be in borrowed_spans:
                    overlap_start = max(last_end, bs, start_ms)
                    overlap_end = min(end_ms, be)
                    if overlap_end > overlap_start:
                        covered += overlap_end - overlap_start
                        last_end = overlap_end
                item_solo_ms = max(0, end_ms - start_ms - covered)
                solo_owned_ms = max(solo_owned_ms, item_solo_ms)
            if (asset or {}).get("kind", it.get("asset_kind")) == "drop":
                drop_start_ms = start_ms if drop_start_ms is None else min(drop_start_ms, start_ms)
            rows.append(
                {
                    "asset_id": asset_id,
                    "library_asset_id": asset_id if asset else None,
                    "owned_element_version_id": asset_id if is_owned else None,
                    "song_id": asset.get("song_id") if asset else None,
                    "role": role,
                    "track": it.get("track"),
                    "track_name": it.get("track"),
                    "commercial_track": commercial_track,
                    "start_ms": start_ms,
                    "end_ms": end_ms,
                    "solo_owned_ms": item_solo_ms,
                }
            )

        # Default Workflow A bar 11 drop onset if Sub_Bass enters at bar 11
        if drop_start_ms is None:
            for it in items:
                if it.get("track") == "Sub_Bass" and not it.get("muted"):
                    drop_start_ms = bounds(it)[0]
                    break

        return {
            "clip_elements": rows,
            "solo_owned_ms": solo_owned_ms,
            "drop_start_ms": drop_start_ms,
        }

    def handle_request(self, request: dict[str, Any]) -> dict[str, Any]:
        """Validate and execute one WR1-WR3 request dict (`{verb, args, ...}`)."""
        t0 = time.monotonic()
        with self._lock:
            if not isinstance(request, dict):
                return self._err("invalid_args", 2, hint="Request must be a JSON object.")

            verb = request.get("verb")
            args = request.get("args")
            if not isinstance(verb, str) or not verb:
                return self._err("invalid_args", 2, hint="Missing 'verb' string.")
            if args is None:
                args = {}
            if not isinstance(args, dict):
                return self._err("invalid_args", 2, verb=verb, hint="'args' must be a JSON object.")

            # 1. Fixed 52-verb allowlist (rejects arbitrary Lua execution & any unknown verb with exit 2)
            spec = VERB_SPECS.get(verb)
            if spec is None:
                return self._err(
                    "unknown_verb",
                    2,
                    verb=verb,
                    hint=f"Verb '{verb}' is not in the fixed 52-verb WFDJ allowlist.",
                )
            if self.require_active_job and verb != "session.heartbeat":
                if self.active_job is None:
                    return self._err("no_active_job", 1, verb=verb, hint="Wait for the pod worker to bind a Make Plan.")
                if self.active_job.budgets.elapsed_sec() > self.active_job.budgets.max_wall_sec:
                    return self._err("budget_time", 1, verb=verb, hint="The Make Plan authorization expired.")

            # 2. Check per-job budgets (except session.heartbeat / session.checkpoint)
            if self.active_job is not None and verb not in {"session.heartbeat", "session.checkpoint"}:
                budget_hit = self.active_job.budgets.check_before_call(verb)
                if budget_hit is not None:
                    code, msg = budget_hit
                    return self._err(code, 1, verb=verb, detail={"reason": msg}, hint="Job budget exhausted.")

            # 3. Validate any path-bearing arguments through strict PathJail
            dispatch_args = dict(args)
            if self.require_active_job and self.active_job and verb in {"render.premaster", "render.stems", "render.overwrite"}:
                dispatch_args.setdefault("output_dir", str(self.path_jail.studio_root / "renders" / self.active_job.generation_id))
                pattern = dispatch_args.get("output_pattern")
                if pattern is not None and not re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", str(pattern)):
                    return self._err("path_jail_denied", 1, verb=verb, hint="Use a plain render name without path components.")
            path_err = self._validate_verb_paths(verb, dispatch_args)
            if path_err is not None:
                return path_err

            # 4. Gated verbs (§4.5, §8.4)
            if spec.gated:
                gate_err = self._run_gate(verb, dispatch_args)
                if gate_err is not None:
                    return gate_err

            # 5. Verb-specific pre-flight guards
            if verb == "project.open":
                tpl = str(args.get("template") or "")
                if not tpl.endswith(".rpp"):
                    tpl = f"{tpl}.rpp"
                if tpl not in ALLOWED_TEMPLATES:
                    return self._err(
                        "invalid_args",
                        2,
                        verb=verb,
                        detail={"template": tpl, "allowed": sorted(ALLOWED_TEMPLATES)},
                        hint="Choose one of the 4 allowlisted WFDJ templates.",
                    )
                dispatch_args["template"] = tpl

            elif verb == "fx.add":
                fx_name = str(args.get("from_allowlist") or args.get("fx") or "")
                if fx_name not in FX_ALLOWLIST:
                    return self._err(
                        "fx_not_allowlisted",
                        1,
                        verb=verb,
                        detail={"fx": fx_name, "allowlist": sorted(FX_ALLOWLIST)},
                        hint="Only FX from the 12-plugin WFDJ allowlist may be added.",
                    )
                dispatch_args["fx"] = fx_name

            elif verb == "fx.load-preset":
                plugin = str(args.get("plugin") or "")
                preset = str(args.get("preset") or "")
                if plugin not in PRESET_PLUGINS:
                    return self._err(
                        "fx_not_allowlisted",
                        1,
                        verb=verb,
                        detail={"plugin": plugin, "allowed": sorted(PRESET_PLUGINS)},
                        hint="fx.load-preset supports Surge XT, Vital, and sfizz only.",
                    )
                if not preset:
                    return self._err("invalid_args", 2, verb=verb, hint="Missing --preset value.")

            elif verb == "item.place":
                resolved, err = self._resolve_plan_asset(args)
                if err is not None:
                    return err
                assert resolved is not None
                dispatch_args["asset_id"] = resolved["asset_id"]
                dispatch_args["asset_role"] = resolved["role"]
                dispatch_args["asset_kind"] = resolved["kind"]
                dispatch_args["commercial_track"] = resolved["commercial_track"]
                dispatch_args["asset_bpm"] = resolved["bpm"]
                dispatch_args["asset_camelot"] = resolved["camelot"]
                dispatch_args["bars"] = args.get("bars", resolved["bars"])
                dispatch_args["resolved_path"] = resolved["resolved_path"]

            # 6. Bridge heartbeat + pre-mutation state checks (track limit, theory rules)
            try:
                if verb == "session.heartbeat":
                    hb = self.adapter.call_verb("session.heartbeat", {})
                    return self._ok(verb, hb, duration_ms=int((time.monotonic() - t0) * 1000))

                if verb == "track.create":
                    proj_state = self.adapter.call_verb("project.describe", {})
                    tpl_count = int(proj_state.get("template_track_count", len(proj_state.get("tracks", []))))
                    cur_count = len(proj_state.get("tracks", []))
                    if cur_count - tpl_count >= MAX_EXTRA_TRACKS:
                        return self._err(
                            "track_limit_exceeded",
                            1,
                            verb=verb,
                            detail={"extra_tracks": cur_count - tpl_count, "max_extra": MAX_EXTRA_TRACKS},
                            hint="At most 8 extra tracks beyond the template are allowed.",
                        )

                if verb in {"midi.write", "item.place", "render.premaster", "render.stems", "theory.check"}:
                    proj_state = self.adapter.call_verb("project.describe", {})
                    theory_err = self._run_theory_preflight(verb, dispatch_args, proj_state)
                    if theory_err is not None:
                        return theory_err
                    if verb == "theory.check":
                        if self.active_job is not None:
                            self.active_job.budgets.record_call(verb)
                        return self._ok(
                            verb,
                            {"passed": True, "bpm": proj_state.get("bpm"), "camelot": proj_state.get("camelot")},
                            duration_ms=int((time.monotonic() - t0) * 1000),
                        )

                # Enforce render.overwrite gate if premaster output already exists
                if verb == "render.premaster":
                    out_dir = str(
                        dispatch_args.get("output_dir")
                        or (
                            self.path_jail.studio_root
                            / "renders"
                            / (self.active_job.generation_id if self.active_job else "default")
                        )
                    )
                    validated_out = self.path_jail.validate(out_dir, mode="write")
                    dispatch_args["output_dir"] = str(validated_out)
                    dispatch_args["render_tailflag"] = 0
                    key = f"{validated_out}/premaster.wav"
                    if key in self._rendered_outputs and not args.get("allow_new_attempt", True):
                        gate_err = self._run_gate("render.overwrite", dispatch_args)
                        if gate_err is not None:
                            return gate_err

                # 7. Dispatch to stripped vendored bridge with undo wrapping
                undo_block = f"wfdj:{verb}" if spec.mutating else None
                data = self.adapter.call_verb(verb, dispatch_args, undo_block=undo_block)

                if self.active_job is not None:
                    self.active_job.budgets.record_call(verb)

                # 8. Post-render atomic clip_elements derivation (§8.4)
                if verb == "render.premaster":
                    out_path = str(data.get("output_path") or "")
                    if out_path:
                        self._rendered_outputs.add(out_path)
                    final_state = self.adapter.call_verb("project.describe", {})
                    derived = self._derive_clip_elements(final_state)
                    data["clip_elements"] = derived["clip_elements"]
                    data["solo_owned_ms"] = derived["solo_owned_ms"]
                    data["drop_start_ms"] = derived["drop_start_ms"]
                    if self.active_job and self.active_job.clip_elements_sink is not None:
                        self.active_job.clip_elements_sink(
                            self.active_job.generation_id, derived["clip_elements"]
                        )

                return self._ok(
                    verb,
                    data,
                    undo_block=undo_block,
                    duration_ms=int((time.monotonic() - t0) * 1000),
                )

            except BridgeDownError as exc:
                return self._err(
                    "bridge_down",
                    3,
                    verb=verb,
                    detail={"reason": str(exc)},
                    hint="REAPER bridge heartbeat stale/missing (>10s). Stop mutating and wait for pod-worker restart.",
                )
            except BridgeTimeoutError as exc:
                return self._err(
                    "bridge_timeout",
                    3,
                    verb=verb,
                    detail={"reason": str(exc)},
                    hint="REAPER bridge timed out; retry once after checking session.heartbeat.",
                )
            except BridgeExecutionError as exc:
                return self._err(
                    "reaper_error",
                    3,
                    verb=verb,
                    detail={"reason": str(exc)},
                    hint="REAPER reported an execution error; inspect project state before retrying.",
                )

    def _validate_verb_paths(self, verb: str, args: dict[str, Any]) -> dict[str, Any] | None:
        """Run PathJail over any file/directory arguments accepted by allowlisted verbs."""
        path_checks: list[tuple[str, str]] = []
        if verb == "fx.load-preset":
            preset = str(args.get("preset") or "")
            if "/" in preset or "\\" in preset or preset.startswith("."):
                path_checks.append((preset, "read"))
        elif verb in {"render.premaster", "render.stems", "render.overwrite"}:
            if args.get("output_dir"):
                path_checks.append((str(args["output_dir"]), "write"))
        elif verb == "project.save" and args.get("path"):
            path_checks.append((str(args["path"]), "write"))
        elif verb != "item.place":
            for k in ("path", "file", "file_path", "output_dir", "preset_path"):
                if args.get(k):
                    mode = "write" if k == "output_dir" else "read"
                    path_checks.append((str(args[k]), mode))

        for raw_p, mode in path_checks:
            try:
                path = self.path_jail.validate(raw_p, mode=mode)
                if self.require_active_job and self.active_job is not None:
                    root = self.path_jail.studio_root
                    paths = [root / section / self.active_job.generation_id for section in ("scratch", "renders", "projects")]
                    if mode == "read":
                        paths.extend(root / section for section in ("samples", "templates", "references", "manuals"))
                    if not any(path.is_relative_to(scope) for scope in paths):
                        raise PathJailError("Path is outside the active generation workspace")
            except PathJailError as exc:
                return self._err(
                    "path_jail_denied",
                    1,
                    verb=verb,
                    rule="path_denied",
                    detail={"path": raw_p, "mode": mode, "reason": str(exc)},
                    hint="Path is outside allowlisted /workspace/studio roots or traverses a symlink.",
                )
        return None

    def _run_theory_preflight(
        self,
        verb: str,
        args: dict[str, Any],
        proj_state: dict[str, Any],
    ) -> dict[str, Any] | None:
        violation: dict[str, Any] | None = None
        if verb == "midi.write":
            track = str(args.get("track") or "")
            notes = list(args.get("notes") or [])
            violation = check_midi_theory(
                track,
                notes,
                str(proj_state.get("camelot", "8A")),
                str(proj_state.get("scale", "natural_minor")),
            )
        elif verb == "item.place":
            pending_item = {
                "track": str(args.get("track") or ""),
                "bar_start": float(args.get("bar", 1)),
                "bars": float(args.get("bars", 4)),
                "pitch_st": int(args.get("pitch", 0) or 0),
                "bpm": args.get("asset_bpm"),
                "camelot": args.get("asset_camelot"),
                "asset_kind": args.get("asset_kind"),
                "muted": False,
            }
            max_stretch = 12.0
            if self.active_job:
                max_stretch = float(
                    self.active_job.make_plan.get("rules", {})
                    .get("soft", {})
                    .get("max_stretch_pct", 12.0)
                )
            violation = check_project_theory(
                proj_state, pending_item=pending_item, max_stretch_pct=max_stretch
            )
        elif verb in {"render.premaster", "render.stems", "theory.check"}:
            violation = check_project_theory(proj_state)

        if violation is None:
            return None

        # Only mutating attempts count toward the 5-violation theory_loop cap
        if verb != "theory.check" and self.active_job is not None:
            if self.active_job.budgets.record_theory_violation():
                return self._err(
                    "theory_loop",
                    1,
                    verb=verb,
                    rule=violation["rule"],
                    detail={
                        "violations": self.active_job.budgets.theory_violations,
                        "last_violation": violation["detail"],
                    },
                    hint="Exceeded 5 theory rule violations in this job; terminating job as theory_loop.",
                )

        return self._err(
            "rule_violation",
            1,
            verb=verb,
            rule=violation["rule"],
            detail=violation["detail"],
            hint=violation["hint"],
        )

    def handle_jsonrpc(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Handle MCP JSON-RPC 2.0 envelopes (`initialize`, `ping`, `tools/list`, `tools/call`)."""
        req_id = payload.get("id")
        method = payload.get("method")
        params = payload.get("params") or {}

        if method == "initialize":
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "serverInfo": {"name": "wfdj-reaper-proxy", "version": "2.1.0"},
                    "capabilities": {"tools": {}},
                },
            }
        if method == "ping":
            return {"jsonrpc": "2.0", "id": req_id, "result": {}}
        if method == "tools/list":
            tools = [
                {
                    "name": spec.verb,
                    "description": spec.summary,
                    "inputSchema": {"type": "object", "properties": {}, "additionalProperties": True},
                }
                for spec in VERB_SPECS.values()
            ]
            return {"jsonrpc": "2.0", "id": req_id, "result": {"tools": tools}}
        if method == "tools/call":
            verb = params.get("name")
            arguments = params.get("arguments") or {}
            res = self.handle_request({"verb": verb, "args": arguments})
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{"type": "text", "text": json.dumps(res)}],
                    "isError": not res.get("ok", False),
                    "wfdj": res,
                },
            }
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {"code": -32601, "message": f"Unknown MCP method: {method}"},
        }

    def handle_job_control(self, payload: dict[str, Any], trusted_peer: bool) -> dict[str, Any]:
        response = {"jsonrpc": "2.0", "id": payload.get("id")}
        if not trusted_peer:
            return {**response, "error": {"code": -32601, "message": "Unknown MCP method"}}

        with self._lock:
            try:
                params = payload["params"]
                token = str(uuid.UUID(params["owner_token"]))
                if payload["method"] == "wfdj/release_job":
                    if self.active_job is not None and self.active_job.owner_token == token:
                        self.active_job = None
                        if isinstance(getattr(self.adapter, "backend", None), FileIPCBridge):
                            self.adapter.backend.expected_instance = None
                        self._rendered_outputs.clear()
                    return {**response, "result": {"ok": True}}
                if self.active_job is not None and self.active_job.budgets.elapsed_sec() <= self.active_job.budgets.max_wall_sec:
                    return {**response, "error": {"code": -32001, "message": "A Make Plan is already bound"}}

                job_id = str(uuid.UUID(params["job_id"]))
                generation_id = str(uuid.UUID(params["generation_id"]))
                plan = params["plan"]
                if plan["gear"] not in (1, 2) or not isinstance(plan["target"], dict):
                    raise ValueError("Invalid plan")
                allowed_assets = {str(uuid.UUID(asset["library_asset_id"])) for asset in plan.get("assets", [])}
                if plan.get("owned"):
                    allowed_assets.add(str(uuid.UUID(plan["owned"]["owned_element_version_id"])))
                in_dir = self.path_jail.studio_root / "scratch" / generation_id / "in"
                verified_paths = {}
                for asset, raw_path in params["asset_paths"].items():
                    path = self.path_jail.validate(raw_path, mode="read")
                    if asset not in allowed_assets or not path.is_relative_to(in_dir) or not path.is_file():
                        raise ValueError("Invalid plan asset path")
                    verified_paths[asset] = str(path)

                budgets = JobBudgetTracker()
                ceilings = plan["budgets"]
                for name in ("turns", "tool_calls", "renders", "wall_sec"):
                    limit = int(ceilings[name])
                    attr = f"max_{name}"
                    if not 0 < limit <= getattr(budgets, attr):
                        raise ValueError("Invalid job budget")
                    setattr(budgets, attr, limit)
                if isinstance(getattr(self.adapter, "backend", None), FileIPCBridge):
                    instance = self.adapter.backend.read_heartbeat().get("bridge_instance")
                    if not isinstance(instance, str) or not instance:
                        raise BridgeDownError("Heartbeat missing bridge instance")
                    self.adapter.backend.expected_instance = instance
                self.active_job = ActiveJobContext(job_id, generation_id, plan, verified_paths, budgets, owner_token=token)
                self._rendered_outputs.clear()
                return {**response, "result": {"ok": True}}
            except (TypeError, ValueError, AttributeError, KeyError, PathJailError, BridgeDownError):
                return {**response, "error": {"code": -32602, "message": "Invalid trusted job context"}}


# ---------------------------------------------------------------------------
# Socket Server (Unix `/run/wfdj-proxy/mcp.sock` on POSIX + TCP fallback on Windows)
# ---------------------------------------------------------------------------


def _make_handler(engine: ProxyEngine) -> type[socketserver.StreamRequestHandler]:
    class _ProxyRequestHandler(socketserver.StreamRequestHandler):
        def handle(self) -> None:
            while raw_line := self.rfile.readline(MAX_REQUEST_BYTES + 1):
                if len(raw_line) > MAX_REQUEST_BYTES or not raw_line.endswith(b"\n"):
                    return
                line = raw_line.decode("utf-8", errors="replace").strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except json.JSONDecodeError:
                    resp = engine._err("invalid_args", 2, hint="Malformed JSON payload.")
                else:
                    if isinstance(msg, dict) and msg.get("jsonrpc") == "2.0":
                        if msg.get("method") in ("wfdj/bind_job", "wfdj/release_job"):
                            resp = engine.handle_job_control(msg, self._is_service_peer())
                        else:
                            resp = engine.handle_jsonrpc(msg)
                    else:
                        resp = engine.handle_request(msg)
                self.wfile.write((json.dumps(resp, separators=(",", ":")) + "\n").encode("utf-8"))
                self.wfile.flush()

        def _is_service_peer(self) -> bool:
            if self.request.family != getattr(socket, "AF_UNIX", None) or not hasattr(socket, "SO_PEERCRED"):
                return False
            try:
                creds = self.request.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i"))
                _, uid, _ = struct.unpack("3i", creds)
                return uid == os.getuid()
            except OSError:
                return False

    return _ProxyRequestHandler


def create_proxy_server(
    engine: ProxyEngine,
    socket_addr: str = "/run/wfdj-proxy/mcp.sock",
    *,
    group_name: str | None = "studio",
) -> socketserver.BaseServer:
    """Create a threaded Unix-socket (or `tcp://host:port`) server for `wfdj-reaper-proxy`."""
    handler_cls = _make_handler(engine)

    if socket_addr.startswith("tcp://"):
        host_port = socket_addr[len("tcp://") :]
        host, port_str = host_port.rsplit(":", 1)

        class _TCPServer(socketserver.ThreadingTCPServer):
            allow_reuse_address = True

        return _TCPServer((host, int(port_str)), handler_cls)

    if not hasattr(socket, "AF_UNIX"):
        raise RuntimeError(
            "Unix domain sockets are unavailable on this OS; pass tcp://127.0.0.1:<port> for local dev."
        )

    sock_path = Path(socket_addr)
    sock_path.parent.mkdir(parents=True, exist_ok=True)
    if sock_path.exists():
        sock_path.unlink()

    class _UnixServer(socketserver.ThreadingUnixStreamServer):
        pass

    server = _UnixServer(str(sock_path), handler_cls)
    os.chmod(sock_path, 0o660)
    if group_name and grp is not None:
        try:
            gid = grp.getgrnam(group_name).gr_gid
            os.chown(sock_path, -1, gid)
        except (KeyError, PermissionError, AttributeError):
            pass
    return server


def build_cheatsheet() -> dict[str, Any]:
    """Generate the structured 52-verb `cheatsheet.json` directly from `VERB_SPECS`."""
    return {
        "schema_version": "2.1",
        "cli": "wfdj-reaper --json <group> <verb> [flags]",
        "socket": "/run/wfdj-proxy/mcp.sock",
        "exit_codes": {
            "0": "ok",
            "1": "rejected by rule, budget, path jail, or tool gate (do not retry unchanged)",
            "2": "usage error or unknown verb",
            "3": "runtime or bridge error (retry once after checking session.heartbeat)",
        },
        "budgets": {
            "turns": 150,
            "tool_calls": 120,
            "renders": 3,
            "wall_sec": 2400,
            "theory_violations": 5,
        },
        "verb_count": len(VERB_SPECS),
        "gated_verbs": sorted(GATED_VERBS),
        "fx_allowlist": sorted(FX_ALLOWLIST),
        "templates": sorted(ALLOWED_TEMPLATES),
        "verbs": [
            {
                "verb": spec.verb,
                "group": spec.group,
                "action": spec.action,
                "mutating": spec.mutating,
                "gated": spec.gated,
                "flags": list(spec.flags),
                "summary": spec.summary,
            }
            for spec in VERB_SPECS.values()
        ],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="wfdj-reaper-proxy", description="WFDJ REAPER MCP & WR1-WR3 Proxy")
    parser.add_argument("--socket", default=os.environ.get("WFDJ_PROXY_SOCKET", "/run/wfdj-proxy/mcp.sock"))
    parser.add_argument("--studio-root", default=os.environ.get("WFDJ_STUDIO_ROOT", "/workspace/studio"))
    parser.add_argument("--bridge-dir", default=os.environ.get("WFDJ_BRIDGE_DIR", "/studio/scratch/bridge"))
    parser.add_argument("--emit-cheatsheet", metavar="PATH", help="Write cheatsheet.json and exit.")
    args = parser.parse_args(argv)

    if args.emit_cheatsheet:
        out = Path(args.emit_cheatsheet)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(build_cheatsheet(), indent=2) + "\n", encoding="utf-8")
        return 0

    backend: Any = MockBridgeBackend() if os.environ.get("WFDJ_STUB") == "1" else FileIPCBridge(args.bridge_dir)
    db_url = os.environ.get("DATABASE_URL_MUSIC")
    gate_store: ToolGateStore = (
        PostgresToolGateStore(db_url)
        if db_url and os.environ.get("WFDJ_STUB") != "1"
        else StubToolGateStore(mode="deny")
    )
    engine = ProxyEngine(
        adapter=ReaperMCPAdapter(backend=backend),
        path_jail=PathJail(args.studio_root),
        gate_store=gate_store,
        require_active_job=os.environ.get("WFDJ_STUB") != "1",
    )
    server = create_proxy_server(engine, args.socket)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
