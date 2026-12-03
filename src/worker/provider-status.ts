import type { Queryable } from '../shared/index.js';

/** Durable deduplication; resolving an incident permits a new alert on recurrence. */
export async function alertDisabledProvider(db: Queryable, provider: string, reason: string): Promise<void> {
  const key = `integration:disabled:${provider}:${reason}`;
  await db.query(
    `INSERT INTO ops_incidents (severity, source, message, payload, dedupe_key)
     VALUES ('warn', $1, $2, $3::jsonb, $4)
     ON CONFLICT (dedupe_key) WHERE dedupe_key LIKE 'integration:disabled:%' AND resolved_at IS NULL
     DO NOTHING`,
    [provider, `${provider} integration is unavailable (${reason}); manual capture remains available.`,
      JSON.stringify({provider, reason}), key],
  );
}

