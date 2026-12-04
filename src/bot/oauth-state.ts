import { createHash } from 'node:crypto';
import { decryptToken, encryptToken, type Queryable } from '../shared/index.js';
import { generatePkcePair } from '../worker/clients/soundcloud.js';

export type EnrollmentProvider = 'soundcloud' | 'tiktok';
const hash = (state: string) => createHash('sha256').update(state).digest('hex');

export async function beginEnrollment(db: Queryable, provider: EnrollmentProvider, key: string, actor: {id: string; type: 'curator' | 'collaborator'}, now = new Date()) {
  // Each enrollment prunes at most 100 stale rows, keeping cleanup work bounded.
  await db.query(`DELETE FROM oauth_enrollment_states WHERE state_hash IN
    (SELECT state_hash FROM oauth_enrollment_states WHERE expires_at < now() - interval '1 day' LIMIT 100)`);
  const pair = generatePkcePair();
  await db.query(`INSERT INTO oauth_enrollment_states (state_hash, provider, verifier_enc, expires_at, slack_user_id, actor_type)
    VALUES ($1, $2, $3, $4, $5, $6)`, [hash(pair.state), provider,
      encryptToken(pair.codeVerifier, `oauth-state:${provider}`, key), new Date(now.getTime() + 10 * 60_000).toISOString(), actor.id, actor.type]);
  return pair;
}

/** Single UPDATE claims valid state before any network exchange. */
export async function consumeEnrollment(db: Queryable, provider: EnrollmentProvider, state: string, key: string): Promise<{verifier: string; actorId: string; actorType: string} | null> {
  if (!/^[a-f0-9]{32}$/.test(state)) return null;
  const result = await db.query<{verifier_enc: Buffer; slack_user_id: string; actor_type: string}>(`UPDATE oauth_enrollment_states
    SET consumed_at = now() WHERE state_hash = $1 AND provider = $2 AND consumed_at IS NULL
      AND expires_at > now() RETURNING verifier_enc, slack_user_id, actor_type`, [hash(state), provider]);
  const row = result.rows[0];
  return row ? { verifier: decryptToken(row.verifier_enc, `oauth-state:${provider}`, key), actorId: row.slack_user_id, actorType: row.actor_type } : null;
}
