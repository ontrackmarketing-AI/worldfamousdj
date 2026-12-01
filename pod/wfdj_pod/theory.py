"""Full deterministic `wfdj-theory-check` (CLI + library) implementing WFDJ-PRD.md v2.1 §8.3.

Cross-language parity:
- Matches `src/shared/theory.ts` and passes 100% of `contracts/fixtures/theory-parity.json`.
- Adds all live-project REAPER checks (`hard.phrase_boundary`, `hard.single_bass` with
  `Mid_Bass_2`/`3` collapsed into `BASS_BUS`, `hard.single_lead_vocal`,
  `hard.owned_element_originality`, `hard.gear2_clear_only`).
- CLI returns exit code 0 on pass, exit code 1 with the exact §8.3 JSON error contract on
  rule violation, and exit code 2 on usage/input errors.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

CAMELOT_RE = re.compile(r"^\s*(1[0-2]|[1-9])([ABab])\s*$")

# Camelot code -> tonic pitch class (C=0, C#=1, D=2, ..., B=11)
CAMELOT_TO_PITCH_CLASS: dict[str, int] = {
    # Minor keys (A)
    "1A": 8,   # Ab / G# minor
    "2A": 3,   # Eb / D# minor
    "3A": 10,  # Bb / A# minor
    "4A": 5,   # F minor
    "5A": 0,   # C minor
    "6A": 7,   # G minor
    "7A": 2,   # D minor
    "8A": 9,   # A minor
    "9A": 4,   # E minor
    "10A": 11, # B minor
    "11A": 6,  # F# / Gb minor
    "12A": 1,  # Db / C# minor
    # Major keys (B)
    "1B": 11,  # B major
    "2B": 6,   # F# / Gb major
    "3B": 1,   # Db / C# major
    "4B": 8,   # Ab / G# major
    "5B": 3,   # Eb / D# major
    "6B": 10,  # Bb / A# major
    "7B": 5,   # F major
    "8B": 0,   # C major
    "9B": 7,   # G major
    "10B": 2,  # D major
    "11B": 9,  # A major
    "12B": 4,  # E major
}

SCALE_INTERVALS: dict[str, tuple[int, ...]] = {
    "natural_minor": (0, 2, 3, 5, 7, 8, 10),
    "phrygian": (0, 1, 3, 5, 7, 8, 10),
    "harmonic_minor": (0, 2, 3, 5, 7, 8, 11),
    "dorian": (0, 2, 3, 5, 7, 9, 10),
    "minor_pentatonic": (0, 3, 5, 7, 10),
    "major": (0, 2, 4, 5, 7, 9, 11),
}

TEMPO_RATIOS: tuple[tuple[str, float, bool], ...] = (
    ("1:1", 1.0, False),
    ("2:1", 2.0, False),
    ("1:2", 0.5, False),
    ("3:2", 1.5, True),
    ("2:3", 2.0 / 3.0, True),
    ("4:3", 4.0 / 3.0, True),
    ("3:4", 0.75, True),
)

DEFAULT_SOFT_MAX_STRETCH_PCT = 12.0
HARD_STRETCH_CEILING_PCT = 15.0
DEFAULT_SOFT_PITCH_SHIFT_ST = 2
HARD_PITCH_SHIFT_CEILING_ST = 3
OWNED_MAX_PITCH_SHIFT_ST = 1
SUB_BASS_MIN_MIDI = 25  # C#1 (~34.6 Hz; D1 = 26 = 36.7 Hz)
LOW_REGISTER_OCTAVE_THRESHOLD_MIDI = 40  # E2 (82.4 Hz)

BASS_BUS_TRACKS = frozenset({"BASS_BUS", "Sub_Bass", "Mid_Bass", "Mid_Bass_2", "Mid_Bass_3"})
DRUMS_BUS_TRACKS = frozenset({"DRUMS_BUS", "Kick", "Clap_Snare", "Hats_Tops", "Fills_Builds"})


@dataclass(frozen=True)
class ParsedCamelot:
    num: int
    letter: str
    code: str


def rule_violation(rule: str, detail: dict[str, Any], hint: str, **extra: Any) -> dict[str, Any]:
    """Build the canonical WFDJ-PRD §8.3 error contract payload."""
    payload: dict[str, Any] = {
        "ok": False,
        "error": "rule_violation",
        "rule": rule,
        "detail": detail,
        "hint": hint,
    }
    payload.update(extra)
    return payload


def parse_camelot(code: str) -> ParsedCamelot:
    match = CAMELOT_RE.match(code)
    if not match:
        raise ValueError(f"Invalid Camelot code: {code!r}")
    num = int(match.group(1))
    letter = match.group(2).upper()
    return ParsedCamelot(num=num, letter=letter, code=f"{num}{letter}")


def camelot_to_root_pitch_class(code: str) -> int:
    parsed = parse_camelot(code)
    return CAMELOT_TO_PITCH_CLASS[parsed.code]


def transpose_camelot(code: str, semitones: int) -> str:
    if not isinstance(semitones, int) or isinstance(semitones, bool):
        raise ValueError(f"semitones must be an integer, got {semitones!r}")
    parsed = parse_camelot(code)
    shifted = ((parsed.num - 1 + 7 * semitones) % 12) + 1
    return f"{shifted}{parsed.letter}"


def check_camelot_compat(code_a: str, code_b: str) -> bool:
    """`hard.camelot_compat`: same code, N±1 same letter, or same N opposite letter."""
    a = parse_camelot(code_a)
    b = parse_camelot(code_b)
    if a.num == b.num:
        return True
    if a.letter != b.letter:
        return False
    diff = (a.num - b.num) % 12
    return diff in (1, 11)


def _normalize_pitch_role(role: str | None) -> str:
    if role == "drum":
        return "drum"
    if role in ("owned", "owned_audio"):
        return "owned"
    return "borrowed"


def check_pitch_shift(
    target_camelot: str,
    stem_camelot: str,
    pitch_shift_b: int | None = None,
    stem_role: str = "borrowed",
    soft_max_semitones: int | None = None,
    hard_max_semitones: int | None = None,
) -> dict[str, Any]:
    """Validate `hard.camelot_compat`, `soft.pitch_shift_semitones`, and `hard.pitch_shift_ceiling`.

    Parameters follow both the TS API and `contracts/fixtures/theory-parity.json`:
    `target_camelot` = `a`, `stem_camelot` = `b`, `pitch_shift_b` = explicit semitone shift on `b`
    (if None, searches minimum shift within allowed ceiling).
    """
    dst = parse_camelot(target_camelot).code
    src = parse_camelot(stem_camelot).code
    role = _normalize_pitch_role(stem_role)

    if role == "drum":
        soft_max, hard_max = 0, 0
    elif role == "owned":
        hard_max = min(
            OWNED_MAX_PITCH_SHIFT_ST if hard_max_semitones is None else hard_max_semitones,
            OWNED_MAX_PITCH_SHIFT_ST,
        )
        soft_max = min(hard_max if soft_max_semitones is None else soft_max_semitones, hard_max)
    else:
        hard_max = min(
            HARD_PITCH_SHIFT_CEILING_ST if hard_max_semitones is None else hard_max_semitones,
            HARD_PITCH_SHIFT_CEILING_ST,
        )
        soft_max = min(
            DEFAULT_SOFT_PITCH_SHIFT_ST if soft_max_semitones is None else soft_max_semitones,
            hard_max,
        )

    if pitch_shift_b is not None:
        shift = int(pitch_shift_b)
        if role == "drum" and shift != 0:
            return rule_violation(
                "soft.pitch_shift_semitones",
                {"a": dst, "b": src, "pitch_shift_b": shift, "stem_role": stem_role},
                "Drums must never be pitch-shifted.",
                effective_b=None,
            )
        if role == "owned" and abs(shift) > OWNED_MAX_PITCH_SHIFT_ST:
            effective = transpose_camelot(src, shift)
            return rule_violation(
                "soft.pitch_shift_semitones",
                {"a": dst, "b": src, "pitch_shift_b": shift, "stem_role": stem_role},
                f"Owned audio shift {shift} st exceeds ±{OWNED_MAX_PITCH_SHIFT_ST} st limit; re-render from MIDI in target key.",
                effective_b=effective,
            )
        if abs(shift) > hard_max:
            effective = transpose_camelot(src, shift)
            return rule_violation(
                "hard.pitch_shift_ceiling",
                {"a": dst, "b": src, "pitch_shift_b": shift, "hard_max": hard_max},
                f"Pitch shift {shift} st exceeds hard ceiling ±{hard_max} st.",
                effective_b=effective,
            )
        effective = transpose_camelot(src, shift)
        if not check_camelot_compat(dst, effective):
            return rule_violation(
                "hard.camelot_compat",
                {"a": dst, "b": src, "pitch_shift_b": shift, "effective_b": effective},
                f"Effective key {effective} (from {src} shifted {shift} st) is incompatible with {dst}.",
                effective_b=effective,
            )
        soft_warnings = ["soft.pitch_shift_semitones"] if abs(shift) > soft_max else []
        return {
            "ok": True,
            "a": dst,
            "b": src,
            "pitch_shift_b": shift,
            "effective_b": effective,
            "soft_warnings": soft_warnings,
        }

    candidates = [0]
    for mag in range(1, hard_max + 1):
        candidates.extend((mag, -mag))
    for shift in candidates:
        effective = transpose_camelot(src, shift)
        if check_camelot_compat(dst, effective):
            soft_warnings = ["soft.pitch_shift_semitones"] if abs(shift) > soft_max else []
            return {
                "ok": True,
                "a": dst,
                "b": src,
                "pitch_shift_b": shift,
                "effective_b": effective,
                "soft_warnings": soft_warnings,
            }

    return rule_violation(
        "hard.camelot_compat",
        {"a": dst, "b": src, "hard_max": hard_max},
        f"Key {src} cannot reach Camelot compatibility with {dst} within ±{hard_max} semitones.",
        effective_b=None,
    )


def check_energy_lift(
    from_camelot: str,
    to_camelot: str,
    at_drop_boundary: bool = True,
    allowed_semitones: Sequence[int] = (1, 2),
) -> dict[str, Any]:
    """Validate `soft.energy_lift` (+1 or +2 semitones at drop boundary only)."""
    before = parse_camelot(from_camelot).code
    after = parse_camelot(to_camelot).code
    if before == after:
        return {
            "ok": True,
            "modulated": False,
            "from_camelot": before,
            "to_camelot": after,
            "semitones": 0,
        }
    if not at_drop_boundary:
        return rule_violation(
            "soft.energy_lift",
            {"from_camelot": before, "to_camelot": after, "at_drop_boundary": False},
            f"Energy lift ({before} -> {after}) is only allowed at a drop boundary.",
        )
    for st in allowed_semitones:
        if transpose_camelot(before, int(st)) == after:
            return {
                "ok": True,
                "modulated": True,
                "from_camelot": before,
                "to_camelot": after,
                "semitones": int(st),
            }
    return rule_violation(
        "soft.energy_lift",
        {
            "from_camelot": before,
            "to_camelot": after,
            "allowed_semitones": list(allowed_semitones),
        },
        f"Modulation {before} -> {after} is outside allowed energy-lift semitones {list(allowed_semitones)}.",
    )


def check_tempo_ratio(
    stem_bpm: float,
    target_bpm: float,
    soft_max_stretch_pct: float = DEFAULT_SOFT_MAX_STRETCH_PCT,
    hard_ceiling_pct: float = HARD_STRETCH_CEILING_PCT,
) -> dict[str, Any]:
    """Validate `hard.tempo_ratio`, `soft.max_stretch_pct`, and `hard.stretch_ceiling`."""
    if not math.isfinite(stem_bpm) or stem_bpm <= 0:
        raise ValueError(f"stem_bpm must be positive finite, got {stem_bpm!r}")
    if not math.isfinite(target_bpm) or target_bpm <= 0:
        raise ValueError(f"target_bpm must be positive finite, got {target_bpm!r}")

    hard_cap = min(float(hard_ceiling_pct), HARD_STRETCH_CEILING_PCT)
    soft_cap = min(float(soft_max_stretch_pct), hard_cap)

    best: tuple[str, float, bool, float] | None = None
    for label, ratio_val, needs_chop in TEMPO_RATIOS:
        stretch_pct = abs(target_bpm / (ratio_val * stem_bpm) - 1.0) * 100.0
        if (
            best is None
            or stretch_pct < best[3] - 1e-9
            or (abs(stretch_pct - best[3]) <= 1e-9 and not needs_chop and best[2])
        ):
            best = (label, ratio_val, needs_chop, stretch_pct)

    assert best is not None
    label, ratio_val, needs_chop, stretch_pct = best
    rounded_stretch = round(stretch_pct, 3)

    if stretch_pct > hard_cap + 1e-9:
        return rule_violation(
            "hard.stretch_ceiling",
            {
                "stem_bpm": stem_bpm,
                "target_bpm": target_bpm,
                "best_ratio": label,
                "stretch_pct": rounded_stretch,
                "hard_ceiling_pct": hard_cap,
            },
            f"Minimum stretch {rounded_stretch:.2f}% (at {label}) exceeds {hard_cap:.0f}% hard ceiling.",
            ratio=label,
            stretch_pct=rounded_stretch,
            needs_chop=needs_chop,
            chop_required=needs_chop,
        )

    soft_warnings = ["soft.max_stretch_pct"] if stretch_pct > soft_cap + 1e-9 else []
    return {
        "ok": True,
        "stem_bpm": stem_bpm,
        "target_bpm": target_bpm,
        "ratio": label,
        "ratio_value": ratio_val,
        "stretch_pct": rounded_stretch,
        "needs_chop": needs_chop,
        "chop_required": needs_chop,
        "soft_warnings": soft_warnings,
    }


def _normalize_note(raw: Mapping[str, Any], beats_per_bar: float) -> tuple[int, float, float]:
    midi = int(raw["midi"] if "midi" in raw else raw["pitch"])
    if "start_beat" in raw:
        start_beat = float(raw["start_beat"])
    elif "startBeat" in raw:
        start_beat = float(raw["startBeat"])
    else:
        bar = int(raw.get("bar", 1))
        beat = float(raw.get("beat", 1.0))
        start_beat = (bar - 1) * beats_per_bar + (beat - 1.0)

    if "duration_beats" in raw:
        dur = float(raw["duration_beats"])
    elif "durationBeats" in raw:
        dur = float(raw["durationBeats"])
    else:
        dur = float(raw["len_beats"])

    return midi, start_beat, dur


def check_midi_scale(
    notes: Sequence[Mapping[str, Any]],
    camelot: str,
    scale: str | None = None,
    track: str | None = None,
    sub_min_midi: int = SUB_BASS_MIN_MIDI,
    beats_per_bar: float = 4.0,
) -> dict[str, Any]:
    """Validate `hard.midi_scale`: 6 scales, passing tones, Sub_Bass floor & legato, < E2 octave rule."""
    parsed = parse_camelot(camelot)
    resolved_scale = scale or ("natural_minor" if parsed.letter == "A" else "major")
    if resolved_scale not in SCALE_INTERVALS:
        raise ValueError(
            f"Unknown scale {resolved_scale!r}; expected one of {sorted(SCALE_INTERVALS)}"
        )

    root_pc = camelot_to_root_pitch_class(parsed.code)
    allowed_pcs = {(root_pc + iv) % 12 for iv in SCALE_INTERVALS[resolved_scale]}
    max_passing_beats = beats_per_bar / 8.0
    max_legato_overlap_beats = beats_per_bar / 16.0
    is_sub_bass = track == "Sub_Bass"

    indexed = [
        (idx, *_normalize_note(note, beats_per_bar))
        for idx, note in enumerate(notes)
    ]
    indexed.sort(key=lambda item: (item[2], item[1]))

    violations: list[dict[str, Any]] = []

    for i, (orig_idx, pitch, start_beat, dur) in enumerate(indexed):
        pc = pitch % 12
        if is_sub_bass and pitch < sub_min_midi:
            violations.append(
                {
                    "kind": "sub_bass_floor",
                    "note_index": orig_idx,
                    "midi": pitch,
                    "start_beat": start_beat,
                    "message": f"Sub_Bass note MIDI {pitch} is below floor MIDI {sub_min_midi} (C#1).",
                }
            )

        if pc not in allowed_pcs:
            valid_passing = False
            if dur <= max_passing_beats + 1e-6 and 0 < i < len(indexed) - 1:
                _, prev_pitch, prev_start, prev_dur = indexed[i - 1]
                _, next_pitch, next_start, _ = indexed[i + 1]
                prev_end = prev_start + prev_dur
                note_end = start_beat + dur
                step_from_prev = abs(pitch - prev_pitch)
                step_to_next = abs(next_pitch - pitch)
                contiguous_prev = (
                    start_beat >= prev_start - 1e-6
                    and start_beat <= prev_end + max_passing_beats + 1e-6
                )
                contiguous_next = (
                    next_start >= start_beat - 1e-6
                    and next_start <= note_end + max_passing_beats + 1e-6
                )
                if (
                    (prev_pitch % 12) in allowed_pcs
                    and (next_pitch % 12) in allowed_pcs
                    and 1 <= step_from_prev <= 2
                    and 1 <= step_to_next <= 2
                    and contiguous_prev
                    and contiguous_next
                ):
                    valid_passing = True

            if not valid_passing:
                violations.append(
                    {
                        "kind": "out_of_scale",
                        "note_index": orig_idx,
                        "midi": pitch,
                        "start_beat": start_beat,
                        "message": f"Note MIDI {pitch} (pc={pc}) is outside {parsed.code} {resolved_scale}.",
                    }
                )

    for i in range(len(indexed)):
        a_idx, a_pitch, a_start, a_dur = indexed[i]
        a_end = a_start + a_dur
        for j in range(i + 1, len(indexed)):
            b_idx, b_pitch, b_start, b_dur = indexed[j]
            if b_start >= a_end - 1e-6:
                break
            b_end = b_start + b_dur
            overlap = min(a_end, b_end) - b_start
            if overlap <= 1e-6:
                continue
            same_start = abs(b_start - a_start) <= 1e-6

            if is_sub_bass:
                if same_start or overlap > max_legato_overlap_beats + 1e-6:
                    violations.append(
                        {
                            "kind": "sub_bass_polyphony",
                            "note_index": b_idx,
                            "other_note_index": a_idx,
                            "midi": b_pitch,
                            "start_beat": b_start,
                            "message": (
                                f"Sub_Bass must be monophonic (simultaneous MIDI {a_pitch} and {b_pitch} at beat {b_start})."
                                if same_start
                                else f"Sub_Bass overlap ({overlap:.3f} beats) exceeds 1/16-bar legato glide limit ({max_legato_overlap_beats} beats)."
                            ),
                        }
                    )
                continue

            if (
                a_pitch < LOW_REGISTER_OCTAVE_THRESHOLD_MIDI
                and b_pitch < LOW_REGISTER_OCTAVE_THRESHOLD_MIDI
                and abs(a_pitch - b_pitch) < 12
            ):
                violations.append(
                    {
                        "kind": "low_register_interval",
                        "note_index": b_idx,
                        "other_note_index": a_idx,
                        "midi": b_pitch,
                        "start_beat": b_start,
                        "message": f"Simultaneous notes MIDI {a_pitch} and {b_pitch} below E2 (MIDI {LOW_REGISTER_OCTAVE_THRESHOLD_MIDI}) must be at least an octave apart.",
                    }
                )

    if violations:
        return rule_violation(
            "hard.midi_scale",
            {
                "track": track,
                "camelot": parsed.code,
                "scale": resolved_scale,
                "violations": violations,
            },
            violations[0]["message"],
        )

    return {
        "ok": True,
        "track": track,
        "camelot": parsed.code,
        "scale": resolved_scale,
        "violations": [],
    }


def check_phrase_boundary(
    bar: int,
    offset_ms: float = 0.0,
    section_start_bar: int = 1,
    tolerance_ms: float = 15.0,
    bar_multiple: int = 4,
) -> dict[str, Any]:
    """Validate `hard.phrase_boundary`: bar index from section start is multiple of 4 within ±15 ms."""
    rel_bar = bar - section_start_bar
    if rel_bar % bar_multiple != 0:
        return rule_violation(
            "hard.phrase_boundary",
            {
                "bar": bar,
                "section_start_bar": section_start_bar,
                "bar_multiple": bar_multiple,
                "offset_ms": offset_ms,
            },
            f"Entry at bar {bar} is not on a {bar_multiple}-bar phrase boundary from bar {section_start_bar}.",
        )
    if abs(offset_ms) > tolerance_ms + 1e-6:
        return rule_violation(
            "hard.phrase_boundary",
            {"bar": bar, "offset_ms": offset_ms, "tolerance_ms": tolerance_ms},
            f"Downbeat alignment offset {offset_ms:.1f} ms exceeds ±{tolerance_ms:.0f} ms tolerance.",
        )
    return {
        "ok": True,
        "bar": bar,
        "offset_ms": offset_ms,
    }


def _has_qualifying_hpf(item: Mapping[str, Any], min_hz: float, min_slope: float) -> bool:
    hpf_enabled = item.get("hpf_enabled", item.get("hpf_hz") is not None)
    if not hpf_enabled:
        return False
    hpf_hz = float(item.get("hpf_hz") or 0.0)
    hpf_slope = float(item.get("hpf_slope_db_oct") or 24.0)
    return hpf_hz >= min_hz - 1e-6 and hpf_slope >= min_slope - 1e-6


def _bass_source_label(item: Mapping[str, Any], hpf_hz: float, hpf_slope: float) -> str | None:
    if item.get("muted", False):
        return None
    track = str(item.get("track", ""))
    bus = str(item.get("bus", ""))
    kind = str(item.get("kind", "")).lower()

    if track in DRUMS_BUS_TRACKS or bus == "DRUMS_BUS" or kind == "drum":
        return None

    # All BASS_BUS layers (Sub_Bass, Mid_Bass, Mid_Bass_2, Mid_Bass_3) count as ONE source.
    if track in BASS_BUS_TRACKS or bus == "BASS_BUS":
        return "BASS_BUS"

    # Borrowed bass stems or full-mix slices carry bass unless HPF >= 150 Hz @ >= 24 dB/oct.
    carries_bass = bool(item.get("carries_bass", False)) or kind in {
        "bass",
        "drop",
        "full",
        "mix_move",
        "sound",
        "hook",
        "other",
    } or bus == "BORROWED_BUS" or track == "Borrowed_Full"

    if not carries_bass:
        return None
    if _has_qualifying_hpf(item, hpf_hz, hpf_slope):
        return None
    return str(item.get("source_id") or track or bus or "borrowed_source")


def _sweep_overlap_violations(
    spans: Sequence[tuple[float, float, str]],
    window_bars: float,
) -> tuple[float, float, list[str]] | None:
    """Return first (start_bar, end_bar, sorted_sources) where >=2 distinct sources overlap > window_bars."""
    if len(spans) < 2:
        return None
    points = sorted({s for s, _, _ in spans} | {e for _, e, _ in spans})
    overlap_start: float | None = None
    overlap_sources: set[str] = set()

    for idx in range(len(points) - 1):
        seg_a = points[idx]
        seg_b = points[idx + 1]
        if seg_b <= seg_a + 1e-9:
            continue
        mid = 0.5 * (seg_a + seg_b)
        active = {src for s, e, src in spans if s <= mid < e}
        if len(active) >= 2:
            if overlap_start is None:
                overlap_start = seg_a
                overlap_sources = set(active)
            else:
                overlap_sources |= active
            if (seg_b - overlap_start) > window_bars + 1e-6:
                return overlap_start, seg_b, sorted(overlap_sources)
        else:
            overlap_start = None
            overlap_sources = set()
    return None


def check_single_bass(
    items: Sequence[Mapping[str, Any]],
    window_bars: float = 2.0,
    hpf_hz: float = 150.0,
    hpf_slope_db_oct: float = 24.0,
) -> dict[str, Any]:
    """Validate `hard.single_bass` (§8.3): <= 1 bass source in windows > 2 bars.

    `Sub_Bass`, `Mid_Bass`, `Mid_Bass_2`, and `Mid_Bass_3` on `BASS_BUS` collapse into one source.
    Borrowed bass/full-mix slices with HPF >= 150 Hz @ >= 24 dB/oct are exempt.
    """
    spans: list[tuple[float, float, str]] = []
    for item in items:
        label = _bass_source_label(item, hpf_hz, hpf_slope_db_oct)
        if label is None:
            continue
        start_bar = float(item["start_bar"])
        end_bar = float(item["end_bar"])
        if end_bar > start_bar:
            spans.append((start_bar, end_bar, label))

    violation = _sweep_overlap_violations(spans, window_bars)
    if violation is not None:
        start_b, end_b, sources = violation
        non_bus = [s for s in sources if s != "BASS_BUS"]
        target_hint = non_bus[0] if non_bus else sources[-1]
        return rule_violation(
            "hard.single_bass",
            {"bars": [round(start_b, 2), round(end_b, 2)], "sources": sources},
            f"Mute one source or add HPF >= {int(hpf_hz)} Hz ({int(hpf_slope_db_oct)} dB/oct) to {target_hint}.",
        )

    return {"ok": True, "active_bass_sources": sorted({src for _, _, src in spans})}


def check_single_lead_vocal(
    items: Sequence[Mapping[str, Any]],
    window_bars: float = 2.0,
) -> dict[str, Any]:
    """Validate `hard.single_lead_vocal` (§8.3): <= 1 lead vocal in windows > 2 bars (`Vocal_Chop_Owned` exempt)."""
    spans: list[tuple[float, float, str]] = []
    for idx, item in enumerate(items):
        if item.get("muted", False):
            continue
        track = str(item.get("track", ""))
        kind = str(item.get("kind", "")).lower()
        if track == "Vocal_Chop_Owned" or kind == "vocal_chop":
            continue
        is_lead_vocal = (
            track == "Lead_Vocal_Stem"
            or kind == "vocal"
            or bool(item.get("has_vocals", False))
        )
        if not is_lead_vocal:
            continue
        start_bar = float(item["start_bar"])
        end_bar = float(item["end_bar"])
        if end_bar > start_bar:
            source_id = str(item.get("source_id") or f"{track or 'vocal'}_{idx}")
            spans.append((start_bar, end_bar, source_id))

    violation = _sweep_overlap_violations(spans, window_bars)
    if violation is not None:
        start_b, end_b, sources = violation
        return rule_violation(
            "hard.single_lead_vocal",
            {"bars": [round(start_b, 2), round(end_b, 2)], "sources": sources},
            f"Mute or trim overlapping lead vocals ({', '.join(sources)}) so at most one plays beyond {int(window_bars)} bars.",
        )

    return {"ok": True}


def check_owned_element_originality(owned: Mapping[str, Any] | None) -> dict[str, Any]:
    """Validate `hard.owned_element_originality`: requires commercial_clear + curator attestation."""
    if owned is None:
        return {"ok": True}
    commercial = str(owned.get("commercial_track", "unknown"))
    attested_by = str(owned.get("originality_attested_by") or "").strip()
    if commercial != "commercial_clear" or not attested_by:
        return rule_violation(
            "hard.owned_element_originality",
            {
                "owned_element_version_id": owned.get("owned_element_version_id"),
                "commercial_track": commercial,
                "originality_attested_by": attested_by or None,
            },
            "Owned element must have commercial_track='commercial_clear' and curator originality_attested_by.",
        )
    return {"ok": True}


def check_gear2_clear_only(
    gear: int,
    assets: Iterable[Mapping[str, Any]],
) -> dict[str, Any]:
    """Validate `hard.gear2_clear_only`: every asset in Gear 2 must be `commercial_clear`."""
    if int(gear) != 2:
        return {"ok": True}
    unclear = [
        {
            "library_asset_id": a.get("library_asset_id"),
            "commercial_track": a.get("commercial_track", "unknown"),
        }
        for a in assets
        if str(a.get("commercial_track", "unknown")) != "commercial_clear"
    ]
    if unclear:
        return rule_violation(
            "hard.gear2_clear_only",
            {"gear": 2, "unclear_assets": unclear},
            "Gear 2 makes may use only commercial_clear assets (refusing gear2_unclear_asset).",
            error_code="gear2_unclear_asset",
        )
    return {"ok": True}


def check_project_state(state: Mapping[str, Any]) -> dict[str, Any]:
    """Run all applicable §8.3 checks on a live REAPER project/plan state snapshot."""
    warnings: list[str] = []

    if "gear" in state and "assets" in state:
        res = check_gear2_clear_only(int(state["gear"]), state["assets"])
        if not res["ok"]:
            return res

    if "owned" in state and state["owned"] is not None:
        res = check_owned_element_originality(state["owned"])
        if not res["ok"]:
            return res

    target_bpm = state.get("bpm")
    target_camelot = state.get("camelot")
    scale = state.get("scale")

    for entry in state.get("phrase_entries", ()):
        res = check_phrase_boundary(
            bar=int(entry["bar"]),
            offset_ms=float(entry.get("offset_ms", 0.0)),
            section_start_bar=int(entry.get("section_start_bar", 1)),
            tolerance_ms=float(entry.get("tolerance_ms", 15.0)),
        )
        if not res["ok"]:
            return res

    for item in state.get("items", ()):
        if item.get("muted", False):
            continue
        if target_bpm is not None and item.get("stem_bpm"):
            res = check_tempo_ratio(
                stem_bpm=float(item["stem_bpm"]),
                target_bpm=float(target_bpm),
                soft_max_stretch_pct=float(state.get("soft_max_stretch_pct", DEFAULT_SOFT_MAX_STRETCH_PCT)),
            )
            if not res["ok"]:
                return res
            warnings.extend(res.get("soft_warnings", []))

        if target_camelot is not None and item.get("camelot"):
            role = str(item.get("stem_role") or item.get("role") or "borrowed")
            if role != "drum" or int(item.get("pitch_shift", 0)) != 0:
                res = check_pitch_shift(
                    target_camelot=str(target_camelot),
                    stem_camelot=str(item["camelot"]),
                    pitch_shift_b=int(item.get("pitch_shift", 0)),
                    stem_role=role,
                )
                if not res["ok"]:
                    return res
                warnings.extend(res.get("soft_warnings", []))

    if "items" in state:
        res = check_single_bass(state["items"])
        if not res["ok"]:
            return res
        res = check_single_lead_vocal(state["items"])
        if not res["ok"]:
            return res

    for midi_block in state.get("midi_tracks", ()):
        res = check_midi_scale(
            notes=midi_block.get("notes", ()),
            camelot=str(midi_block.get("camelot") or target_camelot),
            scale=midi_block.get("scale") or scale,
            track=midi_block.get("track"),
            sub_min_midi=int(midi_block.get("sub_min_midi", SUB_BASS_MIN_MIDI)),
        )
        if not res["ok"]:
            return res

    return {
        "ok": True,
        "warnings": sorted(set(warnings)),
    }


def main(argv: list[str] | None = None) -> int:
    """CLI entrypoint for `wfdj-theory-check` (exit 0 ok, 1 rule_violation, 2 usage error)."""
    parser = argparse.ArgumentParser(
        prog="wfdj-theory-check",
        description="Deterministic WFDJ §8.3 music theory rule checker.",
    )
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_cam = sub.add_parser("camelot", help="Check Camelot compatibility & pitch shift.")
    p_cam.add_argument("--a", required=True)
    p_cam.add_argument("--b", required=True)
    p_cam.add_argument("--pitch-shift-b", type=int, default=0)
    p_cam.add_argument("--role", default="borrowed")

    p_lift = sub.add_parser("energy-lift", help="Check drop-boundary energy lift modulation.")
    p_lift.add_argument("--from", dest="from_cam", required=True)
    p_lift.add_argument("--to", dest="to_cam", required=True)
    p_lift.add_argument("--not-at-drop", action="store_true")

    p_tmp = sub.add_parser("tempo", help="Check tempo ratio and stretch ceiling.")
    p_tmp.add_argument("--stem-bpm", type=float, required=True)
    p_tmp.add_argument("--target-bpm", type=float, required=True)
    p_tmp.add_argument("--soft-max", type=float, default=DEFAULT_SOFT_MAX_STRETCH_PCT)

    p_midi = sub.add_parser("midi", help="Check MIDI notes against genre scale & Sub_Bass rules.")
    p_midi.add_argument("--camelot", required=True)
    p_midi.add_argument("--scale", default=None)
    p_midi.add_argument("--track", default=None)
    p_midi.add_argument("--notes-json", required=True, help="JSON array or path to JSON file.")

    p_proj = sub.add_parser("project", help="Check full project JSON state snapshot.")
    p_proj.add_argument("--state", required=True, help="Path to project state JSON or '-' for stdin.")

    try:
        args = parser.parse_args(argv)
    except SystemExit as exc:
        return int(exc.code) if isinstance(exc.code, int) else 2

    try:
        if args.cmd == "camelot":
            res = check_pitch_shift(args.a, args.b, args.pitch_shift_b, args.role)
        elif args.cmd == "energy-lift":
            res = check_energy_lift(args.from_cam, args.to_cam, at_drop_boundary=not args.not_at_drop)
        elif args.cmd == "tempo":
            res = check_tempo_ratio(args.stem_bpm, args.target_bpm, args.soft_max)
        elif args.cmd == "midi":
            raw = Path(args.notes_json).read_text(encoding="utf-8") if Path(args.notes_json).is_file() else args.notes_json
            res = check_midi_scale(json.loads(raw), args.camelot, args.scale, args.track)
        elif args.cmd == "project":
            raw = sys.stdin.read() if args.state == "-" else Path(args.state).read_text(encoding="utf-8")
            res = check_project_state(json.loads(raw))
        else:
            return 2
    except Exception as exc:
        print(json.dumps({"ok": False, "error": "invalid_input", "detail": str(exc)}), file=sys.stderr)
        return 2

    print(json.dumps(res))
    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
