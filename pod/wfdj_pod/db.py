"""Postgres helpers for the `wfdj_music` role on the pod (WFDJ-PRD.md v2.1 §5.4–§5.7, §10.3–§10.5).

Design invariants:
- Every DB call uses a short transaction; NEVER hold transactions open across HTTP/GPU calls.
- Respects all `wfdj_music` column-restricted UPDATE grants and RLS policies from migration 0018.
- Touches `/run/wfdj/last_neon_heartbeat` on every successful Neon heartbeat so Layer-4
  `wfdj-pod-guard.sh` stays armed when Neon or ttt-ci disappears.
- Provides `InMemoryPodDatabase` for offline tests (`WFDJ_STUB=1`).
"""

from __future__ import annotations

import json
import os
import secrets
import tempfile
import time
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Protocol


def touch_neon_heartbeat_file(heartbeat_file: Path, now_epoch: int | None = None) -> None:
    """Atomically write current UTC epoch seconds to /run/wfdj/last_neon_heartbeat."""
    ts = int(time.time()) if now_epoch is None else int(now_epoch)
    try:
        heartbeat_file.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=".heartbeat-", dir=heartbeat_file.parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as stream:
                stream.write(f"{ts}\n")
            os.replace(tmp, heartbeat_file)
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)
    except OSError:
        # In unprivileged local dev environments /run/wfdj may not be writable.
        pass


class PodDatabase(Protocol):
    """Database interface consumed by wfdj-pod-worker and deconstruct/make handlers."""

    def record_service_heartbeat(self, session_id: str, detail: dict[str, Any]) -> None: ...
    def set_vllm_ready(
        self,
        session_id: str,
        tok_per_sec: float,
        model: str,
        mtp_enabled: bool = True,
    ) -> None: ...
    def set_reaper_ready(self, session_id: str) -> None: ...
    def is_session_draining(self, session_id: str) -> bool: ...
    def claim_next_job(
        self,
        worker_id: str,
        session_id: str,
        lease_ttl_sec: int,
        allow_deconstruct: bool = True,
        allow_make: bool = True,
        trial_target_job_id: str | None = None,
    ) -> dict[str, Any] | None: ...
    def mark_job_running(
        self,
        job_id: str,
        worker_id: str,
        progress_note: str | None = None,
    ) -> None: ...
    def heartbeat_job(
        self,
        job_id: str,
        worker_id: str,
        session_id: str,
        lease_ttl_sec: int,
        progress_note: str | None = None,
        bump_progress: bool = True,
    ) -> None: ...
    def complete_job_succeeded(
        self,
        job_id: str,
        worker_id: str,
        session_id: str,
        result: dict[str, Any],
    ) -> None: ...
    def complete_job_failed(
        self,
        job_id: str,
        worker_id: str,
        fail_reason: str,
        error_message: str,
        retryable: bool = False,
        backoff_sec: int = 60,
    ) -> None: ...
    def return_job_on_drain(self, job_id: str, worker_id: str) -> None: ...
    def insert_ops_incident(
        self,
        severity: str,
        category: str,
        message: str,
        dedupe_key: str | None = None,
        gpu_session_id: str | None = None,
        job_id: str | None = None,
        detail: dict[str, Any] | None = None,
    ) -> None: ...
    def record_media_object(
        self,
        uri: str,
        sha256: str,
        num_bytes: int,
        kind: str,
        owner_table: str,
        owner_id: str | None,
        uploaded_by: str,
        metadata: dict[str, Any] | None = None,
        expires_days: int | None = None,
    ) -> None: ...
    def load_rules(self) -> dict[str, dict[str, Any]]: ...
    def load_song_with_assets(self, song_id: str) -> tuple[dict[str, Any], list[dict[str, Any]]]: ...
    def load_song_stems(self, song_id: str) -> dict[str, dict[str, Any]]: ...
    def write_deconstruct_outputs(
        self,
        song_id: str,
        job_id: str,
        worker_id: str,
        session_id: str,
        stems: list[dict[str, Any]],
        beatgrid: dict[str, Any] | None,
        sections: list[dict[str, Any]],
        chords: list[dict[str, Any]],
        lyrics: dict[str, Any] | None,
        asset_updates: list[dict[str, Any]],
        song_updates: dict[str, Any],
        media_rows: list[dict[str, Any]],
        job_result: dict[str, Any],
    ) -> None: ...
    def replace_clip_elements_atomic(
        self,
        generation_id: str,
        elements: list[dict[str, Any]],
    ) -> None: ...
    def update_generation_result(
        self,
        generation_id: str,
        status: str,
        fields: dict[str, Any],
    ) -> None: ...


class PostgresPodDatabase:
    """Production Postgres implementation using `psycopg` v3 under `wfdj_music` role."""

    def __init__(self, database_url: str, heartbeat_file: Path) -> None:
        self._dsn = database_url
        self._heartbeat_file = heartbeat_file
        self._active_attempt: int | None = None
        self._active_session: str | None = None

    def _connect(self):
        import psycopg
        from psycopg.rows import dict_row

        return psycopg.connect(self._dsn, row_factory=dict_row, autocommit=False)

    def record_service_heartbeat(self, session_id: str, detail: dict[str, Any]) -> None:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO service_heartbeats (service, at, detail)
                    VALUES ('wfdj-pod-worker', now(), %s::jsonb)
                    ON CONFLICT (service) DO UPDATE
                      SET at = now(),
                          detail = EXCLUDED.detail
                    """,
                    (json.dumps(detail),),
                )
                cur.execute(
                    """
                    UPDATE gpu_sessions
                       SET pod_heartbeat_at = now()
                     WHERE id = %s::uuid
                    """,
                    (session_id,),
                )
            conn.commit()
        touch_neon_heartbeat_file(self._heartbeat_file)

    def set_vllm_ready(
        self,
        session_id: str,
        tok_per_sec: float,
        model: str,
        mtp_enabled: bool = True,
    ) -> None:
        meta_patch = json.dumps(
            {
                "tok_per_sec": round(tok_per_sec, 2),
                "model": model,
                "mtp_enabled": mtp_enabled,
            }
        )
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE gpu_sessions
                       SET vllm_ready_at = COALESCE(vllm_ready_at, now()),
                           pod_heartbeat_at = now(),
                           meta = COALESCE(meta, '{}'::jsonb) || %s::jsonb
                     WHERE id = %s::uuid
                    """,
                    (meta_patch, session_id),
                )
            conn.commit()
        touch_neon_heartbeat_file(self._heartbeat_file)

    def set_reaper_ready(self, session_id: str) -> None:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE gpu_sessions
                       SET reaper_ready_at = COALESCE(reaper_ready_at, now()),
                           pod_heartbeat_at = now()
                     WHERE id = %s::uuid
                    """,
                    (session_id,),
                )
            conn.commit()
        touch_neon_heartbeat_file(self._heartbeat_file)

    def is_session_draining(self, session_id: str) -> bool:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT status FROM gpu_sessions WHERE id = %s::uuid",
                    (session_id,),
                )
                row = cur.fetchone()
            conn.commit()
        if row is None:
            return False
        return str(row["status"]) in {"draining", "stopping", "off", "failed"}

    def claim_next_job(
        self,
        worker_id: str,
        session_id: str,
        lease_ttl_sec: int,
        allow_deconstruct: bool = True,
        allow_make: bool = True,
        trial_target_job_id: str | None = None,
    ) -> dict[str, Any] | None:
        job_types = [kind for kind, allowed in (("music_make", allow_make), ("deconstruct_track", allow_deconstruct)) if allowed]
        if not job_types:
            return None
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    WITH candidate AS (
                      SELECT id
                        FROM jobs
                       WHERE run_on = 'runpod'
                         AND status = 'pending'
                         AND job_type = ANY(%s)
                         AND run_after <= now()
                         AND EXISTS (
                           SELECT 1 FROM gpu_sessions s
                            WHERE s.id = %s::uuid AND s.status IN ('starting', 'on')
                              AND (
                                (s.trial_target_job_id IS NULL AND %s::text IS NULL
                                  AND NOT EXISTS (SELECT 1 FROM gpu_sessions reserved
                                    WHERE reserved.trial_target_job_id = jobs.id))
                                OR (s.trial_target_job_id = jobs.id AND s.trial_target_job_id::text = %s::text
                                  AND s.stop_requested_at IS NULL AND s.hard_cap_at > now() + interval '5 minutes'
                                  AND s.trial_scope_verified_at IS NOT NULL
                                  AND public.trial_job_authorized(s.id, jobs.id)
                                  AND jobs.job_type = 'deconstruct_track' AND jobs.attempts = 0)
                              )
                         )
                       ORDER BY priority ASC, created_at ASC
                       FOR UPDATE SKIP LOCKED
                       LIMIT 1
                    )
                    UPDATE jobs j
                       SET status = 'claimed',
                           claimed_by = %s,
                           claimed_at = now(),
                           attempts = j.attempts + 1,
                           lease_expires_at = now() + make_interval(secs => %s),
                           heartbeat_at = now(),
                           progress_at = now(),
                           deadline_at = now() + make_interval(secs => max_runtime_sec(j.job_type)),
                           gpu_session_id = %s::uuid,
                           updated_at = now()
                      FROM candidate
                     WHERE j.id = candidate.id
                    RETURNING j.id::text, j.job_type, j.payload, j.attempts, j.max_attempts,
                              j.priority, j.actor_type::text, j.actor_id
                    """,
                    (job_types, session_id, trial_target_job_id, trial_target_job_id,
                     worker_id, lease_ttl_sec, session_id),
                )
                job = cur.fetchone()
                if job is not None:
                    cur.execute(
                        """
                        UPDATE gpu_sessions
                           SET last_activity_at = now(),
                               pod_heartbeat_at = now()
                         WHERE id = %s::uuid
                        """,
                        (session_id,),
                    )
            conn.commit()
        touch_neon_heartbeat_file(self._heartbeat_file)
        self._active_attempt = int(job["attempts"]) if job is not None else None
        self._active_session = session_id if job is not None else None
        return dict(job) if job is not None else None

    def mark_job_running(
        self,
        job_id: str,
        worker_id: str,
        progress_note: str | None = None,
    ) -> None:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE jobs
                       SET status = 'running',
                           heartbeat_at = now(),
                           progress_at = now(),
                           progress_note = COALESCE(%s, progress_note),
                           updated_at = now()
                     WHERE id = %s::uuid
                       AND claimed_by = %s
                       AND status = 'claimed' AND attempts = %s
                       AND gpu_session_id = %s::uuid AND lease_expires_at > now()
                    """,
                    (progress_note, job_id, worker_id, self._active_attempt, self._active_session),
                )
                if cur.rowcount != 1:
                    raise RuntimeError("Job lease no longer valid")
            conn.commit()

    def heartbeat_job(
        self,
        job_id: str,
        worker_id: str,
        session_id: str,
        lease_ttl_sec: int,
        progress_note: str | None = None,
        bump_progress: bool = True,
    ) -> None:
        with self._connect() as conn:
            with conn.cursor() as cur:
                if bump_progress:
                    cur.execute(
                        """
                        UPDATE jobs
                           SET lease_expires_at = now() + make_interval(secs => %s),
                               heartbeat_at = now(),
                               progress_at = now(),
                               progress_note = COALESCE(%s, progress_note),
                               updated_at = now()
                         WHERE id = %s::uuid
                           AND claimed_by = %s
                           AND status IN ('claimed', 'running')
                           AND gpu_session_id = %s::uuid
                           AND lease_expires_at > now()
                           AND attempts = %s
                        """,
                        (lease_ttl_sec, progress_note, job_id, worker_id, session_id, self._active_attempt),
                    )
                else:
                    cur.execute(
                        """
                        UPDATE jobs
                           SET lease_expires_at = now() + make_interval(secs => %s),
                               heartbeat_at = now(),
                               updated_at = now()
                         WHERE id = %s::uuid
                           AND claimed_by = %s
                           AND status IN ('claimed', 'running')
                           AND gpu_session_id = %s::uuid
                           AND lease_expires_at > now()
                           AND attempts = %s
                        """,
                        (lease_ttl_sec, job_id, worker_id, session_id, self._active_attempt),
                    )
                if cur.rowcount != 1:
                    raise RuntimeError("Job lease no longer valid")
                cur.execute(
                    """
                    UPDATE gpu_sessions
                       SET last_activity_at = now(),
                           pod_heartbeat_at = now()
                     WHERE id = %s::uuid
                    """,
                    (session_id,),
                )
            conn.commit()
        touch_neon_heartbeat_file(self._heartbeat_file)

    def complete_job_succeeded(
        self,
        job_id: str,
        worker_id: str,
        session_id: str,
        result: dict[str, Any],
    ) -> None:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE jobs
                       SET status = 'succeeded',
                           result = %s::jsonb,
                           finished_at = now(),
                           heartbeat_at = now(),
                           progress_at = now(),
                           updated_at = now()
                     WHERE id = %s::uuid
                       AND claimed_by = %s
                    """,
                    (json.dumps(result), job_id, worker_id),
                )
                cur.execute(
                    """
                    UPDATE gpu_sessions
                       SET last_activity_at = now(),
                           pod_heartbeat_at = now()
                     WHERE id = %s::uuid
                    """,
                    (session_id,),
                )
            conn.commit()
        touch_neon_heartbeat_file(self._heartbeat_file)

    def complete_job_failed(
        self,
        job_id: str,
        worker_id: str,
        fail_reason: str,
        error_message: str,
        retryable: bool = False,
        backoff_sec: int = 60,
    ) -> None:
        with self._connect() as conn:
            with conn.cursor() as cur:
                if retryable:
                    cur.execute(
                        """
                        UPDATE jobs
                           SET status = CASE WHEN attempts < max_attempts THEN 'pending'::job_status ELSE 'dead_letter'::job_status END,
                               run_after = CASE WHEN attempts < max_attempts THEN now() + make_interval(secs => %s) ELSE run_after END,
                               claimed_by = NULL,
                               lease_expires_at = NULL,
                               fail_reason = %s,
                               error_message = %s,
                               finished_at = CASE WHEN attempts < max_attempts THEN NULL ELSE now() END,
                               updated_at = now()
                         WHERE id = %s::uuid
                           AND claimed_by = %s
                           AND status IN ('claimed', 'running')
                           AND lease_expires_at > now()
                           AND attempts = %s
                        """,
                        (backoff_sec, fail_reason, error_message[:2000], job_id, worker_id, self._active_attempt),
                    )
                else:
                    cur.execute(
                        """
                        UPDATE jobs
                           SET status = 'failed',
                               fail_reason = %s,
                               error_message = %s,
                               finished_at = now(),
                               updated_at = now()
                         WHERE id = %s::uuid
                           AND claimed_by = %s
                           AND status IN ('claimed', 'running')
                           AND lease_expires_at > now()
                           AND attempts = %s
                        """,
                        (fail_reason, error_message[:2000], job_id, worker_id, self._active_attempt),
                    )
            conn.commit()

    def return_job_on_drain(self, job_id: str, worker_id: str) -> None:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE jobs
                       SET status = 'pending',
                           claimed_by = NULL,
                           lease_expires_at = NULL,
                           attempts = GREATEST(attempts - 1, 0),
                           fail_reason = 'drain',
                           progress_note = 'checkpointed_on_drain',
                           updated_at = now()
                     WHERE id = %s::uuid
                       AND claimed_by = %s
                    """,
                    (job_id, worker_id),
                )
            conn.commit()

    def insert_ops_incident(
        self,
        severity: str,
        category: str,
        message: str,
        dedupe_key: str | None = None,
        gpu_session_id: str | None = None,
        job_id: str | None = None,
        detail: dict[str, Any] | None = None,
    ) -> None:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO ops_incidents (
                      severity, category, message, dedupe_key, gpu_session_id, job_id, metadata
                    )
                    VALUES (%s, %s, %s, %s, %s::uuid, %s::uuid, %s::jsonb)
                    """,
                    (
                        severity,
                        category,
                        message[:2000],
                        dedupe_key,
                        gpu_session_id,
                        job_id,
                        json.dumps(detail or {}),
                    ),
                )
            conn.commit()

    def record_media_object(
        self,
        uri: str,
        sha256: str,
        num_bytes: int,
        kind: str,
        owner_table: str,
        owner_id: str | None,
        uploaded_by: str,
        metadata: dict[str, Any] | None = None,
        expires_days: int | None = None,
    ) -> None:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO media_objects (
                      uri, sha256, bytes, kind, owner_table, owner_id,
                      uploaded_by, metadata, expires_at
                    )
                    VALUES (
                      %s, %s, %s, %s, %s, %s::uuid, %s, %s::jsonb,
                      CASE WHEN %s IS NULL THEN NULL ELSE now() + make_interval(days => %s) END
                    )
                    ON CONFLICT (uri) DO NOTHING
                    """,
                    (
                        uri,
                        sha256,
                        num_bytes,
                        kind,
                        owner_table,
                        owner_id,
                        uploaded_by,
                        json.dumps(metadata or {}),
                        expires_days,
                        expires_days,
                    ),
                )
            conn.commit()

    def load_rules(self) -> dict[str, dict[str, Any]]:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT code, kind::text, payload FROM rules WHERE active = true AND deleted_at IS NULL"
                )
                rows = cur.fetchall()
            conn.commit()
        return {
            str(r["code"]): {"kind": r["kind"], "payload": dict(r["payload"] or {})}
            for r in rows
        }

    def resolve_deconstruct_transfer(
        self, job_id: str, worker_id: str, session_id: str, lease_ttl_sec: int
    ) -> dict[str, Any]:
        """Request fresh capabilities without exposing the nonce or URLs in the jobs table."""
        secret = secrets.token_hex(32)
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT public.request_deconstruct_transfer(%s::uuid, %s, %s::uuid, %s, %s) AS id",
                    (job_id, worker_id, session_id, self._active_attempt, secret),
                )
                request_id = cur.fetchone()["id"]
            conn.commit()
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            with self._connect() as conn:
                with conn.cursor() as cur:
                    cur.execute("SELECT public.read_deconstruct_transfer(%s::uuid, %s) AS response", (request_id, secret))
                    response = cur.fetchone()["response"]
                conn.commit()
            if response is not None:
                if response.get("error"):
                    raise RuntimeError("Deconstruction transfer request rejected")
                return dict(response)
            self.heartbeat_job(job_id, worker_id, session_id, lease_ttl_sec, progress_note="dx:transfer", bump_progress=False)
            time.sleep(1)
        raise RuntimeError("Timed out waiting for deconstruction transfer capabilities")

    def load_song_with_assets(self, song_id: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT s.id::text, s.title, s.artist, s.bpm, s.musical_key, s.camelot,
                           s.primary_genre_id::text, s.master_uri, s.master_sha256,
                           s.hydration_status::text, s.metadata,
                           gc.tempo_bpm_min, gc.tempo_bpm_max, g.slug AS genre_slug
                      FROM songs s
                      LEFT JOIN genres g ON g.id = s.primary_genre_id
                      LEFT JOIN LATERAL (
                        SELECT tempo_bpm_min, tempo_bpm_max
                          FROM genre_cards
                         WHERE genre_id = s.primary_genre_id
                         ORDER BY version DESC
                         LIMIT 1
                      ) gc ON true
                     WHERE s.id = %s::uuid
                    """,
                    (song_id,),
                )
                song = cur.fetchone()
                if song is None:
                    raise KeyError(f"Song not found: {song_id}")
                cur.execute(
                    """
                    SELECT la.id::text, la.kind::text, la.label, la.start_ms, la.end_ms, la.mix_setup,
                           la.storage_uri, la.inst_storage_uri, la.audio_ready,
                           la.song_highlight_id::text, la.actor_type::text, la.actor_id,
                           sh.label AS highlight_label, sh.start_ms AS highlight_start_ms,
                           sh.end_ms AS highlight_end_ms, sh.actor_type::text AS highlight_actor_type,
                           sh.actor_id AS highlight_actor_id
                      FROM library_assets la
                      LEFT JOIN song_highlights sh ON sh.id = la.song_highlight_id AND sh.song_id = la.song_id
                     WHERE la.song_id = %s::uuid
                       AND la.active = true
                     ORDER BY la.created_at ASC
                    """,
                    (song_id,),
                )
                assets = [dict(r) for r in cur.fetchall()]
            conn.commit()
        return dict(song), assets

    def load_song_stems(self, song_id: str) -> dict[str, dict[str, Any]]:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT stem_type, storage_uri, model_used, sample_rate, bit_depth, lufs, sha256
                      FROM song_stems
                     WHERE song_id = %s::uuid
                    """,
                    (song_id,),
                )
                rows = cur.fetchall()
            conn.commit()
        return {str(r["stem_type"]): dict(r) for r in rows}

    def write_deconstruct_outputs(
        self,
        song_id: str,
        job_id: str,
        worker_id: str,
        session_id: str,
        stems: list[dict[str, Any]],
        beatgrid: dict[str, Any] | None,
        sections: list[dict[str, Any]],
        chords: list[dict[str, Any]],
        lyrics: dict[str, Any] | None,
        asset_updates: list[dict[str, Any]],
        song_updates: dict[str, Any],
        media_rows: list[dict[str, Any]],
        job_result: dict[str, Any],
    ) -> None:
        """Atomic final transaction (§6.4, §8.2 step 11): writes outputs + hydration_status + job succeeded."""
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """SELECT id FROM jobs
                         WHERE id = %s::uuid AND job_type = 'deconstruct_track'
                           AND status = 'running' AND claimed_by = %s
                           AND gpu_session_id = %s::uuid AND lease_expires_at > now()
                           AND attempts = %s
                         FOR UPDATE""",
                    (job_id, worker_id, session_id, self._active_attempt),
                )
                if cur.fetchone() is None:
                    raise RuntimeError("Deconstruction lease no longer valid")

                for m in media_rows:
                    cur.execute(
                        """
                        INSERT INTO media_objects (
                          uri, sha256, bytes, kind, owner_table, owner_id, uploaded_by, metadata
                        )
                        VALUES (%s, %s, %s, %s, %s, %s::uuid, %s, %s::jsonb)
                        ON CONFLICT (uri) DO NOTHING
                        """,
                        (
                            m["uri"],
                            m["sha256"],
                            m["bytes"],
                            m["kind"],
                            m["owner_table"],
                            m.get("owner_id"),
                            m.get("uploaded_by", worker_id),
                            json.dumps(m.get("metadata", {})),
                        ),
                    )

                for st in stems:
                    cur.execute(
                        """
                        INSERT INTO song_stems (
                          song_id, stem_type, storage_uri, model_used, sample_rate, bit_depth, lufs, sha256
                        )
                        VALUES (%s::uuid, %s, %s, %s, %s, %s, %s, %s)
                        ON CONFLICT (song_id, stem_type) DO UPDATE
                          SET storage_uri = EXCLUDED.storage_uri,
                              model_used = EXCLUDED.model_used,
                              sample_rate = EXCLUDED.sample_rate,
                              bit_depth = EXCLUDED.bit_depth,
                              lufs = EXCLUDED.lufs,
                              sha256 = EXCLUDED.sha256
                        """,
                        (
                            song_id,
                            st["stem_type"],
                            st["storage_uri"],
                            st["model_used"],
                            st.get("sample_rate", 44100),
                            st.get("bit_depth", 24),
                            st.get("lufs"),
                            st["sha256"],
                        ),
                    )

                if beatgrid is not None:
                    cur.execute(
                        """
                        INSERT INTO song_beatgrids (
                          song_id, bpm, alt_bpm, beats_ms, downbeats_ms,
                          beat_positions, time_sig, analyzer_versions, updated_at
                        )
                        VALUES (%s::uuid, %s, %s, %s, %s, %s, %s, %s::jsonb, now())
                        ON CONFLICT (song_id) DO UPDATE
                          SET bpm = EXCLUDED.bpm,
                              alt_bpm = EXCLUDED.alt_bpm,
                              beats_ms = EXCLUDED.beats_ms,
                              downbeats_ms = EXCLUDED.downbeats_ms,
                              beat_positions = EXCLUDED.beat_positions,
                              time_sig = EXCLUDED.time_sig,
                              analyzer_versions = EXCLUDED.analyzer_versions,
                              updated_at = now()
                        """,
                        (
                            song_id,
                            beatgrid["bpm"],
                            beatgrid.get("alt_bpm"),
                            beatgrid["beats_ms"],
                            beatgrid["downbeats_ms"],
                            beatgrid["beat_positions"],
                            beatgrid.get("time_sig", "4/4"),
                            json.dumps(beatgrid.get("analyzer_versions", {})),
                        ),
                    )

                if beatgrid is not None:
                    cur.execute(
                        "DELETE FROM song_sections WHERE song_id = %s::uuid AND source IN ('allin1', 'drop_heuristic')",
                        (song_id,),
                    )
                    for sec in sections:
                        cur.execute(
                            """
                            INSERT INTO song_sections (song_id, label, start_ms, end_ms, confidence, source, metadata)
                            VALUES (%s::uuid, %s, %s, %s, %s, %s, %s::jsonb)
                            """,
                            (
                                song_id,
                                sec["label"],
                                sec["start_ms"],
                                sec["end_ms"],
                                sec.get("confidence", 0.7),
                                sec.get("source", "allin1"),
                                json.dumps(sec.get("metadata", {})),
                            ),
                        )

                # Serialize our managed human sections across concurrent jobs;
                # re-read active highlights inside the fenced commit transaction.
                cur.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", (f"wfdj:human-drop:{song_id}",))
                cur.execute(
                    "DELETE FROM song_sections WHERE song_id = %s::uuid AND source = 'human' AND metadata->>'origin' = 'song_highlight'",
                    (song_id,),
                )
                cur.execute(
                    """
                    INSERT INTO song_sections (song_id, label, start_ms, end_ms, confidence, source, metadata)
                    SELECT DISTINCT sh.song_id, 'drop', sh.start_ms, sh.end_ms, 1.0, 'human',
                           jsonb_build_object('origin', 'song_highlight', 'song_highlight_id', sh.id::text)
                      FROM song_highlights sh
                      JOIN library_assets la ON la.song_highlight_id = sh.id AND la.song_id = sh.song_id
                     WHERE sh.song_id = %s::uuid AND la.active = true AND la.kind = 'drop'
                       AND sh.label = 'drop' AND sh.actor_type IN ('curator', 'collaborator')
                       AND la.actor_type = sh.actor_type AND la.actor_id = sh.actor_id
                       AND sh.start_ms >= 0 AND sh.end_ms > sh.start_ms
                    """,
                    (song_id,),
                )
                cur.execute(
                    """
                    DELETE FROM song_sections automatic
                     WHERE automatic.song_id = %s::uuid AND automatic.source = 'drop_heuristic'
                       AND EXISTS (
                         SELECT 1 FROM song_sections human
                          WHERE human.song_id = automatic.song_id AND human.source = 'human'
                            AND human.label = 'drop' AND human.start_ms < automatic.end_ms
                            AND human.end_ms > automatic.start_ms
                       )
                    """,
                    (song_id,),
                )

                if chords:
                    cur.execute("DELETE FROM song_chords WHERE song_id = %s::uuid", (song_id,))
                    for ch in chords:
                        cur.execute(
                            """
                            INSERT INTO song_chords (song_id, start_ms, end_ms, chord_symbol, confidence)
                            VALUES (%s::uuid, %s, %s, %s, %s)
                            """,
                            (
                                song_id,
                                ch["start_ms"],
                                ch["end_ms"],
                                ch["chord_symbol"],
                                ch.get("confidence", 0.5),
                            ),
                        )

                if lyrics is not None:
                    cur.execute("DELETE FROM song_lyrics WHERE song_id = %s::uuid", (song_id,))
                    cur.execute(
                        """
                        INSERT INTO song_lyrics (song_id, language, full_text, words, confidence)
                        VALUES (%s::uuid, %s, %s, %s::jsonb, %s)
                        """,
                        (
                            song_id,
                            lyrics.get("language"),
                            lyrics.get("full_text", ""),
                            json.dumps(lyrics.get("words", [])),
                            lyrics.get("confidence", 0.5),
                        ),
                    )

                for upd in asset_updates:
                    cur.execute(
                        """
                        UPDATE library_assets
                           SET storage_uri = %s,
                               inst_storage_uri = %s,
                               snapped_start_ms = %s,
                               snapped_end_ms = %s,
                               bpm = %s,
                               camelot = %s,
                               bars = %s,
                               stem_type = %s,
                               mix_setup = COALESCE(mix_setup, '{}'::jsonb) || %s::jsonb,
                               audio_ready = true,
                               updated_at = now()
                         WHERE id = %s::uuid
                        """,
                        (
                            upd["storage_uri"],
                            upd.get("inst_storage_uri"),
                            upd["snapped_start_ms"],
                            upd["snapped_end_ms"],
                            upd.get("bpm"),
                            upd.get("camelot"),
                            upd.get("bars"),
                            upd.get("stem_type"),
                            json.dumps(upd.get("mix_setup_patch", {})),
                            upd["asset_id"],
                        ),
                    )

                cur.execute(
                    """
                    UPDATE songs
                       SET hydration_status = 'hydrated',
                           hydration_error = NULL,
                           bpm = COALESCE(%s, bpm),
                           bpm_confidence = COALESCE(%s, bpm_confidence),
                           musical_key = COALESCE(%s, musical_key),
                           camelot = COALESCE(%s, camelot),
                           key_confidence = COALESCE(%s, key_confidence),
                           duration_ms = COALESCE(%s, duration_ms),
                           loudness_lufs = COALESCE(%s, loudness_lufs),
                           metadata = COALESCE(metadata, '{}'::jsonb) || %s::jsonb,
                           updated_at = now()
                     WHERE id = %s::uuid
                    """,
                    (
                        song_updates.get("bpm"),
                        song_updates.get("bpm_confidence"),
                        song_updates.get("musical_key"),
                        song_updates.get("camelot"),
                        song_updates.get("key_confidence"),
                        song_updates.get("duration_ms"),
                        song_updates.get("loudness_lufs"),
                        json.dumps(song_updates.get("metadata_patch", {})),
                        song_id,
                    ),
                )

                cur.execute(
                    """
                    UPDATE jobs
                       SET status = 'succeeded',
                           result = %s::jsonb,
                           finished_at = now(),
                           heartbeat_at = now(),
                           progress_at = now(),
                           progress_note = 'dx:11/11',
                           updated_at = now()
                     WHERE id = %s::uuid
                       AND claimed_by = %s
                    """,
                    (json.dumps(job_result), job_id, worker_id),
                )
                cur.execute(
                    """
                    UPDATE gpu_sessions
                       SET last_activity_at = now(),
                           pod_heartbeat_at = now()
                     WHERE id = %s::uuid
                    """,
                    (session_id,),
                )
            conn.commit()
        touch_neon_heartbeat_file(self._heartbeat_file)

    def replace_clip_elements_atomic(
        self,
        generation_id: str,
        elements: list[dict[str, Any]],
    ) -> None:
        """Atomically derive clip_elements from final project state at render.premaster (§8.4)."""
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "DELETE FROM clip_elements WHERE generation_id = %s::uuid",
                    (generation_id,),
                )
                for el in elements:
                    cur.execute(
                        """
                        INSERT INTO clip_elements (
                          generation_id, song_id, library_asset_id, owned_element_version_id,
                          role, commercial_track, track_name, start_ms, end_ms, solo_owned_ms
                        )
                        VALUES (
                          %s::uuid, %s::uuid, %s::uuid, %s::uuid,
                          %s, %s::commercial_track, %s, %s, %s, %s
                        )
                        """,
                        (
                            generation_id,
                            el.get("song_id"),
                            el.get("library_asset_id"),
                            el.get("owned_element_version_id"),
                            el["role"],
                            el["commercial_track"],
                            el.get("track_name"),
                            el.get("start_ms"),
                            el.get("end_ms"),
                            el.get("solo_owned_ms"),
                        ),
                    )
            conn.commit()

    def update_generation_result(
        self,
        generation_id: str,
        status: str,
        fields: dict[str, Any],
    ) -> None:
        allowed_status = {"running", "succeeded", "qa_failed", "failed"}
        if status not in allowed_status:
            raise ValueError(f"wfdj_music cannot set generation status to {status!r}")
        if status == "succeeded" and fields.get("commercial_track") in (None, "unknown"):
            raise ValueError("B8 violation: commercial_track must not be 'unknown' on succeeded")

        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE generations
                       SET status = %s,
                           template_rpp = COALESCE(%s, template_rpp),
                           project_uri = COALESCE(%s, project_uri),
                           premaster_uri = COALESCE(%s, premaster_uri),
                           master_club_uri = COALESCE(%s, master_club_uri),
                           master_stream_uri = COALESCE(%s, master_stream_uri),
                           stems_export_uri = COALESCE(%s, stems_export_uri),
                           bpm = COALESCE(%s, bpm),
                           camelot = COALESCE(%s, camelot),
                           bars = COALESCE(%s, bars),
                           duration_ms = COALESCE(%s, duration_ms),
                           drop_start_ms = COALESCE(%s, drop_start_ms),
                           qa_report = COALESCE(%s::jsonb, qa_report),
                           render_attempts = COALESCE(%s, render_attempts),
                           commercial_track = COALESCE(%s::commercial_track, commercial_track),
                           error_message = %s,
                           updated_at = now()
                     WHERE id = %s::uuid
                    """,
                    (
                        status,
                        fields.get("template_rpp"),
                        fields.get("project_uri"),
                        fields.get("premaster_uri"),
                        fields.get("master_club_uri"),
                        fields.get("master_stream_uri"),
                        fields.get("stems_export_uri"),
                        fields.get("bpm"),
                        fields.get("camelot"),
                        fields.get("bars"),
                        fields.get("duration_ms"),
                        fields.get("drop_start_ms"),
                        json.dumps(fields["qa_report"]) if "qa_report" in fields and fields["qa_report"] is not None else None,
                        fields.get("render_attempts"),
                        fields.get("commercial_track"),
                        fields.get("error_message"),
                        generation_id,
                    ),
                )
            conn.commit()


@dataclass
class InMemoryPodDatabase:
    """In-memory stub implementing PodDatabase for WFDJ_STUB=1 and offline unit tests."""

    heartbeat_file: Path | None = None
    sessions: dict[str, dict[str, Any]] = field(default_factory=dict)
    jobs: dict[str, dict[str, Any]] = field(default_factory=dict)
    songs: dict[str, dict[str, Any]] = field(default_factory=dict)
    library_assets: dict[str, dict[str, Any]] = field(default_factory=dict)
    song_highlights: dict[str, dict[str, Any]] = field(default_factory=dict)
    song_stems: dict[tuple[str, str], dict[str, Any]] = field(default_factory=dict)
    song_beatgrids: dict[str, dict[str, Any]] = field(default_factory=dict)
    song_sections: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    song_chords: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    song_lyrics: dict[str, dict[str, Any]] = field(default_factory=dict)
    generations: dict[str, dict[str, Any]] = field(default_factory=dict)
    clip_elements: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    media_objects: dict[str, dict[str, Any]] = field(default_factory=dict)
    incidents: list[dict[str, Any]] = field(default_factory=list)
    heartbeats: list[dict[str, Any]] = field(default_factory=list)
    rules: dict[str, dict[str, Any]] = field(default_factory=dict)

    def _touch(self) -> None:
        if self.heartbeat_file is not None:
            touch_neon_heartbeat_file(self.heartbeat_file)

    def record_service_heartbeat(self, session_id: str, detail: dict[str, Any]) -> None:
        now = datetime.now(UTC).isoformat()
        self.heartbeats.append({"session_id": session_id, "at": now, "detail": detail})
        sess = self.sessions.setdefault(session_id, {"status": "starting", "meta": {}})
        sess["pod_heartbeat_at"] = now
        self._touch()

    def set_vllm_ready(
        self,
        session_id: str,
        tok_per_sec: float,
        model: str,
        mtp_enabled: bool = True,
    ) -> None:
        now = datetime.now(UTC).isoformat()
        sess = self.sessions.setdefault(session_id, {"status": "starting", "meta": {}})
        sess.setdefault("vllm_ready_at", now)
        sess["pod_heartbeat_at"] = now
        sess.setdefault("meta", {}).update(
            {"tok_per_sec": round(tok_per_sec, 2), "model": model, "mtp_enabled": mtp_enabled}
        )
        self._touch()

    def set_reaper_ready(self, session_id: str) -> None:
        now = datetime.now(UTC).isoformat()
        sess = self.sessions.setdefault(session_id, {"status": "starting", "meta": {}})
        sess.setdefault("reaper_ready_at", now)
        sess["pod_heartbeat_at"] = now
        self._touch()

    def is_session_draining(self, session_id: str) -> bool:
        sess = self.sessions.get(session_id)
        if not sess:
            return False
        return str(sess.get("status", "on")) in {"draining", "stopping", "off", "failed"}

    def claim_next_job(
        self,
        worker_id: str,
        session_id: str,
        lease_ttl_sec: int,
        allow_deconstruct: bool = True,
        allow_make: bool = True,
        trial_target_job_id: str | None = None,
    ) -> dict[str, Any] | None:
        allowed = {kind for kind, enabled in (("music_make", allow_make), ("deconstruct_track", allow_deconstruct)) if enabled}
        session = self.sessions.get(session_id, {})
        bound = session.get("trial_target_job_id")
        reserved = {s.get("trial_target_job_id") for s in self.sessions.values() if s.get("trial_target_job_id")}
        candidates = [
            j
            for j in self.jobs.values()
            if j.get("run_on", "runpod") == "runpod"
            and j.get("status") == "pending"
            and j.get("job_type") in allowed
            and ((bound is None and trial_target_job_id is None and j.get("id") not in reserved)
                 or (bound is not None and bound == trial_target_job_id == j.get("id")
                     and j.get("job_type") == "deconstruct_track" and int(j.get("attempts", 0)) == 0
                     and session.get("trial_master_sha256") == "3d9a56da7ada30bc51a9033d7f39d529c2b5eeb16da24be08ec52948cae0d1e5"
                     and j.get("payload", {}).get("master_sha256") == session.get("trial_master_sha256")
                     and bool(session.get("trial_source_event_id")) and bool(session.get("trial_approval_ref_sha256"))))
        ]
        if not candidates:
            self._touch()
            return None
        candidates.sort(key=lambda j: (j.get("priority", 100), j.get("created_at", "")))
        job = candidates[0]
        job["status"] = "claimed"
        job["claimed_by"] = worker_id
        job["attempts"] = int(job.get("attempts", 0)) + 1
        job["gpu_session_id"] = session_id
        self._touch()
        return dict(job)

    def mark_job_running(
        self,
        job_id: str,
        worker_id: str,
        progress_note: str | None = None,
    ) -> None:
        job = self.jobs[job_id]
        if job.get("claimed_by") == worker_id:
            job["status"] = "running"
            if progress_note is not None:
                job["progress_note"] = progress_note

    def heartbeat_job(
        self,
        job_id: str,
        worker_id: str,
        session_id: str,
        lease_ttl_sec: int,
        progress_note: str | None = None,
        bump_progress: bool = True,
    ) -> None:
        job = self.jobs[job_id]
        if job.get("claimed_by") == worker_id:
            now = datetime.now(UTC).isoformat()
            job["heartbeat_at"] = now
            if bump_progress:
                job["progress_at"] = now
                if progress_note is not None:
                    job["progress_note"] = progress_note
        self._touch()

    def complete_job_succeeded(
        self,
        job_id: str,
        worker_id: str,
        session_id: str,
        result: dict[str, Any],
    ) -> None:
        job = self.jobs[job_id]
        if job.get("claimed_by") == worker_id:
            job["status"] = "succeeded"
            job["result"] = result
        self._touch()

    def complete_job_failed(
        self,
        job_id: str,
        worker_id: str,
        fail_reason: str,
        error_message: str,
        retryable: bool = False,
        backoff_sec: int = 60,
    ) -> None:
        job = self.jobs[job_id]
        if job.get("claimed_by") != worker_id:
            return
        job["fail_reason"] = fail_reason
        job["error_message"] = error_message
        if retryable and int(job.get("attempts", 1)) < int(job.get("max_attempts", 3)):
            job["status"] = "pending"
            job["claimed_by"] = None
        else:
            job["status"] = "dead_letter" if retryable else "failed"

    def return_job_on_drain(self, job_id: str, worker_id: str) -> None:
        job = self.jobs[job_id]
        if job.get("claimed_by") == worker_id:
            job["status"] = "pending"
            job["claimed_by"] = None
            job["attempts"] = max(int(job.get("attempts", 1)) - 1, 0)
            job["fail_reason"] = "drain"

    def insert_ops_incident(
        self,
        severity: str,
        category: str,
        message: str,
        dedupe_key: str | None = None,
        gpu_session_id: str | None = None,
        job_id: str | None = None,
        detail: dict[str, Any] | None = None,
    ) -> None:
        self.incidents.append(
            {
                "id": str(uuid.uuid4()),
                "severity": severity,
                "category": category,
                "message": message,
                "dedupe_key": dedupe_key,
                "gpu_session_id": gpu_session_id,
                "job_id": job_id,
                "detail": detail or {},
            }
        )

    def record_media_object(
        self,
        uri: str,
        sha256: str,
        num_bytes: int,
        kind: str,
        owner_table: str,
        owner_id: str | None,
        uploaded_by: str,
        metadata: dict[str, Any] | None = None,
        expires_days: int | None = None,
    ) -> None:
        self.media_objects.setdefault(
            uri,
            {
                "uri": uri,
                "sha256": sha256,
                "bytes": num_bytes,
                "kind": kind,
                "owner_table": owner_table,
                "owner_id": owner_id,
                "uploaded_by": uploaded_by,
                "metadata": metadata or {},
                "expires_days": expires_days,
            },
        )

    def load_rules(self) -> dict[str, dict[str, Any]]:
        return dict(self.rules)

    def load_song_with_assets(self, song_id: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        song = self.songs[song_id]
        assets = [
            dict(a)
            for a in self.library_assets.values()
            if a.get("song_id") == song_id and a.get("active", True)
        ]
        for asset in assets:
            highlight = self.song_highlights.get(str(asset.get("song_highlight_id")), {})
            if highlight.get("song_id") == song_id:
                for key in ("label", "start_ms", "end_ms", "actor_type", "actor_id"):
                    asset[f"highlight_{key}"] = highlight.get(key)
        return dict(song), assets

    def load_song_stems(self, song_id: str) -> dict[str, dict[str, Any]]:
        return {
            st_type: dict(val)
            for (sid, st_type), val in self.song_stems.items()
            if sid == song_id
        }

    def write_deconstruct_outputs(
        self,
        song_id: str,
        job_id: str,
        worker_id: str,
        session_id: str,
        stems: list[dict[str, Any]],
        beatgrid: dict[str, Any] | None,
        sections: list[dict[str, Any]],
        chords: list[dict[str, Any]],
        lyrics: dict[str, Any] | None,
        asset_updates: list[dict[str, Any]],
        song_updates: dict[str, Any],
        media_rows: list[dict[str, Any]],
        job_result: dict[str, Any],
    ) -> None:
        for m in media_rows:
            self.record_media_object(
                uri=m["uri"],
                sha256=m["sha256"],
                num_bytes=m["bytes"],
                kind=m["kind"],
                owner_table=m["owner_table"],
                owner_id=m.get("owner_id"),
                uploaded_by=m.get("uploaded_by", worker_id),
                metadata=m.get("metadata"),
            )
        for st in stems:
            self.song_stems[(song_id, st["stem_type"])] = dict(st)
        if beatgrid is not None:
            self.song_beatgrids[song_id] = dict(beatgrid)
        from wfdj_pod.deconstruct import human_drop_sections

        previous_sections = self.song_sections.get(song_id, [])
        if beatgrid is not None:
            previous_sections = [s for s in previous_sections if s.get("source") not in {"allin1", "drop_heuristic"}]
            previous_sections.extend(sections)
        previous_sections = [s for s in previous_sections if not (
            s.get("source") == "human" and s.get("metadata", {}).get("origin") == "song_highlight"
        )]
        _, active_assets = self.load_song_with_assets(song_id)
        previous_sections.extend(human_drop_sections(active_assets))
        humans = [s for s in previous_sections if s.get("source") == "human" and s.get("label") == "drop"]
        self.song_sections[song_id] = [s for s in previous_sections if not (
            s.get("source") == "drop_heuristic" and any(
                h["start_ms"] < s["end_ms"] and h["end_ms"] > s["start_ms"] for h in humans
            )
        )]
        if chords:
            self.song_chords[song_id] = list(chords)
        if lyrics is not None:
            self.song_lyrics[song_id] = dict(lyrics)
        for upd in asset_updates:
            asset = self.library_assets[upd["asset_id"]]
            asset.update(
                {
                    "storage_uri": upd["storage_uri"],
                    "inst_storage_uri": upd.get("inst_storage_uri"),
                    "snapped_start_ms": upd["snapped_start_ms"],
                    "snapped_end_ms": upd["snapped_end_ms"],
                    "bpm": upd.get("bpm"),
                    "camelot": upd.get("camelot"),
                    "bars": upd.get("bars"),
                    "stem_type": upd.get("stem_type"),
                    "audio_ready": True,
                }
            )
        song = self.songs[song_id]
        song["hydration_status"] = "hydrated"
        for k in ("bpm", "bpm_confidence", "musical_key", "camelot", "key_confidence", "duration_ms", "loudness_lufs"):
            if song_updates.get(k) is not None:
                song[k] = song_updates[k]
        if song_updates.get("metadata_patch"):
            song.setdefault("metadata", {}).update(song_updates["metadata_patch"])
        self.complete_job_succeeded(job_id, worker_id, session_id, job_result)

    def replace_clip_elements_atomic(
        self,
        generation_id: str,
        elements: list[dict[str, Any]],
    ) -> None:
        self.clip_elements[generation_id] = [dict(e) for e in elements]

    def update_generation_result(
        self,
        generation_id: str,
        status: str,
        fields: dict[str, Any],
    ) -> None:
        if status == "succeeded" and fields.get("commercial_track") in (None, "unknown"):
            raise ValueError("B8 violation: commercial_track must not be 'unknown' on succeeded")
        gen = self.generations.setdefault(generation_id, {"id": generation_id})
        gen["status"] = status
        gen.update(fields)
