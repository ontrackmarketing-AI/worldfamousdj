/**
 * Syncs `docs/agent-manual/*.md` into the `playbooks` table (splitting `##` headings
 * into ≤ 1,800-token chunks, skipping unchanged files via `content_hash` diff) and
 * enqueues `embed_entity` jobs for new/updated playbooks (WFDJ-PRD.md §6.5).
 */

import { existsSync, realpathSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import {
  closePool,
  createDbPool,
  createLogger,
  enqueueJob,
  loadWorkerConfig,
  sha256Hex,
  withTransaction,
} from '../shared/index.js';

export interface MarkdownChunk {
  heading: string | null;
  content: string;
  estimatedTokens: number;
}

/** Conservative token estimate (~4 chars per token). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Splits a markdown document on `##` headings so every emitted chunk is
 * ≤ `maxTokens` (default 1,800 per §6.5), preserving file order.
 */
export function splitMarkdownIntoChunks(markdown: string, maxTokens = 1800): MarkdownChunk[] {
  const normalized = markdown.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const lines = normalized.split('\n');
  const rawSections: Array<{ heading: string | null; lines: string[] }> = [];
  let current: { heading: string | null; lines: string[] } = { heading: null, lines: [] };

  for (const line of lines) {
    const h2 = /^##\s+(.+)$/.exec(line);
    if (h2) {
      if (current.lines.some((l) => l.trim().length > 0)) {
        rawSections.push(current);
      }
      current = { heading: h2[1]!.trim(), lines: [line] };
    } else {
      current.lines.push(line);
    }
  }
  if (current.lines.some((l) => l.trim().length > 0)) {
    rawSections.push(current);
  }

  const maxChars = Math.max(200, maxTokens * 4);
  const chunks: MarkdownChunk[] = [];

  for (const section of rawSections) {
    const full = section.lines.join('\n').trim();
    if (!full) continue;

    if (estimateTokens(full) <= maxTokens) {
      chunks.push({
        heading: section.heading,
        content: full,
        estimatedTokens: estimateTokens(full),
      });
      continue;
    }

    // Split oversized section along paragraph boundaries, falling back to hard char slicing.
    const paragraphs = full.split(/\n{2,}/);
    let buffer = '';
    for (const para of paragraphs) {
      const candidate = buffer ? `${buffer}\n\n${para}` : para;
      if (estimateTokens(candidate) <= maxTokens) {
        buffer = candidate;
      } else {
        if (buffer) {
          chunks.push({
            heading: section.heading,
            content: buffer,
            estimatedTokens: estimateTokens(buffer),
          });
          buffer = '';
        }
        if (estimateTokens(para) <= maxTokens) {
          buffer = para;
        } else {
          for (let offset = 0; offset < para.length; offset += maxChars) {
            const slice = para.slice(offset, offset + maxChars).trim();
            if (slice) {
              chunks.push({
                heading: section.heading,
                content: slice,
                estimatedTokens: estimateTokens(slice),
              });
            }
          }
        }
      }
    }
    if (buffer) {
      chunks.push({
        heading: section.heading,
        content: buffer,
        estimatedTokens: estimateTokens(buffer),
      });
    }
  }

  return chunks;
}

function extractTitle(markdown: string, fallbackName: string): string {
  const h1 = /^#\s+(.+)$/m.exec(markdown);
  if (h1) return h1[1]!.trim();
  return fallbackName.replace(/\.md$/i, '');
}

function derivePlaybookCode(filename: string, prefix = 'manual'): string {
  const base = basename(filename, '.md')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${prefix}.${base}`;
}

function shouldSkipCorpusFile(filename: string): boolean {
  const upper = filename.toUpperCase();
  return (
    upper.endsWith('-PROMPTS.MD') ||
    upper.endsWith('-REVIEW-BRIEF.MD') ||
    upper.endsWith('-ARCHITECTURE.MD')
  );
}

export interface SyncPlaybooksOptions {
  manualDir?: string;
  extraDirs?: Array<{ dir: string; prefix: string }>;
  repoRoot?: string;
  maxTokensPerChunk?: number;
}

export interface SyncPlaybooksResult {
  scanned: number;
  upserted: number;
  unchanged: number;
  enqueuedJobIds: string[];
}

export async function syncPlaybooks(
  pool: pg.Pool,
  options: SyncPlaybooksOptions = {},
): Promise<SyncPlaybooksResult> {
  const repoRoot = options.repoRoot ?? resolve(process.cwd());
  const maxTokens = options.maxTokensPerChunk ?? 1800;

  const sources: Array<{ dir: string; prefix: string }> = options.manualDir
    ? [{ dir: options.manualDir, prefix: 'manual' }]
    : [
        { dir: join(repoRoot, 'docs', 'agent-manual'), prefix: 'manual' },
        { dir: join(repoRoot, 'docs', 'knowledge-base'), prefix: 'kb' },
        { dir: join(repoRoot, 'docs', 'whitepapers'), prefix: 'wp' },
      ];
  if (options.extraDirs) {
    sources.push(...options.extraDirs);
  }

  const filesToSync: Array<{ absPath: string; filename: string; prefix: string }> = [];
  for (const src of sources) {
    if (!existsSync(src.dir)) continue;
    const entries = (await readdir(src.dir))
      .filter((f) => f.toLowerCase().endsWith('.md') && !shouldSkipCorpusFile(f))
      .sort((a, b) => a.localeCompare(b));
    for (const filename of entries) {
      filesToSync.push({ absPath: join(src.dir, filename), filename, prefix: src.prefix });
    }
  }

  let upserted = 0;
  let unchanged = 0;
  const enqueuedJobIds: string[] = [];

  for (const { absPath, filename, prefix } of filesToSync) {
    const body = await readFile(absPath, 'utf8');
    const contentHash = sha256Hex(body);
    const code = derivePlaybookCode(filename, prefix);
    const title = extractTitle(body, filename);
    const sourcePath = relative(repoRoot, absPath).replace(/\\/g, '/');
    const chunks = splitMarkdownIntoChunks(body, maxTokens);

    const existingRes = await pool.query<{ id: string; content_hash: string | null }>(
      `SELECT id, content_hash FROM playbooks WHERE code = $1 LIMIT 1`,
      [code],
    );
    if (existingRes.rows[0]?.content_hash === contentHash) {
      unchanged += 1;
      continue;
    }

    const jobId = await withTransaction(pool, async (client) => {
      const upRes = await client.query<{ id: string }>(
        `INSERT INTO playbooks (code, title, body, source_path, content_hash, version, active, metadata)
         VALUES ($1, $2, $3, $4, $5, 1, true, $6::jsonb)
         ON CONFLICT (code)
         DO UPDATE SET
           title = EXCLUDED.title,
           body = EXCLUDED.body,
           source_path = EXCLUDED.source_path,
           content_hash = EXCLUDED.content_hash,
           version = playbooks.version + 1,
           active = true,
           metadata = EXCLUDED.metadata,
           updated_at = now()
         RETURNING id`,
        [
          code,
          title,
          body,
          sourcePath,
          contentHash,
          JSON.stringify({ chunk_count: chunks.length }),
        ],
      );
      const playbookId = upRes.rows[0]!.id;

      const enq = await enqueueJob(client, {
        jobType: 'embed_entity',
        payload: {
          source_table: 'playbooks',
          source_id: playbookId,
          modality: 'text',
        },
        idempotencyKey: `embed:playbooks:${playbookId}:${contentHash.slice(0, 16)}`,
        actorType: 'system',
        actorId: 'wfdj-worker',
      });
      return enq.job.id;
    });

    upserted += 1;
    enqueuedJobIds.push(jobId);
  }

  return {
    scanned: filesToSync.length,
    upserted,
    unchanged,
    enqueuedJobIds,
  };
}

function canonicalPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

// CLI entrypoint (`npm run sync:playbooks`)
const isDirectRun =
  process.argv[1] !== undefined &&
  canonicalPath(process.argv[1]) === canonicalPath(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const logger = createLogger('sync-playbooks');
  const cfg = loadWorkerConfig();
  const pool = createDbPool(cfg.DATABASE_URL, logger, {
    applicationName: 'wfdj-sync-playbooks',
    stub: cfg.WFDJ_STUB,
  });

  syncPlaybooks(pool)
    .then((result) => {
      logger.info('sync_playbooks_complete', { ...result });
    })
    .catch((err) => {
      logger.error('sync_playbooks_failed', { err });
      process.exitCode = 1;
    })
    .finally(() => closePool(pool, logger));
}
