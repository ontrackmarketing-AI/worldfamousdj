"""Dedicated trials start the worker without generation services."""
from unittest.mock import Mock

from wfdj_pod.config import load_pod_config
from wfdj_pod.worker import PodWorker


def test_trial_startup_skips_generation_services(tmp_path, monkeypatch):
    config = load_pod_config({
        "WFDJ_STUB": "1", "WFDJ_TRIAL_JOB_ID": "11111111-1111-4111-8111-111111111111",
        "STUDIO_ROOT": str(tmp_path),
    })
    db = Mock()
    harness = Mock()
    monkeypatch.setattr("wfdj_pod.worker.warmup_and_benchmark_vllm", Mock(side_effect=AssertionError("vLLM started")))
    result = PodWorker(config, db, None, harness=harness).startup()
    assert result["tok_per_sec"] is None
    assert result["reaper_ready"] is False
    db.set_vllm_ready.assert_not_called()
    harness.check_reaper_ready.assert_not_called()
    assert db.record_service_heartbeat.call_args.args[1]["deconstruction_only"] is True
