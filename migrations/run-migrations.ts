import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from 'pg';

export interface MigrationFile {
  version: string;
  filename: string;
  filePath: string;
  sql: string;
  checksum: string;
  noTransaction: boolean;
}

export type MigrationState = 'applied' | 'pending' | 'checksum_mismatch';

export interface MigrationStatusEntry {
  version: string;
  filename: string;
  state: MigrationState;
  noTransaction: boolean;
  expectedChecksum: string;
  appliedChecksum: string | null;
  appliedAt: Date | null;
}

export interface RunMigrationsOptions {
  connectionString?: string;
  migrationsDir?: string;
  dryRun?: boolean;
  statusOnly?: boolean;
  allowPooled?: boolean;
  logger?: (message: string) => void;
}

export interface RunMigrationsResult {
  applied: string[];
  skipped: string[];
  baselined: string[];
  entries: MigrationStatusEntry[];
  dryRun: boolean;
}

export class PooledConnectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PooledConnectionError';
  }
}

export class MigrationChecksumError extends Error {
  readonly version: string;
  readonly expectedChecksum: string;
  readonly actualChecksum: string;

  constructor(version: string, expectedChecksum: string, actualChecksum: string) {
    super(
      `Checksum mismatch for applied migration ${version}: database has ${actualChecksum}, file has ${expectedChecksum}. Refusing to proceed.`
    );
    this.name = 'MigrationChecksumError';
    this.version = version;
    this.expectedChecksum = expectedChecksum;
    this.actualChecksum = actualChecksum;
  }
}

export class BaselineFingerprintError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BaselineFingerprintError';
  }
}

const MIGRATION_FILE_RE = /^(\d{4}_.+)\.sql$/;
const BASELINE_MAX_NUMBER = 12;
const BASELINE_EXPECTED_TABLES = 63;
const BASELINE_EXPECTED_ENUMS = 25;
const BASELINE_SENTINEL_TABLES = [
  'genres',
  'songs',
  'planning_sessions',
  'generations',
  'feedback_events',
  'official_sounds',
  'embedding_registry',
  'jobs',
  'judges',
  'gpu_sessions',
  'library_assets',
  'goals',
  'ops_incidents',
  'cost_daily',
] as const;

export function normalizeSql(sql: string): string {
  const withoutBom = sql.startsWith('\uFEFF') ? sql.slice(1) : sql;
  return withoutBom.replace(/\r\n/g, '\n');
}

export function computeMigrationChecksum(sql: string): string {
  return crypto.createHash('sha256').update(normalizeSql(sql), 'utf8').digest('hex');
}

export function hasNoTransactionHeader(sql: string): boolean {
  const normalized = normalizeSql(sql);
  const newlineIdx = normalized.indexOf('\n');
  const firstLine = (newlineIdx === -1 ? normalized : normalized.slice(0, newlineIdx)).trim();
  return firstLine === '-- wfdj:no-transaction';
}

export function isPooledDatabaseUrl(connectionString: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(connectionString);
  } catch {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  if (host.includes('-pooler.') || host.endsWith('-pooler')) {
    return true;
  }

  const pgbouncer = parsed.searchParams.get('pgbouncer');
  if (pgbouncer && pgbouncer.toLowerCase() !== 'false' && pgbouncer !== '0') {
    return true;
  }

  const poolMode = parsed.searchParams.get('pool_mode');
  if (poolMode && poolMode.trim().length > 0) {
    return true;
  }

  return false;
}

/**
 * Splits a SQL script into top-level executable statements while preserving
 * single-quoted strings, double-quoted identifiers, nested block comments,
 * line comments, and PostgreSQL dollar-quoted blocks ($tag$...$tag$).
 */
export function splitSqlStatements(sql: string): string[] {
  const text = normalizeSql(sql);
  const statements: string[] = [];
  let current = '';
  let i = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let blockCommentDepth = 0;
  let dollarTag: string | null = null;

  const hasExecutableSql = (stmt: string): boolean => {
    const stripped = stmt
      .replace(/--[^\n]*/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .trim();
    return stripped.length > 0;
  };

  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1] ?? '';

    if (dollarTag !== null) {
      if (text.startsWith(dollarTag, i)) {
        current += dollarTag;
        i += dollarTag.length;
        dollarTag = null;
        continue;
      }
      current += ch;
      i += 1;
      continue;
    }

    if (blockCommentDepth > 0) {
      if (ch === '/' && next === '*') {
        blockCommentDepth += 1;
        current += '/*';
        i += 2;
        continue;
      }
      if (ch === '*' && next === '/') {
        blockCommentDepth -= 1;
        current += '*/';
        i += 2;
        continue;
      }
      current += ch;
      i += 1;
      continue;
    }

    if (inSingleQuote) {
      current += ch;
      if (ch === "'" && next === "'") {
        current += next;
        i += 2;
        continue;
      }
      if (ch === "'") {
        inSingleQuote = false;
      }
      i += 1;
      continue;
    }

    if (inDoubleQuote) {
      current += ch;
      if (ch === '"' && next === '"') {
        current += next;
        i += 2;
        continue;
      }
      if (ch === '"') {
        inDoubleQuote = false;
      }
      i += 1;
      continue;
    }

    if (ch === '-' && next === '-') {
      const end = text.indexOf('\n', i);
      if (end === -1) {
        current += text.slice(i);
        break;
      }
      current += text.slice(i, end + 1);
      i = end + 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      blockCommentDepth = 1;
      current += '/*';
      i += 2;
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      current += ch;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inDoubleQuote = true;
      current += ch;
      i += 1;
      continue;
    }

    if (ch === '$') {
      const tagMatch = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(text.slice(i));
      if (tagMatch) {
        dollarTag = tagMatch[0];
        current += dollarTag;
        i += dollarTag.length;
        continue;
      }
    }

    if (ch === ';') {
      const trimmed = current.trim();
      if (hasExecutableSql(trimmed)) {
        statements.push(trimmed);
      }
      current = '';
      i += 1;
      continue;
    }

    current += ch;
    i += 1;
  }

  const tail = current.trim();
  if (hasExecutableSql(tail)) {
    statements.push(tail);
  }

  return statements;
}

export function defaultMigrationsDir(): string {
  return path.dirname(fileURLToPath(import.meta.url));
}

export function loadMigrationFiles(dir: string = defaultMigrationsDir()): MigrationFile[] {
  const names = fs
    .readdirSync(dir)
    .filter((name) => MIGRATION_FILE_RE.test(name))
    .sort((a, b) => a.localeCompare(b, 'en'));

  return names.map((filename) => {
    const filePath = path.join(dir, filename);
    const raw = fs.readFileSync(filePath, 'utf8');
    const sql = normalizeSql(raw);
    const version = filename.replace(/\.sql$/, '');
    return {
      version,
      filename,
      filePath,
      sql,
      checksum: computeMigrationChecksum(sql),
      noTransaction: hasNoTransactionHeader(sql),
    };
  });
}

function migrationNumber(version: string): number {
  return Number.parseInt(version.slice(0, 4), 10);
}

interface AppliedRow {
  version: string;
  applied_at: Date;
  checksum: string;
}

async function readAppliedMigrations(
  client: Client
): Promise<{ tableExists: boolean; rows: Map<string, AppliedRow> }> {
  const reg = await client.query<{ oid: string | null }>(
    `SELECT to_regclass('public.schema_migrations')::text AS oid`
  );
  if (!reg.rows[0]?.oid) {
    return { tableExists: false, rows: new Map() };
  }

  const res = await client.query<AppliedRow>(
    `SELECT version, applied_at, checksum FROM schema_migrations ORDER BY version ASC`
  );
  const rows = new Map<string, AppliedRow>();
  for (const row of res.rows) {
    rows.set(row.version, row);
  }
  return { tableExists: true, rows };
}

async function detectPreExistingBaseline(client: Client): Promise<{
  hasTables: boolean;
  tableCount: number;
  enumCount: number;
  missingSentinels: string[];
}> {
  const [tablesRes, enumsRes] = await Promise.all([
    client.query<{ table_name: string }>(
      `SELECT tablename AS table_name
         FROM pg_tables
        WHERE schemaname = 'public'
          AND tablename <> 'schema_migrations'`
    ),
    client.query<{ enum_count: string }>(
      `SELECT count(*)::text AS enum_count
         FROM pg_type t
         JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'public'
          AND t.typtype = 'e'`
    ),
  ]);

  const tableSet = new Set(tablesRes.rows.map((r) => r.table_name));
  const missingSentinels = BASELINE_SENTINEL_TABLES.filter((t) => !tableSet.has(t));
  return {
    hasTables: tableSet.size > 0,
    tableCount: tableSet.size,
    enumCount: Number.parseInt(enumsRes.rows[0]?.enum_count ?? '0', 10),
    missingSentinels,
  };
}

export async function runMigrations(
  options: RunMigrationsOptions = {}
): Promise<RunMigrationsResult> {
  const log = options.logger ?? ((msg: string) => console.log(msg));
  const connectionString = options.connectionString ?? process.env.DATABASE_URL_DIRECT;
  const dryRun = options.dryRun ?? false;
  const statusOnly = options.statusOnly ?? false;
  const allowPooled = options.allowPooled ?? false;

  if (!connectionString || connectionString.trim().length === 0) {
    throw new Error(
      'DATABASE_URL_DIRECT is required for running migrations (never use a pooled connection string).'
    );
  }

  if (!allowPooled && isPooledDatabaseUrl(connectionString)) {
    throw new PooledConnectionError(
      'Refusing to run migrations against a pooled database URL. Use DATABASE_URL_DIRECT (non-pooled) or pass --allow-pooled for local dev.'
    );
  }

  const files = loadMigrationFiles(options.migrationsDir);
  if (files.length === 0) {
    throw new Error(`No migration SQL files found in ${options.migrationsDir ?? defaultMigrationsDir()}`);
  }

  const client = new Client({ connectionString });
  await client.connect();

  try {
    let { tableExists, rows: appliedMap } = await readAppliedMigrations(client);

    // Ensure schema_migrations exists when mutating
    if (!tableExists && !dryRun && !statusOnly) {
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version    text        PRIMARY KEY,
          applied_at timestamptz NOT NULL DEFAULT now(),
          checksum   text        NOT NULL
        );
      `);
      tableExists = true;
    }

    const baselined: string[] = [];

    // Baseline fingerprint check when schema_migrations has zero rows on an existing 0001-0012 DB
    if (appliedMap.size === 0) {
      const fp = await detectPreExistingBaseline(client);
      if (fp.hasTables) {
        const matchesBase =
          fp.tableCount >= BASELINE_EXPECTED_TABLES &&
          fp.enumCount >= BASELINE_EXPECTED_ENUMS &&
          fp.missingSentinels.length === 0;

        if (!matchesBase) {
          throw new BaselineFingerprintError(
            `Database contains ${fp.tableCount} public tables and ${fp.enumCount} enums without schema_migrations history, ` +
              `which does not match the 0001-0012 baseline (>=${BASELINE_EXPECTED_TABLES} tables, >=${BASELINE_EXPECTED_ENUMS} enums; ` +
              `missing sentinels: ${fp.missingSentinels.join(', ') || 'none'}). Refusing to guess.`
          );
        }

        const baseFiles = files.filter((f) => migrationNumber(f.version) <= BASELINE_MAX_NUMBER);
        if (!dryRun && !statusOnly) {
          await client.query('BEGIN');
          try {
            for (const bf of baseFiles) {
              await client.query(
                `INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2) ON CONFLICT (version) DO NOTHING`,
                [bf.version, bf.checksum]
              );
              appliedMap.set(bf.version, {
                version: bf.version,
                applied_at: new Date(),
                checksum: bf.checksum,
              });
              baselined.push(bf.version);
            }
            await client.query('COMMIT');
            log(`Baselined ${baselined.length} pre-existing Phase 0 migrations (0001-0012).`);
          } catch (err) {
            await client.query('ROLLBACK');
            throw err;
          }
        } else {
          for (const bf of baseFiles) {
            baselined.push(bf.version);
          }
          log(
            `[dry-run] Would baseline ${baselined.length} pre-existing Phase 0 migrations (0001-0012).`
          );
        }
      }
    }

    // Build status & verify checksums before applying anything
    const entries: MigrationStatusEntry[] = [];
    let firstMismatch: MigrationChecksumError | null = null;

    for (const file of files) {
      const existing = appliedMap.get(file.version);
      if (existing) {
        const matches = existing.checksum === file.checksum;
        entries.push({
          version: file.version,
          filename: file.filename,
          state: matches ? 'applied' : 'checksum_mismatch',
          noTransaction: file.noTransaction,
          expectedChecksum: file.checksum,
          appliedChecksum: existing.checksum,
          appliedAt: existing.applied_at,
        });
        if (!matches && firstMismatch === null) {
          firstMismatch = new MigrationChecksumError(
            file.version,
            file.checksum,
            existing.checksum
          );
        }
      } else {
        entries.push({
          version: file.version,
          filename: file.filename,
          state: 'pending',
          noTransaction: file.noTransaction,
          expectedChecksum: file.checksum,
          appliedChecksum: null,
          appliedAt: null,
        });
      }
    }

    if (statusOnly) {
      return {
        applied: [],
        skipped: entries.filter((e) => e.state === 'applied').map((e) => e.version),
        baselined,
        entries,
        dryRun: true,
      };
    }

    if (firstMismatch !== null) {
      throw firstMismatch;
    }

    const applied: string[] = [];
    const skipped: string[] = [];
    const baselinedSet = new Set(baselined);

    for (const file of files) {
      if (appliedMap.has(file.version) || baselinedSet.has(file.version)) {
        skipped.push(file.version);
        continue;
      }

      if (dryRun) {
        log(
          `[dry-run] Would apply ${file.filename} (${file.noTransaction ? 'no-transaction' : 'single-transaction'})`
        );
        applied.push(file.version);
        continue;
      }

      log(
        `Applying ${file.filename} (${file.noTransaction ? 'no-transaction' : 'single-transaction'})...`
      );

      if (file.noTransaction) {
        const stmts = splitSqlStatements(file.sql);
        for (const stmt of stmts) {
          await client.query(stmt);
        }
        await client.query(
          `INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)`,
          [file.version, file.checksum]
        );
      } else {
        await client.query('BEGIN');
        try {
          await client.query(file.sql);
          await client.query(
            `INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)`,
            [file.version, file.checksum]
          );
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        }
      }

      applied.push(file.version);
    }

    return { applied, skipped, baselined, entries, dryRun };
  } finally {
    await client.end();
  }
}

interface CliFlags {
  dryRun: boolean;
  statusOnly: boolean;
  allowPooled: boolean;
  migrationsDir?: string;
  help: boolean;
}

function parseCliArgs(argv: string[]): CliFlags {
  const flags: CliFlags = {
    dryRun: false,
    statusOnly: false,
    allowPooled: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      flags.dryRun = true;
    } else if (arg === '--status') {
      flags.statusOnly = true;
    } else if (arg === '--allow-pooled') {
      flags.allowPooled = true;
    } else if (arg === '--dir') {
      const next = argv[i + 1];
      if (!next) {
        throw new Error('--dir requires a path argument');
      }
      flags.migrationsDir = path.resolve(next);
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      flags.help = true;
    } else {
      throw new Error(`Unknown CLI flag: ${arg}`);
    }
  }

  return flags;
}

async function cliMain(): Promise<void> {
  // Load .env only in CLI mode so programmatic imports remain side-effect-free
  await import('dotenv/config');

  const flags = parseCliArgs(process.argv.slice(2));
  if (flags.help) {
    console.log(
      [
        'Usage: tsx migrations/run-migrations.ts [options]',
        '',
        'Environment:',
        '  DATABASE_URL_DIRECT   Direct (non-pooled) PostgreSQL connection string',
        '',
        'Options:',
        '  --status              Print migration status table (read-only)',
        '  --dry-run             Verify checksums and list pending migrations (read-only)',
        '  --allow-pooled        Permit pooled URLs (local dev only)',
        '  --dir <path>          Override migrations directory',
        '  -h, --help            Show help',
      ].join('\n')
    );
    return;
  }

  const result = await runMigrations({
    migrationsDir: flags.migrationsDir,
    dryRun: flags.dryRun,
    statusOnly: flags.statusOnly,
    allowPooled: flags.allowPooled,
  });

  if (flags.statusOnly) {
    let hasMismatch = false;
    for (const entry of result.entries) {
      if (entry.state === 'checksum_mismatch') {
        hasMismatch = true;
      }
      const mode = entry.noTransaction ? 'no-tx' : 'tx   ';
      console.log(
        `${entry.state.padEnd(18)} ${mode}  ${entry.version}  ${entry.expectedChecksum.slice(0, 12)}`
      );
    }
    if (hasMismatch) {
      process.exitCode = 1;
    }
    return;
  }

  console.log(
    `Done: ${result.applied.length} applied, ${result.skipped.length} skipped, ${result.baselined.length} baselined${result.dryRun ? ' (dry-run)' : ''}.`
  );
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectExecution) {
  cliMain().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Migration runner failed: ${message}`);
    process.exit(1);
  });
}
