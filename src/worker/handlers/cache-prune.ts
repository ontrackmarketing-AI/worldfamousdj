/**
 * `cache_prune` batch job handler (WFDJ-PRD.md §6.8, §10.2, §12.1):
 * - Prunes local `/var/cache/wfdj/{slack-files,exports,http,video}` by per-dir TTLs
 * - Enforces 10 GB total local cache budget (oldest-first eviction)
 * - Checks free disk % on `/` (or `CACHE_ROOT`): < 15% raises `#wfdj-ops` alert & low-disk stop
 * - Deletes expired Cloudflare R2 `media_objects` past `expires_at` while strictly
 *   protecting any object whose owner is `approved` or referenced by `posts`
 */

import { readdir, stat, statfs, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import {
  recordIncident,
  type Logger,
  type MediaStore,
  type Queryable,
  type WorkerConfig,
} from '../../shared/index.js';
import type { JobContext, JobHandler } from '../registry.js';

export type CachePruneConfig = Pick<
  WorkerConfig,
  | 'CACHE_ROOT'
  | 'CACHE_SLACK_FILES_TTL_DAYS'
  | 'CACHE_EXPORTS_TTL_DAYS'
  | 'CACHE_HTTP_TTL_DAYS'
  | 'CACHE_VIDEO_TTL_DAYS'
  | 'CACHE_MAX_GB'
  | 'DISK_FREE_MIN_PCT'
>;

export interface DiskStats {
  freeBytes: number;
  totalBytes: number;
  freePct: number;
}

export interface CachePruneDeps {
  pool: Queryable;
  mediaStore: MediaStore;
  cfg: CachePruneConfig;
  logger: Logger;
  now?: () => Date;
  getDiskStats?: (targetPath: string) => Promise<DiskStats | null>;
}

export interface CachePruneResult {
  localDeletedByTtl: number;
  localDeletedByBudget: number;
  localFreedBytes: number;
  localRemainingBytes: number;
  diskFreePct: number | null;
  lowDiskStop: boolean;
  r2DeletedCount: number;
  r2FailedCount: number;
}

interface LocalFileEntry {
  path: string;
  size: number;
  mtimeMs: number;
}

const EXPIRED_R2_MEDIA_SQL = `
SELECT mo.id, mo.uri, mo.owner_table, mo.owner_id, mo.kind, mo.expires_at
  FROM media_objects mo
 WHERE mo.deleted_at IS NULL
   AND mo.expires_at IS NOT NULL
   AND mo.expires_at <= $1
   AND NOT (
     mo.owner_table = 'generations'
     AND mo.owner_id IS NOT NULL
     AND (
       EXISTS (
         SELECT 1 FROM generations g
          WHERE g.id = mo.owner_id
            AND g.status = 'approved'
       )
       OR EXISTS (
         SELECT 1 FROM posts p
          WHERE p.generation_id = mo.owner_id
       )
     )
   )
   AND NOT (
     mo.owner_table = 'posts'
     AND mo.owner_id IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM posts p
        WHERE p.id = mo.owner_id
     )
   )
 ORDER BY mo.expires_at ASC
 LIMIT 500`;

async function collectFilesRecursive(dir: string, out: LocalFileEntry[]): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return;
    }
    throw err;
  }

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectFilesRecursive(fullPath, out);
    } else if (entry.isFile()) {
      try {
        const st = await stat(fullPath);
        out.push({ path: fullPath, size: st.size, mtimeMs: st.mtimeMs });
      } catch {
        // File vanished between readdir and stat.
      }
    }
  }
}

export async function defaultGetDiskStats(targetPath: string): Promise<DiskStats | null> {
  try {
    const fsStats = await statfs(targetPath);
    const totalBytes = Number(fsStats.blocks) * Number(fsStats.bsize);
    const freeBytes = Number(fsStats.bavail) * Number(fsStats.bsize);
    if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
      return null;
    }
    const freePct = (freeBytes / totalBytes) * 100;
    return { freeBytes, totalBytes, freePct };
  } catch {
    return null;
  }
}

/**
 * Reusable disk-guard check for download/ingest/video handlers (§6.8):
 * returns `true` if free space on `targetPath` is below `minFreePct` (default 15%).
 */
export async function checkLowDiskStop(
  targetPath: string,
  minFreePct = 15,
  getDiskStatsFn: (path: string) => Promise<DiskStats | null> = defaultGetDiskStats,
): Promise<{ lowDiskStop: boolean; diskFreePct: number | null }> {
  const stats = await getDiskStatsFn(targetPath);
  if (!stats) {
    return { lowDiskStop: false, diskFreePct: null };
  }
  return {
    lowDiskStop: stats.freePct < minFreePct,
    diskFreePct: Number(stats.freePct.toFixed(2)),
  };
}

export async function runCachePrune(deps: CachePruneDeps): Promise<CachePruneResult> {
  const now = (deps.now ?? (() => new Date()))();
  const nowMs = now.getTime();
  const { cfg, pool, mediaStore, logger } = deps;
  const getDiskStatsFn = deps.getDiskStats ?? defaultGetDiskStats;

  const dirTtls: Array<{ subDir: string; ttlDays: number }> = [
    { subDir: 'slack-files', ttlDays: cfg.CACHE_SLACK_FILES_TTL_DAYS },
    { subDir: 'exports', ttlDays: cfg.CACHE_EXPORTS_TTL_DAYS },
    { subDir: 'http', ttlDays: cfg.CACHE_HTTP_TTL_DAYS },
    { subDir: 'video', ttlDays: cfg.CACHE_VIDEO_TTL_DAYS },
  ];

  let localDeletedByTtl = 0;
  let localDeletedByBudget = 0;
  let localFreedBytes = 0;
  const survivors: LocalFileEntry[] = [];

  // 1. Per-directory TTL pruning
  for (const { subDir, ttlDays } of dirTtls) {
    const dirPath = join(cfg.CACHE_ROOT, subDir);
    const files: LocalFileEntry[] = [];
    await collectFilesRecursive(dirPath, files);
    const cutoffMs = nowMs - ttlDays * 86_400_000;

    for (const file of files) {
      if (file.mtimeMs < cutoffMs) {
        try {
          await unlink(file.path);
          localDeletedByTtl += 1;
          localFreedBytes += file.size;
        } catch (err) {
          logger.warn('cache_prune_unlink_failed', { path: file.path, err });
        }
      } else {
        survivors.push(file);
      }
    }
  }

  // 2. Enforce total local cache budget (default 10 GB), oldest-first
  const maxBytes = Math.floor(cfg.CACHE_MAX_GB * 1024 * 1024 * 1024);
  let totalBytes = survivors.reduce((acc, f) => acc + f.size, 0);
  if (totalBytes > maxBytes) {
    survivors.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const file of survivors) {
      if (totalBytes <= maxBytes) break;
      try {
        await unlink(file.path);
        totalBytes -= file.size;
        localDeletedByBudget += 1;
        localFreedBytes += file.size;
      } catch (err) {
        logger.warn('cache_prune_budget_unlink_failed', { path: file.path, err });
      }
    }
  }

  // 3. Free disk check (< 15% triggers low-disk stop + #wfdj-ops alert)
  const diskCheck = await checkLowDiskStop(
    cfg.CACHE_ROOT,
    cfg.DISK_FREE_MIN_PCT,
    getDiskStatsFn,
  );
  if (diskCheck.lowDiskStop) {
    await recordIncident(pool, {
      severity: 'warn',
      source: 'worker',
      dedupeKey: 'disk:low_free_space',
      message: `Low disk space on ttt-ci (${diskCheck.diskFreePct}% free < ${cfg.DISK_FREE_MIN_PCT}% minimum). New downloads stopped.`,
      payload: {
        cache_root: cfg.CACHE_ROOT,
        disk_free_pct: diskCheck.diskFreePct,
        min_free_pct: cfg.DISK_FREE_MIN_PCT,
      },
    });
    logger.warn('cache_prune_low_disk_stop', {
      diskFreePct: diskCheck.diskFreePct,
      minFreePct: cfg.DISK_FREE_MIN_PCT,
    });
  }

  // 4. Prune expired R2 media_objects (never touching approved or posted owners)
  const expiredRes = await pool.query<{
    id: string;
    uri: string;
    owner_table: string;
    owner_id: string | null;
    kind: string;
  }>(EXPIRED_R2_MEDIA_SQL, [now.toISOString()]);

  let r2DeletedCount = 0;
  let r2FailedCount = 0;

  for (const row of expiredRes.rows) {
    try {
      await mediaStore.delete(row.uri);
      await pool.query(
        `UPDATE media_objects
            SET deleted_at = $2
          WHERE id = $1
            AND deleted_at IS NULL`,
        [row.id, now.toISOString()],
      );
      r2DeletedCount += 1;
    } catch (err) {
      r2FailedCount += 1;
      logger.error('cache_prune_r2_delete_failed', {
        mediaObjectId: row.id,
        uri: row.uri,
        err,
      });
    }
  }

  const summary: CachePruneResult = {
    localDeletedByTtl,
    localDeletedByBudget,
    localFreedBytes,
    localRemainingBytes: totalBytes,
    diskFreePct: diskCheck.diskFreePct,
    lowDiskStop: diskCheck.lowDiskStop,
    r2DeletedCount,
    r2FailedCount,
  };

  logger.info('cache_prune_completed', { ...summary });
  return summary;
}

export function createCachePruneHandler(deps: CachePruneDeps): JobHandler {
  return async (ctx: JobContext): Promise<Record<string, unknown>> => {
    await ctx.progress('pruning_local_and_r2_caches');
    const summary = await runCachePrune(deps);
    return { ...summary };
  };
}

/**
 * Convenience alias matching Wave 4 export contract (`cachePruneHandler`).
 */
export const cachePruneHandler = createCachePruneHandler;
