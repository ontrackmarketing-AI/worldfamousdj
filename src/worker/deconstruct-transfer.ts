import type pg from 'pg';
import { parseMediaUri, type Logger, type MediaStore } from '../shared/index.js';

/** Resolve queued durable media references only while the corresponding lease is live. */
export class DeconstructTransferLoop {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  constructor(private pool: pg.Pool, private store: MediaStore, private logger: Logger, private mediaBucket: string) {}
  private requireMediaUri(uri: string): void {
    if (parseMediaUri(uri).bucket !== this.mediaBucket) throw new Error('URI outside authorized media bucket');
  }
  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    let client: pg.PoolClient | undefined;
    try {
      client = await this.pool.connect();
      await client.query('BEGIN');
      const result = await client.query(`SELECT r.id, r.job_id, r.worker_id, r.session_id, r.attempt,
        j.payload, s.master_uri, s.master_sha256,
        (gs.trial_target_job_id IS NULL OR (gs.trial_target_job_id=j.id
          AND gs.stop_requested_at IS NULL AND gs.hard_cap_at>now() + interval '5 minutes'
          AND gs.trial_scope_verified_at IS NOT NULL AND public.trial_job_authorized(gs.id,j.id))) AS trial_authorized
        FROM deconstruct_transfer_requests r JOIN jobs j ON j.id=r.job_id
        JOIN gpu_sessions gs ON gs.id=r.session_id
        LEFT JOIN songs s ON s.id::text=j.payload->>'song_id'
        WHERE r.response IS NULL AND r.created_at > now() - interval '20 minutes'
          AND j.status='running' AND j.run_on='runpod' AND j.job_type='deconstruct_track'
          AND j.claimed_by=r.worker_id AND j.gpu_session_id=r.session_id
          AND j.attempts=r.attempt AND j.lease_expires_at > now()
        ORDER BY r.created_at LIMIT 1 FOR UPDATE OF r, j SKIP LOCKED`);
      const row = result.rows[0];
      if (row) {
       try {
        if (row.trial_authorized !== true) throw new Error('Dedicated trial authorization no longer matches the job');
        const payload = row.payload as Record<string, unknown>;
        if (typeof payload.song_id !== 'string' || typeof payload.master_uri !== 'string' ||
            payload.master_uri !== row.master_uri || !row.master_sha256 ||
            (payload.master_sha256 && payload.master_sha256 !== row.master_sha256)) {
          throw new Error('Queued master does not match current verified master');
        }
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload.song_id)) throw new Error('Invalid song ID');
        this.requireMediaUri(payload.master_uri);
        const songId = payload.song_id;
        const assets = await client.query('SELECT id::text, kind::text FROM library_assets WHERE song_id=$1::uuid AND active=true', [songId]);
        const stems = await client.query('SELECT stem_type, storage_uri FROM song_stems WHERE song_id=$1::uuid', [songId]);
        const upload_urls: Record<string, string> = {};
        const upload_verify_urls: Record<string, string> = {};
        const output_uris: Record<string, string> = {};
        const prefix = `r2://${this.mediaBucket}/media/deconstruct/${row.job_id}/${row.attempt}`;
        const add = async (key: string, uri: string): Promise<void> => {
          output_uris[key] = uri;
          upload_urls[key] = await this.store.presignPut(uri, { expiresInSec: 900, contentType: 'audio/flac' });
          upload_verify_urls[key] = await this.store.presignGet(uri, { expiresInSec: 900 });
        };
        if (!payload.slice_only) for (const stem of ['vocals', 'instrumental', 'drums', 'bass', 'other']) {
          await add(`stem:${stem}`, `${prefix}/stems/${stem}.flac`);
        }
        for (const asset of assets.rows) {
          if (Array.isArray(payload.asset_ids) && payload.asset_ids.length > 0 && !payload.asset_ids.includes(asset.id)) continue;
          await add(`slice:${asset.id}`, `${prefix}/slices/${asset.id}.flac`);
          if (!['vocal', 'vocal_chop', 'drum'].includes(asset.kind))
            await add(`slice_inst:${asset.id}`, `${prefix}/slices/${asset.id}_inst.flac`);
        }
        const stem_download_urls: Record<string, string> = {};
        if (payload.slice_only) for (const stem of stems.rows) {
          this.requireMediaUri(stem.storage_uri);
          stem_download_urls[stem.stem_type] = await this.store.presignGet(stem.storage_uri, { expiresInSec: 900 });
        }
        const response = { master_download_url: await this.store.presignGet(row.master_uri, { expiresInSec: 900 }),
          master_sha256: row.master_sha256, output_uris, upload_urls, upload_verify_urls, stem_download_urls };
        await client.query('UPDATE deconstruct_transfer_requests SET response=$2::jsonb WHERE id=$1', [row.id, JSON.stringify(response)]);
       } catch (err) {
        this.logger.warn('deconstruct_transfer_request_failed', { err });
        await client.query('UPDATE deconstruct_transfer_requests SET response=$2::jsonb WHERE id=$1', [row.id, JSON.stringify({ error: 'invalid or unavailable media request' })]);
       }
      }
      await client.query(`DELETE FROM deconstruct_transfer_requests WHERE id IN
        (SELECT id FROM deconstruct_transfer_requests WHERE created_at < now() - interval '1 hour' LIMIT 100)`);
      await client.query('COMMIT');
    } catch (err) {
      if (client) await client.query('ROLLBACK').catch(() => undefined);
      this.logger.warn('deconstruct_transfer_tick_failed', { err });
    } finally { client?.release(); this.busy = false; }
  }
  start(): void { if (!this.timer) { this.timer = setInterval(() => void this.tick(), 1000); this.timer.unref?.(); } }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
}
