"""Comprehensive Wave 5a test suite: DAW7 Theory Parity (all 41 fixtures), Audio QA, Audio Critic,
Bass-Music Drop Detection, Key Detection, Media SHA-256, and Pod Worker Guards.

Run with:
    python -m unittest discover -s pod/tests -p "test_theory_and_qa.py" -v
"""

from __future__ import annotations

import json
import math
import struct
import sys
import tempfile
import unittest
import wave
from pathlib import Path

# Ensure pod/ is on sys.path when invoked from repo root
REPO_ROOT = Path(__file__).resolve().parents[2]
POD_ROOT = REPO_ROOT / "pod"
if str(POD_ROOT) not in sys.path:
    sys.path.insert(0, str(POD_ROOT))

import jsonschema

from wfdj_pod.audio_qa import build_audio_critic_report, measure_master_metrics, run_audio_qa
from wfdj_pod.config import load_pod_config
from wfdj_pod.db import InMemoryPodDatabase
from wfdj_pod.deconstruct import (
    DeconstructStageRunner,
    SectionEnvelope,
    detect_drops,
    resolve_tempo_sanity,
    run_deconstruct_job,
    snap_asset_bounds,
)
from wfdj_pod.keydetect import detect_key
from wfdj_pod.media import ChecksumMismatchError, StubMediaTransferClient, sha256_bytes
from wfdj_pod.theory import (
    check_energy_lift,
    check_gear2_clear_only,
    check_midi_scale,
    check_owned_element_originality,
    check_phrase_boundary,
    check_pitch_shift,
    check_single_bass,
    check_single_lead_vocal,
    check_tempo_ratio,
    main as theory_cli_main,
)
from wfdj_pod.worker import PodWorker, StubAgentHarness, prune_studio_scratch

CONTRACTS_DIR = REPO_ROOT / "contracts"
THEORY_FIXTURE_PATH = CONTRACTS_DIR / "fixtures" / "theory-parity.json"
QA_SCHEMA_PATH = CONTRACTS_DIR / "qa-report.schema.json"
CRITIC_SCHEMA_PATH = CONTRACTS_DIR / "audio-critic.schema.json"


def _write_stereo_wav(
    path: Path,
    left: list[float],
    right: list[float],
    sr: int = 44100,
) -> Path:
    """Write 16-bit PCM stereo WAV from float samples in [-1.0, 1.0]."""
    assert len(left) == len(right)
    path.parent.mkdir(parents=True, exist_ok=True)
    buf = bytearray(len(left) * 4)
    for i, (lv, rv) in enumerate(zip(left, right, strict=True)):
        li = max(-32768, min(32767, int(round(lv * 32767.0))))
        ri = max(-32768, min(32767, int(round(rv * 32767.0))))
        struct.pack_into("<hh", buf, i * 4, li, ri)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(bytes(buf))
    return path


def _make_pulsed_club_signal(
    duration_sec: float,
    bpm: float = 120.0,
    sr: int = 44100,
    target_lufs: float = -7.5,
    peak_ceiling: float = 0.85,
    sub_phase_invert: bool = False,
    silence_gap: tuple[float, float] | None = None,
    inject_clip_samples: int = 0,
) -> tuple[list[float], list[float]]:
    """Synthesize a clean dynamic bass-music groove calibrated to target LUFS with realistic PSR >= 5 dB.

    Generates a 60 Hz mono sub + 1 kHz pulsed mid-bass envelope modulated at beat rate so transient
    peaks sit ~5–7 dB above short-term loudness (realistic club master dynamics).
    """
    n = int(round(duration_sec * sr))
    beat_sec = 60.0 / bpm
    raw_l = [0.0] * n
    raw_r = [0.0] * n

    w_sub = 2.0 * math.pi * 60.0 / sr
    w_mid = 2.0 * math.pi * 1000.0 / sr
    w_hi = 2.0 * math.pi * 2400.0 / sr

    for i in range(n):
        t = i / float(sr)
        if silence_gap is not None and silence_gap[0] <= t < silence_gap[1]:
            continue
        phase_in_beat = (t % beat_sec) / beat_sec
        # Sharp transient attack + punchy decay envelope (gives ~6.5 dB crest/PSR)
        env = 1.0 if phase_in_beat < 0.08 else (0.35 * math.exp(-3.0 * (phase_in_beat - 0.08)) + 0.18)
        sub = 0.55 * math.sin(w_sub * i) * (0.45 + 0.55 * env)
        mid = 0.35 * math.sin(w_mid * i) * env
        hi = 0.15 * math.sin(w_hi * i) * env

        raw_l[i] = sub + mid + hi
        raw_r[i] = (-sub if sub_phase_invert else sub) + mid + hi

    # Calibrate RMS/LUFS precisely via one-pass scaling
    # Estimate K-weighted loudness quickly by checking mid/hi+sub energy and scaling to target_lufs
    ms = sum(a * a + b * b for a, b in zip(raw_l, raw_r, strict=True)) / max(n, 1)
    cur_lufs_est = -0.691 + 10.0 * math.log10(max(ms, 1e-12))
    gain = 10.0 ** ((target_lufs - cur_lufs_est) / 20.0)
    left = [max(-peak_ceiling, min(peak_ceiling, x * gain)) for x in raw_l]
    right = [max(-peak_ceiling, min(peak_ceiling, x * gain)) for x in raw_r]

    if inject_clip_samples > 0 and n > 200:
        for k in range(inject_clip_samples):
            left[100 + k] = 1.0
            right[100 + k] = 1.0

    return left, right


def _calibrate_wav_to_lufs(
    path: Path,
    left: list[float],
    right: list[float],
    target_lufs: float,
    peak_ceiling: float = 0.88,
    sr: int = 44100,
) -> Path:
    """Write WAV, measure exact BS.1770 LUFS-I, and apply exact delta gain so LUFS hits target ±0.1."""
    _write_stereo_wav(path, left, right, sr=sr)
    metrics = measure_master_metrics(path, bpm=120.0, bars=4)
    delta_db = target_lufs - metrics["lufs_i"]
    gain = 10.0 ** (delta_db / 20.0)
    adj_l = [max(-peak_ceiling, min(peak_ceiling, x * gain)) for x in left]
    adj_r = [max(-peak_ceiling, min(peak_ceiling, x * gain)) for x in right]
    return _write_stereo_wav(path, adj_l, adj_r, sr=sr)


def _make_sine_wav(
    path: Path,
    freq_hz: float,
    duration_sec: float,
    amp: float = 0.3,
    sr: int = 44100,
    phase_invert_right: bool = False,
) -> Path:
    n = int(round(duration_sec * sr))
    w = 2.0 * math.pi * freq_hz / sr
    left = [amp * math.sin(w * i) for i in range(n)]
    right = [(-v if phase_invert_right else v) for v in left]
    return _write_stereo_wav(path, left, right, sr=sr)


class TestTheoryParityFixtures(unittest.TestCase):
    """100% pass verification across all 41 cross-language DAW7 fixtures in theory-parity.json."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.fixtures = json.loads(THEORY_FIXTURE_PATH.read_text(encoding="utf-8"))

    def test_fixture_count_is_41(self) -> None:
        total = (
            len(self.fixtures["camelot_cases"])
            + len(self.fixtures["energy_lift_cases"])
            + len(self.fixtures["tempo_cases"])
            + len(self.fixtures["midi_scale_cases"])
        )
        self.assertEqual(total, 41)

    def test_all_camelot_cases(self) -> None:
        for case in self.fixtures["camelot_cases"]:
            with self.subTest(case_id=case["id"]):
                inp = case["input"]
                exp = case["expected"]
                res = check_pitch_shift(
                    target_camelot=inp["a"],
                    stem_camelot=inp["b"],
                    pitch_shift_b=inp.get("pitch_shift_b", 0),
                    stem_role=inp.get("stem_role", "borrowed"),
                )
                self.assertEqual(res["ok"], exp["ok"], f"{case['id']}: {res}")
                if "effective_b" in exp:
                    self.assertEqual(res.get("effective_b"), exp["effective_b"])
                if "rule" in exp:
                    self.assertEqual(res.get("rule"), exp["rule"])
                if "soft_warnings" in exp:
                    self.assertEqual(res.get("soft_warnings"), exp["soft_warnings"])

    def test_all_energy_lift_cases(self) -> None:
        for case in self.fixtures["energy_lift_cases"]:
            with self.subTest(case_id=case["id"]):
                inp = case["input"]
                exp = case["expected"]
                res = check_energy_lift(
                    from_camelot=inp["from_camelot"],
                    to_camelot=inp["to_camelot"],
                    at_drop_boundary=inp["at_drop_boundary"],
                )
                self.assertEqual(res["ok"], exp["ok"], f"{case['id']}: {res}")
                if "semitones" in exp:
                    self.assertEqual(res.get("semitones"), exp["semitones"])
                if "rule" in exp:
                    self.assertEqual(res.get("rule"), exp["rule"])

    def test_all_tempo_cases(self) -> None:
        for case in self.fixtures["tempo_cases"]:
            with self.subTest(case_id=case["id"]):
                inp = case["input"]
                exp = case["expected"]
                res = check_tempo_ratio(
                    stem_bpm=inp["stem_bpm"],
                    target_bpm=inp["target_bpm"],
                    soft_max_stretch_pct=inp.get("soft_max_stretch_pct", 12),
                )
                self.assertEqual(res["ok"], exp["ok"], f"{case['id']}: {res}")
                if "ratio" in exp:
                    self.assertEqual(res.get("ratio"), exp["ratio"])
                if "stretch_pct" in exp:
                    self.assertAlmostEqual(res["stretch_pct"], exp["stretch_pct"], places=2)
                if "chop_required" in exp:
                    self.assertEqual(res["chop_required"], exp["chop_required"])
                    self.assertEqual(res["needs_chop"], exp["chop_required"])
                if "soft_warnings" in exp:
                    self.assertEqual(res["soft_warnings"], exp["soft_warnings"])
                if "rule" in exp:
                    self.assertEqual(res.get("rule"), exp["rule"])

    def test_all_midi_scale_cases(self) -> None:
        for case in self.fixtures["midi_scale_cases"]:
            with self.subTest(case_id=case["id"]):
                inp = case["input"]
                exp = case["expected"]
                res = check_midi_scale(
                    notes=inp["notes"],
                    camelot=inp["camelot"],
                    scale=inp.get("scale"),
                    track=inp.get("track"),
                )
                self.assertEqual(res["ok"], exp["ok"], f"{case['id']}: {res}")
                if "rule" in exp:
                    self.assertEqual(res.get("rule"), exp["rule"])

    def test_project_level_rules_and_cli_exit_codes(self) -> None:
        # hard.single_bass: Sub_Bass + Mid_Bass_2 + Mid_Bass_3 collapse to BASS_BUS; Kick excluded
        ok_bass = check_single_bass(
            [
                {"track": "Sub_Bass", "start_bar": 9, "end_bar": 17},
                {"track": "Mid_Bass_2", "start_bar": 9, "end_bar": 17},
                {"track": "Mid_Bass_3", "start_bar": 9, "end_bar": 17},
                {"track": "Kick", "bus": "DRUMS_BUS", "start_bar": 9, "end_bar": 17},
                {
                    "track": "Borrowed_Full",
                    "bus": "BORROWED_BUS",
                    "kind": "drop",
                    "start_bar": 9,
                    "end_bar": 17,
                    "hpf_enabled": True,
                    "hpf_hz": 150,
                    "hpf_slope_db_oct": 24,
                },
            ]
        )
        self.assertTrue(ok_bass["ok"])

        bad_bass = check_single_bass(
            [
                {"track": "Sub_Bass", "start_bar": 9, "end_bar": 17},
                {
                    "track": "Borrowed_Full",
                    "source_id": "borrowed_drop_slice",
                    "kind": "drop",
                    "start_bar": 9,
                    "end_bar": 13,
                    "hpf_enabled": False,
                },
            ]
        )
        self.assertFalse(bad_bass["ok"])
        self.assertEqual(bad_bass["error"], "rule_violation")
        self.assertEqual(bad_bass["rule"], "hard.single_bass")

        # hard.single_lead_vocal: Vocal_Chop_Owned coexists, two lead vocals fail
        self.assertTrue(
            check_single_lead_vocal(
                [
                    {"track": "Lead_Vocal_Stem", "start_bar": 1, "end_bar": 9},
                    {"track": "Vocal_Chop_Owned", "start_bar": 1, "end_bar": 9},
                ]
            )["ok"]
        )
        bad_vox = check_single_lead_vocal(
            [
                {"track": "Lead_Vocal_Stem", "start_bar": 1, "end_bar": 9},
                {"track": "Borrowed_Full", "has_vocals": True, "start_bar": 1, "end_bar": 5},
            ]
        )
        self.assertFalse(bad_vox["ok"])
        self.assertEqual(bad_vox["rule"], "hard.single_lead_vocal")

        # hard.phrase_boundary
        self.assertTrue(check_phrase_boundary(bar=9, offset_ms=12.0)["ok"])
        self.assertFalse(check_phrase_boundary(bar=3, offset_ms=0.0)["ok"])
        self.assertFalse(check_phrase_boundary(bar=9, offset_ms=19.5)["ok"])

        # hard.owned_element_originality & hard.gear2_clear_only
        self.assertTrue(
            check_owned_element_originality(
                {"commercial_track": "commercial_clear", "originality_attested_by": "U_BRYSON"}
            )["ok"]
        )
        self.assertFalse(
            check_owned_element_originality(
                {"commercial_track": "commercial_clear", "originality_attested_by": None}
            )["ok"]
        )
        self.assertFalse(
            check_gear2_clear_only(
                2, [{"library_asset_id": "a1", "commercial_track": "research_only"}]
            )["ok"]
        )

        # CLI exit codes: 0 pass, 1 violation
        self.assertEqual(theory_cli_main(["camelot", "--a", "8A", "--b", "9A"]), 0)
        self.assertEqual(theory_cli_main(["camelot", "--a", "8A", "--b", "10A"]), 1)


class TestAudioQAAndCritic(unittest.TestCase):
    """Passing and failing synthetic WAV fixtures for EVERY wfdj-audio-qa check + Audio Critic."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.qa_schema = json.loads(QA_SCHEMA_PATH.read_text(encoding="utf-8"))
        cls.critic_schema = json.loads(CRITIC_SCHEMA_PATH.read_text(encoding="utf-8"))
        cls.tmp_obj = tempfile.TemporaryDirectory()
        cls.tmp = Path(cls.tmp_obj.name)

        # 4 bars at 120 BPM = 8.0 seconds exact (fast to generate & test, >= 3 s short-term window)
        cls.bpm = 120.0
        cls.bars = 4
        cls.dur = 8.0

        raw_club_l, raw_club_r = _make_pulsed_club_signal(cls.dur, bpm=cls.bpm, target_lufs=-7.5, peak_ceiling=0.86)
        cls.clean_club = _calibrate_wav_to_lufs(cls.tmp / "clean_club.wav", raw_club_l, raw_club_r, target_lufs=-7.5, peak_ceiling=0.88)

        raw_stream_l, raw_stream_r = _make_pulsed_club_signal(cls.dur, bpm=cls.bpm, target_lufs=-14.0, peak_ceiling=0.70)
        cls.clean_stream = _calibrate_wav_to_lufs(cls.tmp / "clean_stream.wav", raw_stream_l, raw_stream_r, target_lufs=-14.0, peak_ceiling=0.85)

        # Bus stems for single-bass and active-track checks
        cls.bass_bus_wav = _make_sine_wav(cls.tmp / "BASS_BUS.wav", 65.0, cls.dur, amp=0.30)
        cls.drums_bus_wav = _make_sine_wav(cls.tmp / "DRUMS_BUS.wav", 60.0, cls.dur, amp=0.45)  # Strong kick < 150 Hz!
        cls.synth_clean_wav = _make_sine_wav(cls.tmp / "SYNTH_CLEAN.wav", 880.0, cls.dur, amp=0.20)
        cls.synth_muddy_sub_wav = _make_sine_wav(cls.tmp / "SYNTH_SUB.wav", 70.0, cls.dur, amp=0.28)
        cls.silent_track_wav = _make_sine_wav(cls.tmp / "SILENT_VST.wav", 440.0, cls.dur, amp=0.0005)  # ~-69 dBFS

    @classmethod
    def tearDownClass(cls) -> None:
        cls.tmp_obj.cleanup()

    def test_clean_pass_and_drums_bus_excluded_from_single_bass(self) -> None:
        """Clean masters + strong DRUMS_BUS 60 Hz kick MUST pass and conform to qa-report.schema.json."""
        lead_vox_muted = self.tmp / "lead_vox_solo_clean.wav"
        borrowed_muted = self.tmp / "borrowed_solo_clean.wav"
        # First 4.0 s silent (-inf), remaining 4.0 s active -> >= 3.0 s clean owned solo window
        n = int(self.dur * 44100)
        half = n // 2
        vox_sig = [0.0] * half + [0.2 * math.sin(2 * math.pi * 1500 * i / 44100) for i in range(n - half)]
        _write_stereo_wav(lead_vox_muted, vox_sig, vox_sig)
        _write_stereo_wav(borrowed_muted, [0.0] * n, [0.0] * n)

        report = run_audio_qa(
            club_wav=self.clean_club,
            stream_wav=self.clean_stream,
            bpm=self.bpm,
            bars=self.bars,
            template_rpp="BassHouse_126.rpp",
            lane="L1",
            active_track_stems={"Sub_Bass": self.bass_bus_wav, "Lead_Hook": self.synth_clean_wav},
            bus_stems={
                "BASS_BUS": self.bass_bus_wav,
                "DRUMS_BUS": self.drums_bus_wav,  # 60 Hz kick MUST be excluded!
                "SYNTH_INST_BUS": self.synth_clean_wav,
            },
            gear=1,
            elements_commercial_tracks=["research_only", "commercial_clear"],
            planned_owned_solo_ms=(0, 3800),
            lead_vocal_stem=lead_vox_muted,
            borrowed_bus_stem=borrowed_muted,
        )
        jsonschema.validate(instance=report, schema=self.qa_schema)
        self.assertTrue(report["passed"], f"Expected clean pass, got failures={report['failures']}, master={report['master']}")
        self.assertEqual(report["single_bass_violations"], [])
        self.assertTrue(report["owned_solo"]["ok"])
        self.assertGreaterEqual(report["owned_solo"]["measured_sec"], 3.0)
        self.assertEqual(report["commercial_track"], "research_only")

    def test_single_bass_fails_on_synth_inst_bus_sub(self) -> None:
        report = run_audio_qa(
            club_wav=self.clean_club,
            stream_wav=self.clean_stream,
            bpm=self.bpm,
            bars=self.bars,
            template_rpp="BassHouse_126.rpp",
            bus_stems={
                "BASS_BUS": self.bass_bus_wav,
                "DRUMS_BUS": self.drums_bus_wav,
                "SYNTH_INST_BUS": self.synth_muddy_sub_wav,
            },
            gear=1,
            elements_commercial_tracks=["research_only"],
        )
        jsonschema.validate(instance=report, schema=self.qa_schema)
        self.assertFalse(report["passed"])
        self.assertIn("single_bass_audio", report["failures"])
        self.assertTrue(any(v["bus_or_track"] == "SYNTH_INST_BUS" for v in report["single_bass_violations"]))
        self.assertFalse(any(v["bus_or_track"] == "DRUMS_BUS" for v in report["single_bass_violations"]))

    def test_lufs_out_of_range_fails(self) -> None:
        quiet_l, quiet_r = _make_pulsed_club_signal(self.dur, bpm=self.bpm, target_lufs=-18.0, peak_ceiling=0.6)
        quiet_club = _calibrate_wav_to_lufs(self.tmp / "quiet_club.wav", quiet_l, quiet_r, target_lufs=-18.0, peak_ceiling=0.8)
        report = run_audio_qa(
            club_wav=quiet_club,
            stream_wav=self.clean_stream,
            bpm=self.bpm,
            bars=self.bars,
            template_rpp="BassHouse_126.rpp",
            elements_commercial_tracks=["research_only"],
        )
        self.assertFalse(report["passed"])
        self.assertIn("club_lufs_out_of_range", report["failures"])

    def test_3_sample_clip_fails_and_true_peak_fails(self) -> None:
        clip_l, clip_r = _make_pulsed_club_signal(self.dur, bpm=self.bpm, target_lufs=-7.5, peak_ceiling=0.85, inject_clip_samples=4)
        clip_wav = _write_stereo_wav(self.tmp / "clipped.wav", clip_l, clip_r)
        report = run_audio_qa(
            club_wav=clip_wav,
            stream_wav=self.clean_stream,
            bpm=self.bpm,
            bars=self.bars,
            template_rpp="BassHouse_126.rpp",
            elements_commercial_tracks=["research_only"],
        )
        jsonschema.validate(instance=report, schema=self.qa_schema)
        self.assertFalse(report["passed"])
        self.assertIn("club_clipping", report["failures"])
        self.assertIn("club_true_peak", report["failures"])
        self.assertGreaterEqual(report["master"]["club"]["clip_runs_3plus"], 1)

    def test_psr_hard_floor_crushed_square_wave_fails(self) -> None:
        # Constant amplitude 1 kHz square wave at amp=0.55 (~-5.2 dBFS peak, LUFS-S ~-2.9 -> PSR < 3.0 dB!)
        n = int(self.dur * 44100)
        sq = [0.55 if math.sin(2 * math.pi * 1000 * i / 44100) >= 0 else -0.55 for i in range(n)]
        crushed = _write_stereo_wav(self.tmp / "crushed.wav", sq, sq)
        report = run_audio_qa(
            club_wav=crushed,
            stream_wav=self.clean_stream,
            bpm=self.bpm,
            bars=self.bars,
            template_rpp="Dubstep_140.rpp",
            elements_commercial_tracks=["research_only"],
        )
        jsonschema.validate(instance=report, schema=self.qa_schema)
        self.assertFalse(report["passed"])
        self.assertIn("club_psr_hard_floor", report["failures"])
        self.assertLess(report["master"]["club"]["psr_db"], 3.0)

    def test_active_track_silent_fails(self) -> None:
        report = run_audio_qa(
            club_wav=self.clean_club,
            stream_wav=self.clean_stream,
            bpm=self.bpm,
            bars=self.bars,
            template_rpp="BassHouse_126.rpp",
            active_track_stems={"Sub_Bass": self.bass_bus_wav, "Mid_Bass_2": self.silent_track_wav},
            elements_commercial_tracks=["research_only"],
        )
        jsonschema.validate(instance=report, schema=self.qa_schema)
        self.assertFalse(report["passed"])
        self.assertIn("active_track_silent", report["failures"])
        self.assertEqual(report["active_track_silence_violations"][0]["track_name"], "Mid_Bass_2")

    def test_internal_silence_over_2s_fails(self) -> None:
        gap_l, gap_r = _make_pulsed_club_signal(self.dur, bpm=self.bpm, target_lufs=-7.5, silence_gap=(2.0, 4.6))
        gap_wav = _write_stereo_wav(self.tmp / "gap_club.wav", gap_l, gap_r)
        report = run_audio_qa(
            club_wav=gap_wav,
            stream_wav=self.clean_stream,
            bpm=self.bpm,
            bars=self.bars,
            template_rpp="BassHouse_126.rpp",
            elements_commercial_tracks=["research_only"],
        )
        jsonschema.validate(instance=report, schema=self.qa_schema)
        self.assertFalse(report["passed"])
        self.assertIn("club_internal_silence", report["failures"])
        self.assertGreater(report["master"]["club"]["max_silence_sec"], 2.0)

    def test_duration_mismatch_fails(self) -> None:
        short_l, short_r = _make_pulsed_club_signal(5.0, bpm=self.bpm, target_lufs=-7.5)
        short_wav = _write_stereo_wav(self.tmp / "short_club.wav", short_l, short_r)
        report = run_audio_qa(
            club_wav=short_wav,
            stream_wav=self.clean_stream,
            bpm=self.bpm,
            bars=self.bars,
            template_rpp="BassHouse_126.rpp",
            elements_commercial_tracks=["research_only"],
        )
        self.assertFalse(report["passed"])
        self.assertIn("club_duration_mismatch", report["failures"])

    def test_mono_sub_out_of_phase_fails(self) -> None:
        oop_l, oop_r = _make_pulsed_club_signal(self.dur, bpm=self.bpm, target_lufs=-7.5, sub_phase_invert=True)
        oop_wav = _write_stereo_wav(self.tmp / "oop_sub.wav", oop_l, oop_r)
        report = run_audio_qa(
            club_wav=oop_wav,
            stream_wav=self.clean_stream,
            bpm=self.bpm,
            bars=self.bars,
            template_rpp="BassHouse_126.rpp",
            elements_commercial_tracks=["research_only"],
        )
        jsonschema.validate(instance=report, schema=self.qa_schema)
        self.assertFalse(report["passed"])
        self.assertIn("club_mono_sub", report["failures"])
        self.assertGreater(report["master"]["club"]["mono_sub_delta_db"], 1.5)

    def test_owned_solo_bleed_is_soft_warning_not_hard_fail(self) -> None:
        bleeding_vox = _make_sine_wav(self.tmp / "bleeding_vox.wav", 1200.0, self.dur, amp=0.15)
        report = run_audio_qa(
            club_wav=self.clean_club,
            stream_wav=self.clean_stream,
            bpm=self.bpm,
            bars=self.bars,
            template_rpp="BassHouse_126.rpp",
            gear=1,
            elements_commercial_tracks=["research_only"],
            planned_owned_solo_ms=(0, 3800),
            lead_vocal_stem=bleeding_vox,
            borrowed_bus_stem=None,
        )
        jsonschema.validate(instance=report, schema=self.qa_schema)
        self.assertTrue(report["passed"])
        self.assertFalse(report["owned_solo"]["ok"])
        self.assertIn("owned_solo_short", report["warnings"])

    def test_gear2_commercial_track_enforcement(self) -> None:
        ok_g2 = run_audio_qa(
            club_wav=self.clean_club,
            stream_wav=self.clean_stream,
            bpm=self.bpm,
            bars=self.bars,
            gear=2,
            elements_commercial_tracks=["commercial_clear", "commercial_clear"],
        )
        self.assertTrue(ok_g2["passed"])
        self.assertEqual(ok_g2["commercial_track"], "commercial_clear")

        bad_g2 = run_audio_qa(
            club_wav=self.clean_club,
            stream_wav=self.clean_stream,
            bpm=self.bpm,
            bars=self.bars,
            gear=2,
            elements_commercial_tracks=["commercial_clear", "research_only"],
        )
        self.assertFalse(bad_g2["passed"])
        self.assertIn("gear2_unclear_asset", bad_g2["failures"])

    def test_build_audio_critic_report_matches_schema(self) -> None:
        vox_wav = _make_sine_wav(self.tmp / "critic_vox.wav", 2000.0, self.dur, amp=0.05)
        report = build_audio_critic_report(
            premaster_wav=self.clean_club,
            bpm=self.bpm,
            bars=self.bars,
            draft_attempt=1,
            active_track_stems={"Sub_Bass": self.bass_bus_wav, "Silent_Pad": self.silent_track_wav},
            lead_vocal_stem=vox_wav,
        )
        jsonschema.validate(instance=report, schema=self.critic_schema)
        self.assertEqual(report["draft_attempt"], 1)
        self.assertIsNotNone(report["vocal_drop_masking_1_4khz_db"])
        self.assertTrue(any(s["code"] == "silent_track" for s in report["suggestions"]))


class TestDeconstructDropsKeyAndWorker(unittest.TestCase):
    """Tests for detect_drops (standard + 140 BPM half-time fakeout), keydetect, media, & worker."""

    def test_detect_drops_standard_and_halftime_fakeout(self) -> None:
        boundaries = [
            # Standard bass-house drop: mix +5 dB, bass +8 dB
            SectionEnvelope(
                label="chorus",
                prev_label="break",
                start_ms=15238,
                end_ms=30476,
                before_mix_rms_db=-14.0,
                after_mix_rms_db=-9.0,
                before_bass_rms_db=-18.0,
                after_bass_rms_db=-10.0,
                before_sub120_rms_db=-20.0,
                after_sub120_rms_db=-11.0,
                before_kick_onset_density=0.5,
                after_kick_onset_density=2.0,
            ),
            # Loud-build fakeout dubstep/riddim drop at 140 BPM half-time:
            # mix rises only +1 dB, full bass +2 dB, BUT sub (<120 Hz) rises +10 dB AND kick density increases!
            SectionEnvelope(
                label="inst",
                prev_label="bridge",
                start_ms=41143,
                end_ms=68571,
                before_mix_rms_db=-8.5,
                after_mix_rms_db=-7.5,
                before_bass_rms_db=-12.0,
                after_bass_rms_db=-10.0,
                before_sub120_rms_db=-22.0,
                after_sub120_rms_db=-12.0,
                before_kick_onset_density=0.25,
                after_kick_onset_density=1.15,
            ),
            # Non-drop transition (verse -> bridge) ignored
            SectionEnvelope(
                label="bridge",
                prev_label="verse",
                start_ms=30476,
                end_ms=41143,
                before_mix_rms_db=-15.0,
                after_mix_rms_db=-8.0,
                before_bass_rms_db=-20.0,
                after_bass_rms_db=-10.0,
                before_sub120_rms_db=-25.0,
                after_sub120_rms_db=-10.0,
                before_kick_onset_density=0.2,
                after_kick_onset_density=2.0,
            ),
        ]
        drops = detect_drops(boundaries, bpm=140.0)
        self.assertEqual(len(drops), 2)
        self.assertEqual(drops[0]["source"], "drop_heuristic")
        self.assertEqual(drops[1]["metadata"]["trigger"], "sub_and_kick")
        self.assertTrue(drops[1]["metadata"]["half_time_normalized"])

        # Human drop overlap suppresses duplicate heuristic drop
        drops_filtered = detect_drops(boundaries, bpm=140.0, human_drop_windows_ms=[(15000, 31000)])
        self.assertEqual(len(drops_filtered), 1)
        self.assertEqual(drops_filtered[0]["start_ms"], 41143)

    def test_tempo_sanity_and_beat_snapping(self) -> None:
        bpm, alt, conf = resolve_tempo_sanity(70.0, 140.0, 150.0)
        self.assertEqual(bpm, 70.0)
        self.assertEqual(alt, 140.0)
        self.assertEqual(conf, 0.5)

        downbeats = [0, 1905, 3810, 5714, 7619]
        beats = [int(round(i * 476.19)) for i in range(20)]
        s, e, mode, bars = snap_asset_bounds(1980, 5600, beats, downbeats, 126.0)
        self.assertEqual((s, e, mode, bars), (1905, 5714, "downbeat", 2))

    def test_keydetect_a_minor_triad(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            wav_path = Path(td) / "aminor.wav"
            sr = 22050
            dur = 2.0
            n = int(sr * dur)
            # A3 (220 Hz) + C4 (261.63 Hz) + E4 (329.63 Hz) + A2 (110 Hz)
            sig = [
                0.25 * math.sin(2 * math.pi * 110.0 * i / sr)
                + 0.25 * math.sin(2 * math.pi * 220.0 * i / sr)
                + 0.20 * math.sin(2 * math.pi * 261.6256 * i / sr)
                + 0.20 * math.sin(2 * math.pi * 329.6276 * i / sr)
                for i in range(n)
            ]
            _write_stereo_wav(wav_path, sig, sig, sr=sr)
            res = detect_key(wav_path, genre_slug="bass-house")
            self.assertEqual(res["camelot"], "8A")
            self.assertEqual(res["musical_key"], "A minor")
            self.assertGreaterEqual(res["key_confidence"], 0.15)

    def test_config_validation_media_sha_and_worker_gear2_guard(self) -> None:
        with self.assertRaises(ValueError):
            load_pod_config({})  # Missing DATABASE_URL_MUSIC / VLLM_API_KEY / WFDJ_SESSION_ID

        cfg = load_pod_config({"WFDJ_STUB": "1"})
        self.assertTrue(cfg.stub_mode)
        self.assertEqual(cfg.redacted_dict()["vllm_api_key"], "")

        # Media SHA-256 verification
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            data = b"lossless-audio-payload"
            media = StubMediaTransferClient({"https://r2.test/master.wav": data})
            ok_dl = media.download_verified("https://r2.test/master.wav", td_path / "ok.wav", sha256_bytes(data))
            self.assertEqual(ok_dl.num_bytes, len(data))
            with self.assertRaises(ChecksumMismatchError):
                media.download_verified("https://r2.test/master.wav", td_path / "bad.wav", "0" * 64)

            # Worker Gear 2 non-clear refusal BEFORE any download
            db = InMemoryPodDatabase(heartbeat_file=td_path / "last_hb")
            job_id = "11111111-1111-4111-8111-111111111111"
            gen_id = "22222222-2222-4222-8222-222222222222"
            db.jobs[job_id] = {
                "id": job_id,
                "job_type": "music_make",
                "run_on": "runpod",
                "status": "pending",
                "priority": 50,
                "payload": {
                    "planning_session_id": "33333333-3333-4333-8333-333333333333",
                    "generation_id": gen_id,
                    "plan": {
                        "gear": 2,
                        "target": {"bpm": 126, "camelot": "8A", "bars": 16, "template_rpp": "BassHouse_126.rpp"},
                        "assets": [
                            {
                                "library_asset_id": "44444444-4444-4444-8444-444444444444",
                                "role": "borrowed",
                                "kind": "vocal",
                                "storage_uri": "r2://wfdj-media/media/slices/x.flac",
                                "commercial_track": "research_only",
                            }
                        ],
                    },
                },
            }
            stub_cfg = load_pod_config(
                {
                    "WFDJ_STUB": "1",
                    "STUDIO_ROOT": str(td_path / "studio"),
                    "WFDJ_HEARTBEAT_FILE": str(td_path / "last_hb"),
                }
            )
            worker = PodWorker(stub_cfg, db, media, harness=StubAgentHarness())
            startup = worker.startup()
            self.assertGreater(startup["tok_per_sec"], 0)
            self.assertTrue((td_path / "last_hb").is_file())
            self.assertTrue(worker.run_once())
            self.assertEqual(db.jobs[job_id]["status"], "failed")
            self.assertEqual(db.jobs[job_id]["fail_reason"], "gear2_unclear_asset")
            self.assertEqual(db.generations[gen_id]["status"], "failed")

            # Deconstruct stub end-to-end
            song_id = "55555555-5555-4555-8555-555555555555"
            asset_id = "66666666-6666-4666-8666-666666666666"
            dx_job_id = "77777777-7777-4777-8777-777777777777"
            wav_file = _make_sine_wav(td_path / "master_src.wav", 220.0, 2.0, amp=0.3)
            wav_bytes = wav_file.read_bytes()
            media.register_fixture("https://r2.test/song_master.wav", wav_bytes)
            db.songs[song_id] = {"id": song_id, "title": "Test", "hydration_status": "awaiting_deconstruct"}
            db.library_assets[asset_id] = {
                "id": asset_id,
                "song_id": song_id,
                "kind": "bass",
                "start_ms": 0,
                "end_ms": 2000,
                "active": True,
            }
            db.jobs[dx_job_id] = {
                "id": dx_job_id,
                "job_type": "deconstruct_track",
                "run_on": "runpod",
                "status": "pending",
                "priority": 100,
                "payload": {
                    "song_id": song_id,
                    "master_uri": "r2://wfdj-media/media/masters/s.wav",
                    "master_sha256": sha256_bytes(wav_bytes),
                    "master_download_url": "https://r2.test/song_master.wav",
                },
            }
            self.assertTrue(worker.run_once())
            self.assertEqual(db.jobs[dx_job_id]["status"], "succeeded")
            self.assertEqual(db.songs[song_id]["hydration_status"], "hydrated")
            self.assertTrue(db.library_assets[asset_id]["audio_ready"])
            # Bass asset receives companion inst_storage_uri (bass+other mixdown)
            self.assertIsNotNone(db.library_assets[asset_id]["inst_storage_uri"])

            # Prune scratch protects bridge/ and active session log dir
            (td_path / "studio" / "scratch" / "bridge").mkdir(parents=True, exist_ok=True)
            stats = prune_studio_scratch(td_path / "studio", stub_cfg.wfdj_session_id)
            self.assertGreaterEqual(stats["removed_entries"], 0)
            self.assertTrue((td_path / "studio" / "scratch" / "bridge").is_dir())


if __name__ == "__main__":
    unittest.main()
