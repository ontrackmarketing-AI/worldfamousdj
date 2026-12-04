"""Dedicated trials start the worker without generation services."""
from threading import Event
from unittest.mock import Mock

import pytest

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


@pytest.mark.parametrize("stage_failure", [False, True])
def test_trial_renews_lease_without_advancing_stage(tmp_path, monkeypatch, stage_failure):
    job_id = "11111111-1111-4111-8111-111111111111"
    config = load_pod_config({
        "WFDJ_STUB": "1", "WFDJ_TRIAL_JOB_ID": job_id, "STUDIO_ROOT": str(tmp_path),
    })
    db = Mock()
    db.is_session_draining.return_value = False
    db.claim_next_job.return_value = {"id": job_id, "job_type": "deconstruct_track", "payload": {}}
    heartbeat = Event()
    db.heartbeat_job.side_effect = lambda **kwargs: heartbeat.set()

    def resolve_transfer(*args):
        assert heartbeat.wait(2), "Worker must renew its lease while waiting for signed transfer"
        return {}

    db.resolve_deconstruct_transfer.side_effect = resolve_transfer
    stage = Mock(side_effect=RuntimeError("failed separation") if stage_failure else None)
    monkeypatch.setattr("wfdj_pod.worker.run_deconstruct_job", stage)
    worker = PodWorker(config, db, None)
    start = worker._start_heartbeat_thread
    handles = []

    def start_fast(job_id, note_holder):
        stop, thread = start(job_id, note_holder, interval_sec=0.01)
        handles.append((stop, thread))
        return stop, thread

    monkeypatch.setattr(worker, "_start_heartbeat_thread", start_fast)
    assert worker.run_once()
    stage.assert_called_once()
    assert db.heartbeat_job.call_count > 0
    for call in db.heartbeat_job.call_args_list:
        assert call.kwargs["job_id"] == job_id
        assert call.kwargs["progress_note"] is None
        assert call.kwargs["bump_progress"] is False
    (stop, thread), = handles
    assert stop.is_set() and not thread.is_alive()
    assert db.complete_job_failed.call_count == int(stage_failure)
