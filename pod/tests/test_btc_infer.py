"""Deterministic BTC post-processing; no model inference is claimed here."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location(
    "wfdj_btc_infer", Path(__file__).parents[1] / "tools" / "btc_infer.py"
)
assert spec and spec.loader
btc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(btc)


def test_groups_model_softmax_without_claiming_calibration() -> None:
    result = btc.segments_from_frames(
        [0, 0, 1, 1], [0.8, 0.6, 0.3, 0.9], {0: "A:min", 1: "C:maj"}, 0.5, 1.75
    )
    assert result == [
        {"start_ms": 0, "end_ms": 1000, "chord_symbol": "A:min", "confidence": 0.7},
        {"start_ms": 1000, "end_ms": 1750, "chord_symbol": "C:maj", "confidence": 0.6},
    ]


def test_rejects_invalid_scores_and_missing_source(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="softmax"):
        btc.segments_from_frames([0], [float("nan")], {0: "N"}, 0.5, 0.5)
    with pytest.raises(RuntimeError, match="source checkout or"):
        btc.infer(tmp_path / "song.wav", tmp_path / "missing", tmp_path / "missing.pt")
