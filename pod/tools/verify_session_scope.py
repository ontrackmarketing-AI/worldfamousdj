#!/usr/bin/env python3
"""Root bootstrap checks the durable session binding before configuring services."""
import os
import sys
from pathlib import Path

import psycopg


def main() -> int:
    if len(sys.argv) != 3:
        return 2
    session, target = sys.argv[1:]
    try:
        # PID 1 has already scrubbed its environment. Read the root-created
        # service file as data; never evaluate its contents as shell code.
        svc_env = Path("/run/wfdj/svc.env")
        if svc_env.exists():
            entries = [line.partition("=")[2] for line in svc_env.read_text().splitlines()
                       if line.startswith("DATABASE_URL_MUSIC=")]
            if len(entries) != 1 or not entries[0]:
                return 1
            database_url = entries[0]
        else:
            database_url = os.environ["DATABASE_URL_MUSIC"]
        with psycopg.connect(database_url, connect_timeout=10) as conn, conn.cursor() as cur:
            cur.execute("SET LOCAL statement_timeout = '10s'")
            cur.execute("""SELECT trial_target_job_id::text, status::text,
                stop_requested_at IS NULL AND hard_cap_at > now() + interval '5 minutes',
                trial_scope_verified_at IS NOT NULL, CASE WHEN trial_target_job_id IS NULL THEN true
                ELSE public.trial_job_authorized(id,trial_target_job_id) END
                FROM gpu_sessions WHERE id=%s::uuid""", (session,))
            row = cur.fetchone()
        if row is None or row[1] not in ("starting", "on"):
            return 1
        bound = row[0] or ""
        if bound != target or (bound and (row[2] is not True or (row[3] is not True or row[4] is not True))):
            return 1
        print("false" if bound else "true")
        return 0
    except Exception:
        # Do not disclose connection strings, query details or credentials.
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
