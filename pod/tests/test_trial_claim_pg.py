"""Runs only against an explicitly supplied disposable migrated PostgreSQL DB."""
import os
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
    with psycopg.connect(URL, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute("""INSERT INTO jobs(job_type,run_on,status,priority,created_at)
                VALUES ('deconstruct_track','runpod','pending',50,now()-interval '2 hours'),
                       ('deconstruct_track','runpod','pending',50,now()-interval '1 hour') RETURNING id""")
            old, target = [str(row["id"]) for row in cur.fetchall()]
            cur.execute("""INSERT INTO gpu_sessions(status,trial_target_job_id,hard_cap_minutes,hard_cap_at)
                VALUES ('starting',%s,30,now()+interval '30 minutes') RETURNING id""", (target,))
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
    assert db.claim_next_job("trial", session, 120, trial_target_job_id=None) is None
    assert db.claim_next_job("trial", session, 120, trial_target_job_id=old) is None
    assert db.claim_next_job("trial", session, 120, allow_deconstruct=False, trial_target_job_id=target) is None
    with psycopg.connect(URL) as conn:
        conn.execute("UPDATE gpu_sessions SET hard_cap_at=started_at-interval '1 second' WHERE id=%s", (session,))
    assert db.claim_next_job("trial", session, 120, trial_target_job_id=target) is None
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
            conn.execute("""INSERT INTO gpu_sessions(status,trial_target_job_id,hard_cap_minutes,hard_cap_at)
              VALUES ('starting',%s,30,now()+interval '30 minutes')""", (target,))
        conn.rollback()
        with conn.cursor() as cur:
            cur.execute("INSERT INTO gpu_sessions(status) VALUES ('starting') RETURNING id")
            ordinary = str(cur.fetchone()["id"])
        conn.commit()
    assert db.claim_next_job("normal", ordinary, 120, trial_target_job_id=target) is None
    assert str(db.claim_next_job("normal", ordinary, 120)["id"]) == old
    with psycopg.connect(URL) as conn:
        conn.execute("UPDATE gpu_sessions SET status='off' WHERE id=%s", (ordinary,))
