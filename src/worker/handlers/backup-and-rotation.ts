/**
 * Direct-connection `backup_dump` handler (pg_dump --format=custom --enable-row-security | age -> R2)
 * and atomic dual-key `WFDJ_TOKEN_ENC_KEY` rotation (`rotateOAuthTokensEncryption`)
 * (WFDJ-PRD.md §12.3, §12.4, CP9, CP12).
 */

import { spawn } from 'node:child_process';
import type pg from 'pg';
import {
  decryptToken,
  encryptToken,
  withTransaction,
  type ActorType,
  type Logger,
  type MediaStore,
  type OAuthProvider,
  type Queryable,
  type WorkerConfig,
} from '../../shared/index.js';
import type { JobContext, JobHandler } from '../registry.js';

// ---------------------------------------------------------------------------
// Direct-connection verification & pg_dump + age backup plan (§12.3)
// ---------------------------------------------------------------------------

export type BackupDumpConfig = Pick<
  WorkerConfig,
  'DATABASE_URL_APP_DIRECT' | 'BACKUP_AGE_PUBLIC_KEY' | 'R2_BUCKET_PRIVATE' | 'WFDJ_STUB'
>;

export interface PgDumpBackupPlan {
  dateStr: string;
  isMonthly: boolean;
  pgDumpBin: 'pg_dump';
  pgDumpArgs: string[];
  ageBin: 'age';
  ageArgs: string[];
  r2DailyUri: string;
  r2MonthlyUri: string | null;
  retentionDaily: number;
  retentionMonthly: number;
}

const DATE_YYYY_MM_DD_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Verifies that `DATABASE_URL_APP_DIRECT` is a direct (non-pooled) Postgres URL.
 * Rejects Neon PgBouncer pooler endpoints (`-pooler.`), `pgbouncer=true`, and
 * `pool_mode=transaction` so `pg_dump --format=custom --enable-row-security` never
 * fails or drops session state through a transaction pooler (§12.3).
 */
export function assertDirectDatabaseUrl(
  url: string,
  opts: { allowStub?: boolean } = {},
): void {
  if (typeof url !== 'string' || !url.trim()) {
    throw new Error('DATABASE_URL_APP_DIRECT is required for backup_dump');
  }
  const trimmed = url.trim();
  if (opts.allowStub && trimmed.startsWith('stub://')) {
    return;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('DATABASE_URL_APP_DIRECT is not a valid URL');
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(
      `DATABASE_URL_APP_DIRECT must use postgres:// or postgresql:// (got ${parsed.protocol})`,
    );
  }

  const hostLower = parsed.hostname.toLowerCase();
  if (hostLower.includes('-pooler.') || hostLower.endsWith('-pooler')) {
    throw new Error(
      `DATABASE_URL_APP_DIRECT points to a pooled Neon endpoint ('${parsed.hostname}'); backup_dump requires a direct non-pooled URL`,
    );
  }

  const pgbouncer = parsed.searchParams.get('pgbouncer')?.toLowerCase();
  const poolMode = parsed.searchParams.get('pool_mode')?.toLowerCase();
  if (pgbouncer === 'true' || pgbouncer === '1' || poolMode === 'transaction') {
    throw new Error(
      'DATABASE_URL_APP_DIRECT specifies PgBouncer pooling parameters; backup_dump requires a direct non-pooled URL',
    );
  }
}

/**
 * Builds the exact `pg_dump` + `age` command plan and R2 target URIs for `backup_dump` (§12.3).
 */
export function buildPgDumpBackupPlan(
  cfg: BackupDumpConfig,
  dateStr?: string,
): PgDumpBackupPlan {
  const resolvedDate = dateStr ?? new Date().toISOString().slice(0, 10);
  if (!DATE_YYYY_MM_DD_RE.test(resolvedDate)) {
    throw new Error(`Invalid backup dateStr '${resolvedDate}': expected YYYY-MM-DD`);
  }

  assertDirectDatabaseUrl(cfg.DATABASE_URL_APP_DIRECT, { allowStub: cfg.WFDJ_STUB });

  const ageKey = cfg.BACKUP_AGE_PUBLIC_KEY?.trim();
  if (!ageKey || !ageKey.startsWith('age1')) {
    throw new Error('BACKUP_AGE_PUBLIC_KEY must be a valid age1... public recipient key');
  }

  const bucket = cfg.R2_BUCKET_PRIVATE || 'wfdj-private';
  const isMonthly = resolvedDate.endsWith('-01');
  const filename = `wfdj-${resolvedDate}.dump.age`;
  const r2DailyUri = `r2://${bucket}/backups/${resolvedDate}/${filename}`;
  const r2MonthlyUri = isMonthly
    ? `r2://${bucket}/backups/monthly/${resolvedDate.slice(0, 7)}/${filename}`
    : null;

  return {
    dateStr: resolvedDate,
    isMonthly,
    pgDumpBin: 'pg_dump',
    pgDumpArgs: [
      '--format=custom',
      '--enable-row-security',
      '--no-owner',
      '--no-privileges',
      cfg.DATABASE_URL_APP_DIRECT,
    ],
    ageBin: 'age',
    ageArgs: ['-r', ageKey],
    r2DailyUri,
    r2MonthlyUri,
    retentionDaily: 35,
    retentionMonthly: 12,
  };
}

/**
 * Executes `pg_dump ... | age -r $BACKUP_AGE_PUBLIC_KEY` with zero shell interpolation
 * (`shell: false`) and returns the age-encrypted custom dump bytes.
 */
export async function defaultExecBackupPipeline(plan: PgDumpBackupPlan): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const pgDump = spawn(plan.pgDumpBin, plan.pgDumpArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });
    const age = spawn(plan.ageBin, plan.ageArgs, {
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    });

    const outChunks: Buffer[] = [];
    let pgStderr = '';
    let ageStderr = '';
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      pgDump.kill('SIGTERM');
      age.kill('SIGTERM');
      reject(err);
    };

    pgDump.stdout.pipe(age.stdin);
    pgDump.stderr.on('data', (chunk: Buffer) => {
      pgStderr += chunk.toString('utf8');
    });
    age.stderr.on('data', (chunk: Buffer) => {
      ageStderr += chunk.toString('utf8');
    });
    age.stdout.on('data', (chunk: Buffer) => {
      outChunks.push(chunk);
    });

    pgDump.on('error', (err) => fail(new Error(`pg_dump spawn failed: ${err.message}`)));
    age.on('error', (err) => fail(new Error(`age spawn failed: ${err.message}`)));

    let pgExit: number | null = null;
    let ageExit: number | null = null;

    const maybeDone = () => {
      if (settled || pgExit === null || ageExit === null) return;
      if (pgExit !== 0) {
        fail(new Error(`pg_dump exited with code ${pgExit}: ${pgStderr.slice(0, 400)}`));
        return;
      }
      if (ageExit !== 0) {
        fail(new Error(`age exited with code ${ageExit}: ${ageStderr.slice(0, 400)}`));
        return;
      }
      settled = true;
      resolve(Buffer.concat(outChunks));
    };

    pgDump.on('close', (code) => {
      pgExit = code ?? 1;
      maybeDone();
    });
    age.on('close', (code) => {
      ageExit = code ?? 1;
      maybeDone();
    });
  });
}

const DAILY_KEY_RE = /^backups\/(\d{4}-\d{2}-\d{2})\//;
const MONTHLY_KEY_RE = /^backups\/monthly\/(\d{4}-\d{2})\//;

export interface PruneBackupsResult {
  keptDailyDates: string[];
  deletedDailyUris: string[];
  keptMonthlyMonths: string[];
  deletedMonthlyUris: string[];
}

/**
 * Retains the newest 35 daily backup folders and 12 monthly backup folders in
 * `r2://wfdj-private/backups/` and deletes older objects (§12.3).
 */
export async function pruneOldBackups(
  mediaStore: MediaStore,
  privateBucket = 'wfdj-private',
  opts: { keepDaily?: number; keepMonthly?: number } = {},
): Promise<PruneBackupsResult> {
  const keepDaily = opts.keepDaily ?? 35;
  const keepMonthly = opts.keepMonthly ?? 12;

  const entries = await mediaStore.list(privateBucket, 'backups/');

  const dailyByDate = new Map<string, string[]>();
  const monthlyByMonth = new Map<string, string[]>();

  for (const entry of entries) {
    const monthlyMatch = MONTHLY_KEY_RE.exec(entry.key);
    if (monthlyMatch) {
      const month = monthlyMatch[1]!;
      const arr = monthlyByMonth.get(month) ?? [];
      arr.push(entry.uri);
      monthlyByMonth.set(month, arr);
      continue;
    }
    const dailyMatch = DAILY_KEY_RE.exec(entry.key);
    if (dailyMatch) {
      const date = dailyMatch[1]!;
      const arr = dailyByDate.get(date) ?? [];
      arr.push(entry.uri);
      dailyByDate.set(date, arr);
    }
  }

  const sortedDailyDates = Array.from(dailyByDate.keys()).sort((a, b) => b.localeCompare(a));
  const keptDailyDates = sortedDailyDates.slice(0, keepDaily);
  const expiredDailyDates = sortedDailyDates.slice(keepDaily);

  const deletedDailyUris: string[] = [];
  for (const date of expiredDailyDates) {
    for (const uri of dailyByDate.get(date) ?? []) {
      await mediaStore.delete(uri);
      deletedDailyUris.push(uri);
    }
  }

  const sortedMonths = Array.from(monthlyByMonth.keys()).sort((a, b) => b.localeCompare(a));
  const keptMonthlyMonths = sortedMonths.slice(0, keepMonthly);
  const expiredMonths = sortedMonths.slice(keepMonthly);

  const deletedMonthlyUris: string[] = [];
  for (const month of expiredMonths) {
    for (const uri of monthlyByMonth.get(month) ?? []) {
      await mediaStore.delete(uri);
      deletedMonthlyUris.push(uri);
    }
  }

  return {
    keptDailyDates,
    deletedDailyUris,
    keptMonthlyMonths,
    deletedMonthlyUris,
  };
}

export interface BackupDumpDeps {
  pool: Queryable;
  mediaStore: MediaStore;
  cfg: BackupDumpConfig;
  logger: Logger;
  execBackupPipeline?: (plan: PgDumpBackupPlan) => Promise<Buffer>;
  now?: () => Date;
}

/**
 * Creates the nightly `backup_dump` batch job handler (WFDJ-PRD.md §12.3, CP12):
 * - Verifies `DATABASE_URL_APP_DIRECT` is non-pooled
 * - Runs `pg_dump --format=custom --enable-row-security` piped into `age -r $BACKUP_AGE_PUBLIC_KEY`
 * - Uploads to `r2://wfdj-private/backups/{date}/` (and monthly archive on the 1st of the month)
 * - Prunes past 35 daily / 12 monthly backups
 */
export function createBackupDumpHandler(deps: BackupDumpDeps): JobHandler {
  return async (ctx: JobContext): Promise<Record<string, unknown>> => {
    const now = (deps.now ?? (() => new Date()))();
    const rawDate = ctx.job.payload?.run_date ?? ctx.job.payload?.date;
    const dateStr =
      typeof rawDate === 'string' && rawDate.trim().length > 0
        ? rawDate.trim()
        : now.toISOString().slice(0, 10);

    const plan = buildPgDumpBackupPlan(deps.cfg, dateStr);
    await ctx.progress(`running_pg_dump_age_${plan.dateStr}`);

    const execPipeline =
      deps.execBackupPipeline ??
      (deps.cfg.WFDJ_STUB
        ? async (p: PgDumpBackupPlan) =>
            Buffer.from(`age-encryption.org/v1\n# stub backup ${p.dateStr}\n`, 'utf8')
        : defaultExecBackupPipeline);

    const encryptedDump = await execPipeline(plan);
    if (!Buffer.isBuffer(encryptedDump) || encryptedDump.length === 0) {
      throw new Error('backup_dump produced empty encrypted output');
    }

    await ctx.progress(`uploading_backup_${plan.dateStr}`);
    const dailyPut = await deps.mediaStore.put(plan.r2DailyUri, encryptedDump, {
      contentType: 'application/octet-stream',
      metadata: {
        backup_date: plan.dateStr,
        format: 'pg_dump_custom_age',
      },
    });

    let monthlyUri: string | null = null;
    if (plan.r2MonthlyUri) {
      const monthlyPut = await deps.mediaStore.put(plan.r2MonthlyUri, encryptedDump, {
        contentType: 'application/octet-stream',
        metadata: {
          backup_date: plan.dateStr,
          retention: 'monthly',
        },
      });
      monthlyUri = monthlyPut.uri;
    }

    await deps.pool.query(
      `INSERT INTO media_objects (uri, sha256, bytes, kind, owner_table, uploaded_by, metadata)
       VALUES ($1, $2, $3, 'backup', 'system', 'wfdj-worker', $4::jsonb)
       ON CONFLICT (uri) DO UPDATE SET sha256 = EXCLUDED.sha256, bytes = EXCLUDED.bytes`,
      [
        dailyPut.uri,
        dailyPut.sha256,
        dailyPut.size,
        JSON.stringify({
          date: plan.dateStr,
          is_monthly: plan.isMonthly,
          monthly_uri: monthlyUri,
        }),
      ],
    );

    await ctx.progress('pruning_old_backups');
    const pruneResult = await pruneOldBackups(deps.mediaStore, deps.cfg.R2_BUCKET_PRIVATE, {
      keepDaily: plan.retentionDaily,
      keepMonthly: plan.retentionMonthly,
    });

    deps.logger.info('backup_dump_completed', {
      date: plan.dateStr,
      r2DailyUri: dailyPut.uri,
      r2MonthlyUri: monthlyUri,
      bytes: dailyPut.size,
      sha256: dailyPut.sha256,
      deletedDailyCount: pruneResult.deletedDailyUris.length,
      deletedMonthlyCount: pruneResult.deletedMonthlyUris.length,
    });

    return {
      date: plan.dateStr,
      r2DailyUri: dailyPut.uri,
      r2MonthlyUri: monthlyUri,
      bytes: dailyPut.size,
      sha256: dailyPut.sha256,
      deletedDailyCount: pruneResult.deletedDailyUris.length,
      deletedMonthlyCount: pruneResult.deletedMonthlyUris.length,
    };
  };
}

// ---------------------------------------------------------------------------
// Dual-key `WFDJ_TOKEN_ENC_KEY` rotation (§12.4, CP9)
// ---------------------------------------------------------------------------

export interface RotateOAuthTokensOptions {
  actorType?: ActorType;
  actorId?: string;
}

export interface RotateOAuthTokensResult {
  rotatedCount: number;
  providers: OAuthProvider[];
}

interface OAuthTokenEncRow {
  provider: OAuthProvider;
  access_token_enc: Buffer;
  refresh_token_enc: Buffer | null;
}

/**
 * Re-encrypts EVERY row of `oauth_tokens` inside a single atomic transaction
 * (`withTransaction`) using `decryptToken(..., prevKeyBase64)` -> `encryptToken(..., newKeyBase64)`
 * and inserts a `collab_events` audit row (§12.4).
 */
export async function rotateOAuthTokensEncryption(
  pool: pg.Pool,
  newKeyBase64: string,
  prevKeyBase64: string,
  logger: Logger,
  opts: RotateOAuthTokensOptions = {},
): Promise<RotateOAuthTokensResult> {
  if (!newKeyBase64 || Buffer.from(newKeyBase64, 'base64').length !== 32) {
    throw new Error('newKeyBase64 must be a base64-encoded 32-byte AES-256 key');
  }
  if (!prevKeyBase64 || Buffer.from(prevKeyBase64, 'base64').length !== 32) {
    throw new Error('prevKeyBase64 must be a base64-encoded 32-byte AES-256 key');
  }
  if (newKeyBase64 === prevKeyBase64) {
    throw new Error('newKeyBase64 and prevKeyBase64 must be distinct keys');
  }

  const actorType: ActorType = opts.actorType ?? 'system';
  const actorId = opts.actorId ?? 'wfdj-worker';

  const result = await withTransaction(pool, async (client) => {
    // Serialize re-encryption with single-use provider refreshes.
    for (const provider of ['soundcloud', 'tiktok']) {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', ['wfdj-oauth-refresh', provider]);
    }
    const rowsRes = await client.query<OAuthTokenEncRow>(
      `SELECT provider, access_token_enc, refresh_token_enc
         FROM oauth_tokens
        ORDER BY provider ASC
          FOR UPDATE`,
    );

    const providers: OAuthProvider[] = [];

    for (const row of rowsRes.rows) {
      const accessBuf = Buffer.isBuffer(row.access_token_enc)
        ? row.access_token_enc
        : Buffer.from(row.access_token_enc);
      const plainAccess = decryptToken(accessBuf, row.provider, prevKeyBase64, newKeyBase64);
      const newAccessEnc = encryptToken(plainAccess, row.provider, newKeyBase64);

      let newRefreshEnc: Buffer | null = null;
      if (row.refresh_token_enc !== null && row.refresh_token_enc !== undefined) {
        const refreshBuf = Buffer.isBuffer(row.refresh_token_enc)
          ? row.refresh_token_enc
          : Buffer.from(row.refresh_token_enc);
        const plainRefresh = decryptToken(refreshBuf, row.provider, prevKeyBase64, newKeyBase64);
        newRefreshEnc = encryptToken(plainRefresh, row.provider, newKeyBase64);
      }

      await client.query(
        `UPDATE oauth_tokens
            SET access_token_enc  = $2,
                refresh_token_enc = $3,
                updated_at        = now()
          WHERE provider = $1`,
        [row.provider, newAccessEnc, newRefreshEnc],
      );

      providers.push(row.provider);
    }

    await client.query(
      `INSERT INTO collab_events (actor_type, actor_id, event_type, channel, payload)
       VALUES ($1, $2, 'rotate_token_enc_key', 'ops', $3::jsonb)`,
      [
        actorType,
        actorId,
        JSON.stringify({
          rotated_count: providers.length,
          providers,
        }),
      ],
    );

    return {
      rotatedCount: providers.length,
      providers,
    };
  });

  logger.info('oauth_tokens_encryption_rotated', {
    rotatedCount: result.rotatedCount,
    providers: result.providers,
  });

  return result;
}
