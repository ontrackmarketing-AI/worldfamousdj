"""Exercise real wfdj_music human-drop commits on an explicitly disposable DB."""
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import tempfile
from uuid import uuid4

import psycopg
from psycopg.rows import dict_row

from wfdj_pod.db import PostgresPodDatabase

dsn = os.environ["WFDJ_HUMAN_DROP_TEST_DSN"]
with psycopg.connect(dsn, autocommit=True) as admin:
    assert admin.execute("SELECT current_database()").fetchone()[0] == "wfdj_human_drop_probe"
    assert admin.info.host.startswith("/") or admin.info.host in {"localhost", "127.0.0.1", "::1"}
    song, session, highlight, bad_highlight = (str(uuid4()) for _ in range(4))
    jobs = [str(uuid4()) for _ in range(5)]
    admin.execute("INSERT INTO songs(id,title) VALUES (%s,'disposable human drop fixture')", (song,))
    admin.execute("INSERT INTO gpu_sessions(id,status) VALUES (%s,'off')", (session,))
    for job in jobs:
        admin.execute("""INSERT INTO jobs(id,job_type,run_on,status,claimed_by,gpu_session_id,attempts,lease_expires_at,payload)
                         VALUES (%s,'deconstruct_track','runpod','running','fixture',%s,1,now()+interval '30 minutes','{}')""", (job, session))
    ttt = str(uuid4())
    admin.execute("INSERT INTO jobs(id,job_type,run_on,status,payload) VALUES (%s,'deconstruct_track','ttt-ci','pending','{}')", (ttt,))

    class MusicDatabase(PostgresPodDatabase):
        def _connect(self):
            return psycopg.connect(dsn, options="-c role=wfdj_music", row_factory=dict_row)

    database = MusicDatabase(dsn, Path(tempfile.mkdtemp()) / "heartbeat")
    database._active_attempt = 1

    def commit(job, grid, sections):
        database.write_deconstruct_outputs(song, job, "fixture", session, [], grid, sections, [], None, [], {}, [], {})

    grid = {"bpm": 120, "beats_ms": [], "downbeats_ms": [], "beat_positions": []}
    sections = [{"source": "allin1", "label": "intro", "start_ms": 0, "end_ms": 5000},
                {"source": "drop_heuristic", "label": "drop", "start_ms": 1000, "end_ms": 4000},
                {"source": "drop_heuristic", "label": "drop", "start_ms": 6000, "end_ms": 7000}]
    commit(jobs[0], grid, sections)
    admin.execute("""INSERT INTO song_highlights(id,song_id,actor_type,actor_id,start_ms,end_ms,label)
                     VALUES (%s,%s,'curator','U1',2000,3000,'drop'), (%s,%s,'agent','A1',9000,10000,'drop')""",
                  (highlight, song, bad_highlight, song))
    for hid, actor_type, actor_id in [(highlight, "curator", "U1"), (highlight, "curator", "U1"), (bad_highlight, "agent", "A1")]:
        admin.execute("""INSERT INTO library_assets(song_id,song_highlight_id,kind,label,actor_type,actor_id,active)
                         VALUES (%s,%s,'drop','drop',%s,%s,true)""", (song, hid, actor_type, actor_id))
    with ThreadPoolExecutor(max_workers=2) as executor:
        list(executor.map(lambda job: commit(job, None, []), jobs[1:3]))
    commit(jobs[3], None, [])
    rows = admin.execute("SELECT label,start_ms,source,metadata FROM song_sections WHERE song_id=%s ORDER BY start_ms", (song,)).fetchall()
    assert sum(row[2] == "human" and row[3].get("song_highlight_id") == highlight for row in rows) == 1, rows
    assert any(row[2] == "allin1" for row in rows), rows
    assert [row[1] for row in rows if row[2] == "drop_heuristic"] == [6000], rows
    assert not any(row[3].get("song_highlight_id") == bad_highlight for row in rows), rows
    try:
        commit(jobs[0], grid, sections)
        raise AssertionError("completed lease was accepted")
    except RuntimeError as exc:
        assert "lease no longer valid" in str(exc)
    admin.execute("UPDATE library_assets SET active=false WHERE song_highlight_id=%s", (highlight,))
    commit(jobs[4], None, [])
    rows = admin.execute("SELECT label,start_ms,source,metadata FROM song_sections WHERE song_id=%s", (song,)).fetchall()
    assert not any(row[3].get("song_highlight_id") == highlight for row in rows), rows
    assert any(row[2] == "allin1" for row in rows), rows
    with psycopg.connect(dsn, options="-c role=wfdj_music") as music:
        assert music.execute("SELECT current_user").fetchone()[0] == "wfdj_music"
        assert music.execute("UPDATE jobs SET heartbeat_at=now() WHERE id=%s RETURNING id", (ttt,)).fetchone() is None
    print("PASS: wfdj_music late highlights, retries, concurrent deduplication, analyzer preservation and jobs RLS")
