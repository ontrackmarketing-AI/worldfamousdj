from __future__ import annotations

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

import pytest

from wfdj_pod.config import load_pod_config
from wfdj_pod.db import InMemoryPodDatabase
from wfdj_pod.mastering import MasteringResult
from wfdj_pod.media import ChecksumMismatchError, HttpPresignedMediaClient, sha256_bytes
from wfdj_pod.worker import PodWorker, StubAgentHarness

GEN_ID = "22222222-2222-4222-8222-222222222222"
MIME = {
    "project.rpp": "text/plain",
    "premaster.wav": "audio/wav",
    "club.wav": "audio/wav",
    "stream.wav": "audio/wav",
    "qa.json": "application/json",
    "critic.json": "application/json",
}


def test_generation_requires_verified_outputs_before_publication(tmp_path: Path, monkeypatch):
    uploaded: dict[str, bytes] = {}
    broken = {"qa.json"}

    class FixtureServer(BaseHTTPRequestHandler):
        def do_PUT(self):
            filename = self.path.removeprefix("/")
            if self.headers["Content-Type"] != MIME[filename]:
                self.send_error(403)
                return
            uploaded[filename] = self.rfile.read(int(self.headers["Content-Length"]))
            self.send_response(200)
            self.end_headers()

        def do_GET(self):
            filename = self.path.removeprefix("/")
            data = uploaded.get(filename)
            if data is None:
                self.send_error(404)
                return
            self.send_response(200)
            self.end_headers()
            self.wfile.write(data[:-1] if filename in broken else data)

    with ThreadingHTTPServer(("127.0.0.1", 0), FixtureServer) as server:
        serving = Thread(target=server.serve_forever, daemon=True)
        serving.start()
        media = HttpPresignedMediaClient()
        try:
            base = f"http://127.0.0.1:{server.server_port}"
            cfg = load_pod_config({"WFDJ_STUB": "1", "STUDIO_ROOT": str(tmp_path)})
            db = InMemoryPodDatabase(heartbeat_file=tmp_path / "heartbeat")
            wav = tmp_path / "sample.wav"
            wav.write_bytes(b"fixture-wave-bytes" * 3)
            harness = StubAgentHarness(sample_wav=wav)
            worker = PodWorker(cfg, db, media, harness=harness)
            monkeypatch.setattr("wfdj_pod.worker.build_audio_critic_report", lambda **_: {"suggestions": []})
            monkeypatch.setattr("wfdj_pod.worker.master_premaster", lambda **_: MasteringResult(wav, wav, wav, -8, 1))
            monkeypatch.setattr("wfdj_pod.worker.run_audio_qa", lambda **_: {
                "passed": True, "commercial_track": "research_only", "master": {"stream": {"duration_sec": 30.476}},
            })

            plan = {
                "gear": 1,
                "target": {"bpm": 126, "camelot": "8A", "bars": 16, "template_rpp": "BassHouse_126.rpp"},
                "upload_urls": {name: f"{base}/{name}" for name in MIME},
            }
            job_id = "11111111-1111-4111-8111-111111111111"
            job = {"id": job_id, "payload": {"generation_id": GEN_ID, "plan": plan}}
            db.jobs[job_id] = {"status": "running", "claimed_by": cfg.worker_id}

            with pytest.raises(RuntimeError, match="lacks upload and verification capabilities"):
                worker._handle_music_make(job)
            assert harness.turns_called == []

            plan["output_artifacts"] = {
                name: {"uri": f"r2://fixture/media/generations/{GEN_ID}/{name}", "verify_url": f"{base}/{name}"}
                for name in MIME
            }
            with pytest.raises(ChecksumMismatchError, match="qa.json"):
                worker._handle_music_make(job)
            assert db.jobs[job_id]["status"] == "running"
            assert db.media_objects == {}

            broken.clear()
            worker._handle_music_make(job)
            assert db.jobs[job_id]["status"] == "succeeded"
            assert db.generations[GEN_ID]["status"] == "succeeded"
            assert db.generations[GEN_ID]["duration_ms"] == 30_476
            assert set(uploaded) == set(MIME)
            assert json.loads(uploaded["qa.json"])["passed"] is True
            assert json.loads(uploaded["critic.json"])["suggestions"] == []
            for name, content in uploaded.items():
                row = db.media_objects[plan["output_artifacts"][name]["uri"]]
                assert (row["sha256"], row["bytes"]) == (sha256_bytes(content), len(content))
        finally:
            media.close()
            server.shutdown()
            serving.join(timeout=2)
