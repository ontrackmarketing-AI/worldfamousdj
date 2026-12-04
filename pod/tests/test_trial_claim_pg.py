"""Runs only against an explicitly supplied disposable migrated PostgreSQL DB."""
import json
import os
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import psycopg
import pytest
from psycopg.rows import dict_row

from wfdj_pod.config import load_pod_config
from wfdj_pod.db import PostgresPodDatabase
from wfdj_pod.worker import PodWorker

URL = os.environ.get("TEST_TRIAL_DATABASE_URL")


@pytest.mark.skipif(not URL, reason="disposable trial database not configured")
def test_trial_claim_fences_unrelated_missing_mismatched_and_replayed_jobs(tmp_path: Path):
    digest = "3d9a56da7ada30bc51a9033d7f39d529c2b5eeb16da24be08ec52948cae0d1e5"
    uri = f"r2://fixture/{uuid.uuid4()}.wav"
    approval = uuid.uuid4().hex * 2
    with psycopg.connect(URL, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute("INSERT INTO songs(title,master_uri,master_sha256,master_source) VALUES ('trial claim fixture',%s,%s,'own_recording') RETURNING id", (uri,digest))
            song = str(cur.fetchone()["id"])
            cur.execute("INSERT INTO source_events(source_kind,actor_type,actor_id,song_id,payload) VALUES ('slack_file','curator','U_TEST',%s,%s::jsonb) RETURNING id", (song,json.dumps({"file_id":"fixture"})))
            source = str(cur.fetchone()["id"])
            cur.execute("INSERT INTO media_objects(uri,sha256,bytes,kind,owner_table,owner_id,uploaded_by) VALUES (%s,%s,1,'master','songs',%s,'fixture')", (uri,digest,song))
            cur.execute("""INSERT INTO jobs(job_type,run_on,status,priority,created_at)
                VALUES ('deconstruct_track','runpod','pending',50,now()-interval '2 hours'),
                       ('deconstruct_track','runpod','pending',50,now()-interval '1 hour') RETURNING id""")
            old, target = [str(row["id"]) for row in cur.fetchall()]
            cur.execute("UPDATE jobs SET payload=%s::jsonb WHERE id=%s", (json.dumps({"song_id":song,"master_uri":uri,"master_sha256":digest}),target))
            cur.execute("""INSERT INTO gpu_sessions(status,trial_target_job_id,trial_master_sha256,trial_source_event_id,trial_approval_ref_sha256,trial_image_ref,trial_image_bytes,trial_disk_gb,trial_disk_hourly_usd,trial_scope_verified_at,hard_cap_minutes,hard_cap_at)
                VALUES ('starting',%s,%s,%s,%s,'ghcr.io/ontrackmarketing-ai/wfdj-pro6000-qwen-dsh@sha256:' || repeat('b',64),42780704256,60,0.01,now(),30,now()+interval '30 minutes') RETURNING id""", (target,digest,source,approval))
            session = str(cur.fetchone()["id"])
        conn.commit()

    def database():
        db = PostgresPodDatabase(URL, tmp_path / "heartbeat")
        db._connect = lambda: psycopg.connect(URL, row_factory=dict_row, options="-c role=wfdj_music")
        return db

    db = database()
    config = load_pod_config({"WFDJ_STUB": "1", "WFDJ_SESSION_ID": session,
                              "WFDJ_TRIAL_JOB_ID": old, "STUDIO_ROOT": str(tmp_path),
                              "WFDJ_DRAIN_FILE": str(tmp_path / "drain")})
    # Exercise the worker entry point with a mismatched target; no job handler
    # may run even though the older unrelated job is pending and eligible.
    assert PodWorker(config, database(), None).run_once() is False
    with db._connect() as conn, conn.cursor() as cur, pytest.raises(psycopg.errors.InsufficientPrivilege):
        cur.execute("UPDATE gpu_sessions SET trial_target_job_id=NULL WHERE id=%s", (session,))
    with db._connect() as conn, conn.cursor() as cur, pytest.raises(psycopg.errors.InsufficientPrivilege):
        cur.execute("SELECT * FROM source_events")
    with db._connect() as conn, conn.cursor() as cur:
        cur.execute("SELECT public.trial_job_authorized(%s,%s) AS allowed", (session,target))
        assert cur.fetchone()["allowed"] is True
    with psycopg.connect(URL) as conn:
        conn.execute("UPDATE gpu_sessions SET trial_scope_verified_at=NULL WHERE id=%s", (session,))
    assert db.claim_next_job("trial", session, 120, trial_target_job_id=target) is None
    with psycopg.connect(URL) as conn:
        conn.execute("UPDATE gpu_sessions SET trial_scope_verified_at=now() WHERE id=%s", (session,))
    assert db.claim_next_job("trial", session, 120, trial_target_job_id=None) is None
    assert db.claim_next_job("trial", session, 120, trial_target_job_id=old) is None
    assert db.claim_next_job("trial", session, 120, allow_deconstruct=False, trial_target_job_id=target) is None
    with psycopg.connect(URL) as conn:
        conn.execute("UPDATE songs SET master_source='other' WHERE id=%s", (song,))
    assert db.claim_next_job("trial", session, 120, trial_target_job_id=target) is None
    with psycopg.connect(URL) as conn:
        conn.execute("UPDATE songs SET master_source='own_recording' WHERE id=%s", (song,))
        conn.execute("UPDATE jobs SET payload=jsonb_set(payload,'{master_sha256}',to_jsonb('0'::text)) WHERE id=%s", (target,))
    assert db.claim_next_job("trial", session, 120, trial_target_job_id=target) is None
    with psycopg.connect(URL) as conn:
        conn.execute("UPDATE jobs SET payload=jsonb_set(payload,'{master_sha256}',to_jsonb(%s::text)) WHERE id=%s", (digest,target))
    with psycopg.connect(URL) as conn:
        conn.execute("UPDATE gpu_sessions SET hard_cap_at=started_at-interval '1 second' WHERE id=%s", (session,))
    assert db.claim_next_job("trial", session, 120, trial_target_job_id=target) is None
    with psycopg.connect(URL) as conn:
        conn.execute("UPDATE gpu_sessions SET hard_cap_at=started_at+interval '30 minutes' WHERE id=%s", (session,))
    # The five-minute shutdown margin rejects even a valid target before the hard cap.
    with psycopg.connect(URL) as conn:
        conn.execute("UPDATE gpu_sessions SET hard_cap_at=now()+interval '4 minutes' WHERE id=%s", (session,))
    assert db.claim_next_job("late-worker", session, 120, trial_target_job_id=target) is None
    with psycopg.connect(URL) as conn:
        conn.execute("UPDATE gpu_sessions SET hard_cap_at=started_at+interval '30 minutes' WHERE id=%s", (session,))
    with ThreadPoolExecutor(max_workers=2) as pool:
        claims = list(pool.map(lambda worker: database().claim_next_job(worker, session, 120,
                              trial_target_job_id=target), ("trial-a", "trial-b")))
    assert [str(job["id"]) for job in claims if job] == [target]
    with psycopg.connect(URL, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT status, attempts FROM jobs WHERE id=%s", (old,))
            assert cur.fetchone() == {"status": "pending", "attempts": 0}
            cur.execute("UPDATE jobs SET status='pending' WHERE id=%s", (target,))
            cur.execute("SELECT hard_cap_minutes, hard_cap_at <= started_at + interval '30 minutes' AS bounded FROM gpu_sessions WHERE id=%s", (session,))
            assert cur.fetchone() == {"hard_cap_minutes": 30, "bounded": True}
        conn.commit()
    assert db.claim_next_job("trial", session, 120, trial_target_job_id=target) is None
    with psycopg.connect(URL, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute("UPDATE gpu_sessions SET status='off' WHERE id=%s", (session,))
        conn.commit()
        with pytest.raises(psycopg.errors.UniqueViolation):
            conn.execute("""INSERT INTO gpu_sessions(status,trial_target_job_id,trial_master_sha256,trial_source_event_id,trial_approval_ref_sha256,trial_image_ref,trial_image_bytes,trial_disk_gb,trial_disk_hourly_usd,trial_scope_verified_at,hard_cap_minutes,hard_cap_at)
              VALUES ('starting',%s,%s,%s,%s,'ghcr.io/ontrackmarketing-ai/wfdj-pro6000-qwen-dsh@sha256:' || repeat('b',64),42780704256,60,0.01,now(),30,now()+interval '30 minutes')""", (target,digest,source,approval))
        conn.rollback()
        other = str(conn.execute("""INSERT INTO jobs(job_type,run_on,status,payload)
          VALUES ('deconstruct_track','runpod','pending',%s::jsonb) RETURNING id""",
          (json.dumps({"song_id":song,"master_uri":uri,"master_sha256":digest}),)).fetchone()["id"])
        conn.commit()
        with pytest.raises(psycopg.errors.UniqueViolation):
            conn.execute("""INSERT INTO gpu_sessions(status,trial_target_job_id,trial_master_sha256,trial_source_event_id,trial_approval_ref_sha256,trial_image_ref,trial_image_bytes,trial_disk_gb,trial_disk_hourly_usd,trial_scope_verified_at,hard_cap_minutes,hard_cap_at)
              VALUES ('starting',%s,%s,%s,%s,'ghcr.io/ontrackmarketing-ai/wfdj-pro6000-qwen-dsh@sha256:' || repeat('b',64),42780704256,60,0.01,now(),30,now()+interval '30 minutes')""", (other,digest,source,approval))
        conn.rollback()
        with conn.cursor() as cur:
            cur.execute("INSERT INTO gpu_sessions(status) VALUES ('starting') RETURNING id")
            ordinary = str(cur.fetchone()["id"])
        conn.commit()
    assert db.claim_next_job("normal", ordinary, 120, trial_target_job_id=target) is None
    assert str(db.claim_next_job("normal", ordinary, 120)["id"]) == old
    with psycopg.connect(URL) as conn:
        conn.execute("UPDATE gpu_sessions SET status='off' WHERE id=%s", (ordinary,))
        conn.execute("UPDATE songs SET deleted_at=now() WHERE id=%s", (song,))
