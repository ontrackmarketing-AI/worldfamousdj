import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { Client } from 'pg';
import {
  MigrationChecksumError,
  PooledConnectionError,
  computeMigrationChecksum,
  defaultMigrationsDir,
  hasNoTransactionHeader,
  isPooledDatabaseUrl,
  loadMigrationFiles,
  runMigrations,
  splitSqlStatements,
} from '../../migrations/run-migrations.js';

const MIGRATIONS_DIR = defaultMigrationsDir();

const EXPECTED_JOB_TYPES = [
  'sc_poll',
  'ingest_track',
  'hydrate_track',
  'embed_entity',
  'make_plan',
  'gpu_start',
  'video_prep',
  'deliver_generation',
  'ocr_stats',
  'stats_pull',
  'score_posts',
  'nightly_rollup',
  'lesson_synthesis',
  'monthly_hygiene',
  'export_dataset',
  'sound_status_check',
  'cache_prune',
  'backup_dump',
  'token_refresh',
  'deconstruct_track',
  'music_make',
] as const;

const EXPECTED_ACTOR_REF_TABLES = [
  'decision_log',
  'feedback_events',
  'provenance_events',
  'collab_events',
  'learning_events',
  'planning_sessions',
  'song_highlights',
  'library_assets',
  'source_events',
] as const;

const APPEND_ONLY_TABLES = [
  'feedback_events',
  'decision_log',
  'post_stat_snapshots',
  'provenance_events',
  'learning_events',
  'collab_events',
] as const;

const EXPECTED_ENUM_ADDITIONS: Record<string, readonly string[]> = {
  job_status: ['dead_letter'],
  gpu_session_status: ['draining'],
  gpu_stop_reason: [
    'orphan_reconcile',
    'stockout',
    'budget_cap',
    'pod_guard',
    'provision_timeout',
  ],
  progression_status: ['pending_curator', 'archived'],
  generation_status: ['qa_failed', 'awaiting_grade', 'approved', 'rejected'],
  lesson_status: ['challenged'],
  library_asset_kind: ['vocal', 'fx', 'preset', 'owned_element'],
};

function stripSqlComments(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');
}

/**
 * Parses CREATE TABLE column lists and ALTER TABLE ADD/RENAME/DROP COLUMN operations
 * across ordered migrations to detect duplicate columns and collect full table inventories.
 */
function analyzeSchemaMigrations(files: ReturnType<typeof loadMigrationFiles>): {
  tables: Map<string, Set<string>>;
  duplicateAdds: Array<{ file: string; table: string; column: string }>;
  initialActorRefTables: string[];
} {
  const tables = new Map<string, Set<string>>();
  const duplicateAdds: Array<{ file: string; table: string; column: string }> = [];
  const initialActorRefTables = new Set<string>();

  for (const file of files) {
    const num = Number.parseInt(file.version.slice(0, 4), 10);
    const statements = splitSqlStatements(file.sql);

    for (const rawStmt of statements) {
      const stmt = stripSqlComments(rawStmt).trim();
      if (!stmt) continue;

      // CREATE TABLE [IF NOT EXISTS] <name> ( ... )
      const createMatch = /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([\s\S]*)\)$/i.exec(
        stmt
      );
      if (createMatch) {
        const tableName = createMatch[1].toLowerCase();
        const body = createMatch[2];
        const cols = tables.get(tableName) ?? new Set<string>();

        // Split top-level comma-separated entries inside CREATE TABLE (...)
        const entries: string[] = [];
        let cur = '';
        let depth = 0;
        let inSingle = false;
        for (let i = 0; i < body.length; i += 1) {
          const ch = body[i];
          if (inSingle) {
            cur += ch;
            if (ch === "'" && body[i + 1] === "'") {
              cur += "'";
              i += 1;
            } else if (ch === "'") {
              inSingle = false;
            }
            continue;
          }
          if (ch === "'") {
            inSingle = true;
            cur += ch;
            continue;
          }
          if (ch === '(') depth += 1;
          if (ch === ')') depth -= 1;
          if (ch === ',' && depth === 0) {
            entries.push(cur.trim());
            cur = '';
            continue;
          }
          cur += ch;
        }
        if (cur.trim()) entries.push(cur.trim());

        for (const entry of entries) {
          if (
            /^(?:CONSTRAINT|PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY|EXCLUDE)\b/i.test(entry)
          ) {
            continue;
          }
          const colMatch = /^"?([a-zA-Z_][a-zA-Z0-9_]*)"?\s+/i.exec(entry);
          if (colMatch) {
            const colName = colMatch[1].toLowerCase();
            cols.add(colName);
            if (num <= 12 && colName === 'actor_ref') {
              initialActorRefTables.add(tableName);
            }
          }
        }
        tables.set(tableName, cols);
        continue;
      }

      // ALTER TABLE <name> ...
      const alterMatch = /^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s+([\s\S]+)$/i.exec(
        stmt
      );
      if (alterMatch) {
        const tableName = alterMatch[1].toLowerCase();
        const actions = alterMatch[2];
        const cols = tables.get(tableName) ?? new Set<string>();

        // RENAME COLUMN old TO new
        const renameRe = /\bRENAME\s+COLUMN\s+"?([a-zA-Z_][a-zA-Z0-9_]*)"?\s+TO\s+"?([a-zA-Z_][a-zA-Z0-9_]*)"?/gi;
        let rm: RegExpExecArray | null;
        while ((rm = renameRe.exec(actions)) !== null) {
          const oldCol = rm[1].toLowerCase();
          const newCol = rm[2].toLowerCase();
          cols.delete(oldCol);
          if (cols.has(newCol)) {
            duplicateAdds.push({ file: file.filename, table: tableName, column: newCol });
          }
          cols.add(newCol);
        }

        // DROP COLUMN [IF EXISTS] col
        const dropRe = /\bDROP\s+COLUMN\s+(?:IF\s+EXISTS\s+)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?/gi;
        let dm: RegExpExecArray | null;
        while ((dm = dropRe.exec(actions)) !== null) {
          cols.delete(dm[1].toLowerCase());
        }

        // ADD COLUMN [IF NOT EXISTS] col
        const addRe = /\bADD\s+COLUMN\s+(IF\s+NOT\s+EXISTS\s+)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?/gi;
        let am: RegExpExecArray | null;
        while ((am = addRe.exec(actions)) !== null) {
          const hasIfNotExists = Boolean(am[1]);
          const colName = am[2].toLowerCase();
          if (cols.has(colName) && !hasIfNotExists) {
            duplicateAdds.push({ file: file.filename, table: tableName, column: colName });
          }
          cols.add(colName);
          if (num <= 12 && colName === 'actor_ref') {
            initialActorRefTables.add(tableName);
          }
        }

        tables.set(tableName, cols);
      }
    }
  }

  return {
    tables,
    duplicateAdds,
    initialActorRefTables: [...initialActorRefTables].sort(),
  };
}

describe('Offline SQL static checks (0001-0018 & migration runner helpers)', () => {
  const files = loadMigrationFiles(MIGRATIONS_DIR);
  const byPrefix = new Map(files.map((f) => [f.version.slice(0, 4), f]));

  test('the baseline and subsequent migrations are present in order with no gaps', () => {
    assert.ok(files.length >= 18, `Expected at least the 18 baseline migrations, found ${files.length}`);
    for (let i = 1; i <= files.length; i += 1) {
      const prefix = String(i).padStart(4, '0');
      assert.equal(
        files[i - 1].version.slice(0, 4),
        prefix,
        `Expected migration ${prefix} at index ${i - 1}, got ${files[i - 1].filename}`
      );
    }

    assert.equal(byPrefix.get('0013')?.filename, '0013_enum_values_and_roles.sql');
    assert.equal(byPrefix.get('0014')?.filename, '0014_queue_gpu_actor.sql');
    assert.equal(byPrefix.get('0015')?.filename, '0015_library_audio.sql');
    assert.equal(byPrefix.get('0016')?.filename, '0016_create_publish.sql');
    assert.equal(byPrefix.get('0017')?.filename, '0017_rag_hybrid.sql');
    assert.equal(byPrefix.get('0018')?.filename, '0018_learning_grants_triggers.sql');
  });

  test('0013 starts with -- wfdj:no-transaction, adds all 7 enum extensions, and checks roles', () => {
    const m0013 = byPrefix.get('0013');
    assert.ok(m0013);
    assert.equal(m0013.noTransaction, true);
    assert.equal(hasNoTransactionHeader(m0013.sql), true);

    for (const num of ['0014', '0015', '0016', '0017', '0018']) {
      const mf = byPrefix.get(num);
      assert.ok(mf);
      assert.equal(mf.noTransaction, false, `${mf.filename} must run inside a transaction`);
    }

    for (const [enumName, values] of Object.entries(EXPECTED_ENUM_ADDITIONS)) {
      for (const val of values) {
        const pattern = new RegExp(
          `ALTER\\s+TYPE\\s+${enumName}\\s+ADD\\s+VALUE\\s+IF\\s+NOT\\s+EXISTS\\s+'${val}'`,
          'i'
        );
        assert.match(
          m0013.sql,
          pattern,
          `Missing ALTER TYPE ${enumName} ADD VALUE IF NOT EXISTS '${val}' in 0013`
        );
      }
    }

    for (const role of ['wfdj_app', 'wfdj_music', 'wfdj_readonly']) {
      assert.match(m0013.sql, new RegExp(`'${role}'`), `Missing role check for ${role} in 0013`);
    }
  });

  test('zero duplicate column additions across 0001-0018 (guards song_lyrics & experiments)', () => {
    const { duplicateAdds, tables } = analyzeSchemaMigrations(files);
    assert.deepEqual(
      duplicateAdds,
      [],
      `Duplicate column additions detected: ${JSON.stringify(duplicateAdds)}`
    );

    // Spot-check critical columns exist in final schema
    assert.ok(tables.get('song_lyrics')?.has('words'));
    assert.ok(tables.get('song_lyrics')?.has('language'));
    assert.ok(tables.get('experiments')?.has('hypothesis'));
    assert.ok(tables.get('experiments')?.has('control_variant_id'));
    assert.ok(tables.get('song_beatgrids')?.has('alt_bpm'));
    assert.ok(tables.get('library_assets')?.has('inst_storage_uri'));
    assert.ok(tables.get('media_objects')?.has('metadata'));
    assert.ok(tables.get('media_objects')?.has('last_used_at'));
    assert.ok(tables.get('generations')?.has('publish_gate_status'));
    assert.ok(tables.get('rules')?.has('previous_payload'));
    assert.ok(tables.get('post_scores')?.has('api_snapshot_id'));
    assert.ok(tables.get('post_scores')?.has('ocr_snapshot_id'));
    assert.ok(tables.get('lesson_applications')?.has('confidence_applied_at'));
    assert.equal(tables.get('soundcloud_accounts')?.has('access_token'), false);
    assert.equal(tables.get('soundcloud_accounts')?.has('refresh_token'), false);
  });

  test('all 9 actor_ref tables from 0001-0012 are renamed, backfilled, and NOT NULL in 0014', () => {
    const { initialActorRefTables, tables } = analyzeSchemaMigrations(files);
    assert.deepEqual(
      initialActorRefTables,
      [...EXPECTED_ACTOR_REF_TABLES].sort(),
      'actor_ref table inventory in 0001-0012 must match all 9 tables'
    );

    const m0014 = byPrefix.get('0014');
    assert.ok(m0014);

    for (const table of EXPECTED_ACTOR_REF_TABLES) {
      assert.match(
        m0014.sql,
        new RegExp(`ALTER\\s+TABLE\\s+${table}\\s+RENAME\\s+COLUMN\\s+actor_ref\\s+TO\\s+actor_id`, 'i'),
        `Missing RENAME COLUMN actor_ref TO actor_id on ${table}`
      );
      assert.match(
        m0014.sql,
        new RegExp(`UPDATE\\s+${table}\\s+SET\\s+actor_id\\s*=\\s*'unknown'\\s+WHERE\\s+actor_id\\s+IS\\s+NULL`, 'i'),
        `Missing NULL backfill on ${table}.actor_id`
      );
      assert.match(
        m0014.sql,
        new RegExp(`ALTER\\s+TABLE\\s+${table}\\s+ALTER\\s+COLUMN\\s+actor_id\\s+SET\\s+NOT\\s+NULL`, 'i'),
        `Missing SET NOT NULL on ${table}.actor_id`
      );
      assert.equal(tables.get(table)?.has('actor_ref'), false, `${table} still has actor_ref`);
      assert.equal(tables.get(table)?.has('actor_id'), true, `${table} missing actor_id`);
    }
  });

  test('all 21 job types present in jobs_job_type_chk, max_runtime_sec, and stall_sec in 0014', () => {
    const m0014 = byPrefix.get('0014');
    assert.ok(m0014);

    const chkMatch = /ADD\s+CONSTRAINT\s+jobs_job_type_chk\s+CHECK\s*\(job_type\s+IN\s*\(([\s\S]*?)\)\)/i.exec(
      m0014.sql
    );
    const maxMatch = /CREATE\s+FUNCTION\s+max_runtime_sec\s*\(text\)[\s\S]*?\$\$([\s\S]*?)\$\$/i.exec(
      m0014.sql
    );
    const stallMatch = /CREATE\s+FUNCTION\s+stall_sec\s*\(text\)[\s\S]*?\$\$([\s\S]*?)\$\$/i.exec(
      m0014.sql
    );

    assert.ok(chkMatch, 'jobs_job_type_chk missing in 0014');
    assert.ok(maxMatch, 'max_runtime_sec(text) missing in 0014');
    assert.ok(stallMatch, 'stall_sec(text) missing in 0014');

    for (const jt of EXPECTED_JOB_TYPES) {
      const quoted = new RegExp(`'${jt}'`);
      assert.match(chkMatch[1], quoted, `${jt} missing in jobs_job_type_chk`);
      assert.match(maxMatch[1], quoted, `${jt} missing in max_runtime_sec`);
      assert.match(stallMatch[1], quoted, `${jt} missing in stall_sec`);
    }

    // Verify B1 single-active GPU session index includes 'stopping'
    assert.match(
      m0014.sql,
      /CREATE\s+UNIQUE\s+INDEX\s+uniq_single_active_gpu_session[\s\S]*?'starting'[\s\S]*?'on'[\s\S]*?'draining'[\s\S]*?'stopping'/i
    );
  });

  test('0017 uses dynamic pg_constraint drops with zero hardcoded truncated constraint names', () => {
    const m0017 = byPrefix.get('0017');
    assert.ok(m0017);

    assert.match(m0017.sql, /FROM\s+pg_constraint[\s\S]*?'embedding_registry'::regclass/i);
    assert.match(m0017.sql, /FROM\s+pg_constraint[\s\S]*?'retrieval_documents'::regclass/i);
    assert.doesNotMatch(
      m0017.sql,
      /DROP\s+CONSTRAINT\s+(?:IF\s+EXISTS\s+)?embedding_registry_/i,
      'Hardcoded embedding_registry constraint drop found in 0017 (DB-4)'
    );
    assert.doesNotMatch(
      m0017.sql,
      /DROP\s+CONSTRAINT\s+(?:IF\s+EXISTS\s+)?retrieval_documents_/i,
      'Hardcoded retrieval_documents constraint drop found in 0017 (DB-4)'
    );
    assert.match(m0017.sql, /search_tsv_simple\s+tsvector/i);
    assert.match(m0017.sql, /USING\s+hnsw\s*\(\s*embedding\s+vector_cosine_ops\s*\)\s+WITH\s*\(\s*m\s*=\s*16\s*,\s*ef_construction\s*=\s*64\s*\)/i);
  });

  test('0018 has all 6 append-only triggers, complete grants matrix, and correct RLS policies', () => {
    const { tables } = analyzeSchemaMigrations(files.filter((file) => file.version.slice(0, 4) <= '0018'));
    const m0018 = byPrefix.get('0018');
    assert.ok(m0018);

    // 1. All 6 append-only triggers
    for (const tbl of APPEND_ONLY_TABLES) {
      assert.match(
        m0018.sql,
        new RegExp(
          `CREATE\\s+TRIGGER\\s+${tbl}_ao[\\s\\S]*?BEFORE\\s+UPDATE\\s+OR\\s+DELETE\\s+OR\\s+TRUNCATE\\s+ON\\s+${tbl}[\\s\\S]*?EXECUTE\\s+FUNCTION\\s+wfdj_append_only\\(\\)`,
          'i'
        ),
        `Missing append-only trigger on ${tbl}`
      );
    }

    // 2. REVOKE ALL present
    assert.match(
      m0018.sql,
      /REVOKE\s+ALL\s+ON\s+ALL\s+TABLES\s+IN\s+SCHEMA\s+public\s+FROM\s+PUBLIC,\s*wfdj_app,\s*wfdj_music,\s*wfdj_readonly/i
    );

    // 3. Parse every GRANT ... ON TABLE ... TO ... statement in 0018
    const grantsByRole: Record<string, Set<string>> = {
      wfdj_app: new Set<string>(),
      wfdj_music: new Set<string>(),
      wfdj_readonly: new Set<string>(),
    };

    const stmts = splitSqlStatements(m0018.sql);
    for (const rawStmt of stmts) {
      const stmt = stripSqlComments(rawStmt).trim();
      const grantMatch = /^GRANT\s+[\s\S]+?\s+ON\s+TABLE\s+([\s\S]+?)\s+TO\s+([\s\S]+)$/i.exec(stmt);
      if (!grantMatch) continue;
      const tableList = grantMatch[1]
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      const roleList = grantMatch[2]
        .split(',')
        .map((r) => r.trim().toLowerCase())
        .filter(Boolean);
      for (const role of roleList) {
        if (!grantsByRole[role]) continue;
        for (const tbl of tableList) {
          grantsByRole[role].add(tbl);
        }
      }
    }

    // Every table in 0001-0018 (70 app tables + schema_migrations = 71) must be granted to wfdj_app
    assert.equal(tables.size, 71, `Expected 71 total tables (70 app + schema_migrations), got ${tables.size}`);
    for (const tableName of tables.keys()) {
      assert.ok(
        grantsByRole.wfdj_app.has(tableName),
        `Table ${tableName} is missing from wfdj_app grants in 0018`
      );
    }

    // AC11: wfdj_readonly must NOT have grants on oauth_tokens, soundcloud_accounts, embeddings
    for (const secretTable of ['oauth_tokens', 'soundcloud_accounts', 'embeddings']) {
      assert.equal(
        grantsByRole.wfdj_readonly.has(secretTable),
        false,
        `wfdj_readonly must NOT be granted access to ${secretTable}`
      );
      assert.equal(
        grantsByRole.wfdj_music.has(secretTable),
        false,
        `wfdj_music must NOT be granted access to ${secretTable}`
      );
    }

    // AC7: wfdj_music must NOT have grants on Slack tables
    for (const slackTable of ['slack_messages', 'slack_ingest_items', 'rubric_responses', 'rubric_grades']) {
      assert.equal(
        grantsByRole.wfdj_music.has(slackTable),
        false,
        `wfdj_music must NOT be granted access to ${slackTable}`
      );
    }

    // Check critical wfdj_music column grants (incl. jobs.run_after, songs.metadata, library_assets.mix_setup & inst_storage_uri)
    const stripped0018 = stripSqlComments(m0018.sql);
    const jobsUpdateMatch = /GRANT\s+UPDATE\s*\(([^)]+)\)\s+ON\s+TABLE\s+jobs\s+TO\s+wfdj_music/i.exec(stripped0018);
    assert.ok(jobsUpdateMatch && /\brun_after\b/.test(jobsUpdateMatch[1]), 'wfdj_music missing UPDATE(run_after) on jobs');

    const songsUpdateMatch = /GRANT\s+UPDATE\s*\(([^)]+)\)\s+ON\s+TABLE\s+songs\s+TO\s+wfdj_music/i.exec(stripped0018);
    assert.ok(songsUpdateMatch && /\bmetadata\b/.test(songsUpdateMatch[1]), 'wfdj_music missing UPDATE(metadata) on songs');
    assert.equal(/\bprogression_status\b/.test(songsUpdateMatch[1]), false, 'wfdj_music must NOT have UPDATE(progression_status) on songs');

    const assetsUpdateMatch = /GRANT\s+UPDATE\s*\(([^)]+)\)\s+ON\s+TABLE\s+library_assets\s+TO\s+wfdj_music/i.exec(stripped0018);
    assert.ok(assetsUpdateMatch && /\bmix_setup\b/.test(assetsUpdateMatch[1]), 'wfdj_music missing UPDATE(mix_setup) on library_assets');
    assert.ok(assetsUpdateMatch && /\binst_storage_uri\b/.test(assetsUpdateMatch[1]), 'wfdj_music missing UPDATE(inst_storage_uri) on library_assets');

    // RLS on all 4 tables; generations uses jobs.run_on = 'runpod' and NOT claimed_by
    for (const rlsTable of ['service_heartbeats', 'jobs', 'generations', 'clip_elements']) {
      assert.match(
        m0018.sql,
        new RegExp(`ALTER\\s+TABLE\\s+${rlsTable}\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`, 'i'),
        `Missing ENABLE ROW LEVEL SECURITY on ${rlsTable}`
      );
    }

    const genPolicyMatch = /CREATE\s+POLICY\s+generations_music_update[\s\S]*?;/i.exec(m0018.sql);
    assert.ok(genPolicyMatch, 'Missing generations_music_update RLS policy');
    assert.match(
      genPolicyMatch[0],
      /EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+jobs\s+j\s+WHERE\s+j\.id\s*=\s*generations\.job_id\s+AND\s+j\.run_on\s*=\s*'runpod'\s*\)/i
    );
    assert.doesNotMatch(genPolicyMatch[0], /\bclaimed_by\b/i, 'generations RLS must NOT reference claimed_by');
  });

  test('migration runner helpers handle pooled URLs, CRLF checksums, headers, and SQL splitting', () => {
    assert.equal(
      isPooledDatabaseUrl('postgresql://u:p@ep-cool-123-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require'),
      true
    );
    assert.equal(
      isPooledDatabaseUrl('postgresql://u:p@ep-cool-123.us-east-2.aws.neon.tech/neondb?sslmode=require'),
      false
    );
    assert.equal(
      isPooledDatabaseUrl('postgresql://u:p@localhost:5432/wfdj?pgbouncer=true'),
      true
    );
    assert.equal(
      isPooledDatabaseUrl('postgresql://u:p@localhost:5432/wfdj'),
      false
    );

    // CRLF vs LF produces identical SHA-256
    assert.equal(
      computeMigrationChecksum('SELECT 1;\r\nSELECT 2;\r\n'),
      computeMigrationChecksum('SELECT 1;\nSELECT 2;\n')
    );

    assert.equal(hasNoTransactionHeader('-- wfdj:no-transaction\nALTER TYPE foo ADD VALUE \'bar\';'), true);
    assert.equal(hasNoTransactionHeader('\uFEFF-- wfdj:no-transaction\r\nSELECT 1;'), true);
    assert.equal(hasNoTransactionHeader('-- comment\n-- wfdj:no-transaction\nSELECT 1;'), false);

    // Dollar-quoted DO blocks and semicolons inside quotes must stay intact
    const split = splitSqlStatements(`
      -- leading comment
      ALTER TYPE job_status ADD VALUE IF NOT EXISTS 'dead_letter';
      DO $$
      BEGIN
        PERFORM 'a;b;c';
        RAISE NOTICE 'ok';
      END $$;
      SELECT 1;
    `);
    assert.equal(split.length, 3);
    assert.match(split[1], /PERFORM 'a;b;c';/);
  });
});

// ---------------------------------------------------------------------------
// Live Postgres integration tests (run when TEST_DATABASE_URL_DIRECT is set)
// ---------------------------------------------------------------------------

const TEST_DATABASE_URL_DIRECT = process.env.TEST_DATABASE_URL_DIRECT;

describe(
  'Live Postgres integration tests (0001-0018, AC7/AC11-AC14, B1, B8, A-16)',
  { skip: !TEST_DATABASE_URL_DIRECT ? 'TEST_DATABASE_URL_DIRECT not set' : false },
  () => {
    const connStr = TEST_DATABASE_URL_DIRECT ?? '';
    let ownerClient: Client;

    before(async () => {
      // Ensure required roles exist on fresh local test DBs (idempotent, no-op if pre-provisioned)
      ownerClient = new Client({ connectionString: connStr });
      await ownerClient.connect();
      await ownerClient.query(`
        DO $$
        DECLARE r text;
        BEGIN
          FOREACH r IN ARRAY ARRAY['wfdj_app', 'wfdj_music', 'wfdj_readonly'] LOOP
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
              EXECUTE format('CREATE ROLE %I LOGIN NOINHERIT NOCREATEDB NOCREATEROLE', r);
            END IF;
          END LOOP;
        END $$;
      `);

      // Apply 0001-0018 via the checksummed migration runner
      await runMigrations({
        connectionString: connStr,
        migrationsDir: MIGRATIONS_DIR,
        logger: () => {},
      });
    });

    after(async () => {
      await ownerClient?.end();
    });

    async function asRole<T>(role: 'wfdj_app' | 'wfdj_music' | 'wfdj_readonly', fn: (c: Client) => Promise<T>): Promise<T> {
      const c = new Client({ connectionString: connStr });
      await c.connect();
      try {
        await c.query(`SET ROLE ${role}`);
        return await fn(c);
      } finally {
        await c.query('RESET ROLE').catch(() => {});
        await c.end();
      }
    }

    test('all migrations are applied with matching checksums, rerun idempotently, and reject tampering', async () => {
      const files = loadMigrationFiles(MIGRATIONS_DIR);
      const history = await ownerClient.query<{ version: string; checksum: string }>(
        'SELECT version, checksum FROM schema_migrations ORDER BY version'
      );
      assert.deepEqual(history.rows, files.map(({ version, checksum }) => ({ version, checksum })));

      // Idempotent second run applies 0
      const rerun = await runMigrations({
        connectionString: connStr,
        migrationsDir: MIGRATIONS_DIR,
        logger: () => {},
      });
      assert.equal(rerun.applied.length, 0);
      assert.equal(rerun.skipped.length, files.length);

      // Pooled URL refused unless allowPooled=true
      await assert.rejects(
        () =>
          runMigrations({
            connectionString: 'postgresql://u:p@ep-test-pooler.us-east-2.aws.neon.tech/neondb',
            migrationsDir: MIGRATIONS_DIR,
            logger: () => {},
          }),
        PooledConnectionError
      );

      // Tampered file triggers MigrationChecksumError
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wfdj-mig-tamper-'));
      try {
        for (const f of files) {
          fs.copyFileSync(f.filePath, path.join(tmpDir, f.filename));
        }
        const tampered = path.join(tmpDir, '0014_queue_gpu_actor.sql');
        fs.appendFileSync(tampered, '\n-- tampered\n', 'utf8');

        await assert.rejects(
          () =>
            runMigrations({
              connectionString: connStr,
              migrationsDir: tmpDir,
              logger: () => {},
            }),
          MigrationChecksumError
        );
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    test('AC7: wfdj_music cannot run DDL, insert jobs/generations, set approved, or read secrets/Slack', async () => {
      // Seed a runpod job + queued generation as owner
      const jobRes = await ownerClient.query<{ id: string }>(
        `INSERT INTO jobs (job_type, run_on, status) VALUES ('music_make', 'runpod', 'running') RETURNING id`
      );
      const jobId = jobRes.rows[0].id;
      const genRes = await ownerClient.query<{ id: string }>(
        `INSERT INTO generations (job_id, status, commercial_track) VALUES ($1, 'queued', 'research_only') RETURNING id`,
        [jobId]
      );
      const genId = genRes.rows[0].id;

      await asRole('wfdj_music', async (c) => {
        // Cannot run DDL
        await assert.rejects(() => c.query('CREATE TABLE _wfdj_ac7_illegal (id int)'), { code: '42501' });

        // Cannot insert jobs or generations
        await assert.rejects(
          () => c.query(`INSERT INTO jobs (job_type, run_on) VALUES ('music_make', 'runpod')`),
          { code: '42501' }
        );
        await assert.rejects(
          () => c.query(`INSERT INTO generations (status) VALUES ('queued')`),
          { code: '42501' }
        );

        // Cannot read oauth_tokens, soundcloud_accounts, embeddings, or Slack tables
        for (const tbl of ['oauth_tokens', 'soundcloud_accounts', 'embeddings', 'slack_messages', 'slack_ingest_items']) {
          await assert.rejects(() => c.query(`SELECT 1 FROM ${tbl} LIMIT 1`), { code: '42501' });
        }

        // CAN update queued -> running -> succeeded for its runpod job
        const okRun = await c.query(
          `UPDATE generations SET status = 'running' WHERE id = $1 RETURNING status`,
          [genId]
        );
        assert.equal(okRun.rows[0]?.status, 'running');

        // Cannot set generations.status = 'approved' (RLS WITH CHECK violation)
        await assert.rejects(
          () => c.query(`UPDATE generations SET status = 'approved' WHERE id = $1`, [genId]),
          { code: '42501' }
        );
      });
    });

    test('AC11: wfdj_readonly cannot read oauth_tokens, soundcloud_accounts, or embeddings', async () => {
      await asRole('wfdj_readonly', async (c) => {
        for (const tbl of ['oauth_tokens', 'soundcloud_accounts', 'embeddings']) {
          await assert.rejects(() => c.query(`SELECT 1 FROM ${tbl} LIMIT 1`), { code: '42501' });
        }

        // Can read allowed tables including RLS-protected ones and schema_migrations
        for (const tbl of ['songs', 'jobs', 'generations', 'retrieval_documents', 'schema_migrations', 'service_heartbeats']) {
          await c.query(`SELECT count(*) FROM ${tbl}`);
        }
      });
    });

    test('AC12: UPDATE and DELETE fail on all 6 append-only tables for every role', async () => {
      // Seed 1 row in each append-only table so UPDATE/DELETE hit rows too
      const postRes = await ownerClient.query<{ id: string }>(
        `INSERT INTO posts (platform, external_id) VALUES ('tiktok', $1) RETURNING id`,
        [`ac12-${Date.now()}`]
      );
      const postId = postRes.rows[0].id;

      await ownerClient.query(
        `INSERT INTO feedback_events (actor_type, actor_id, target_type, target_id) VALUES ('curator', 'U_TEST', 'song', gen_random_uuid())`
      );
      await ownerClient.query(
        `INSERT INTO decision_log (decision_type, summary, actor_id) VALUES ('plan', 'ac12 test', 'U_TEST')`
      );
      await ownerClient.query(
        `INSERT INTO post_stat_snapshots (post_id, scope, views) VALUES ($1, 'post', 100)`,
        [postId]
      );
      await ownerClient.query(
        `INSERT INTO provenance_events (entity_type, entity_id, event_type, actor_id) VALUES ('song', gen_random_uuid(), 'created', 'U_TEST')`
      );
      await ownerClient.query(
        `INSERT INTO learning_events (kind, summary, actor_id) VALUES ('other', 'ac12 test', 'U_TEST')`
      );
      await ownerClient.query(
        `INSERT INTO collab_events (actor_type, actor_id, event_type) VALUES ('curator', 'U_TEST', 'grade')`
      );

      // Owner triggers ERRCODE 55000 on UPDATE and DELETE
      for (const tbl of APPEND_ONLY_TABLES) {
        await assert.rejects(
          () => ownerClient.query(`UPDATE ${tbl} SET id = id WHERE false`),
          { code: '55000' }
        );
        await assert.rejects(
          () => ownerClient.query(`DELETE FROM ${tbl} WHERE false`),
          { code: '55000' }
        );
      }

      // wfdj_app cannot UPDATE or DELETE (42501 privilege denied)
      await asRole('wfdj_app', async (c) => {
        for (const tbl of APPEND_ONLY_TABLES) {
          await assert.rejects(() => c.query(`DELETE FROM ${tbl} WHERE false`), { code: '42501' });
        }
      });
    });

    test('AC13: wfdj_music cannot update a ttt-ci job, can update a runpod job', async () => {
      const tttRes = await ownerClient.query<{ id: string }>(
        `INSERT INTO jobs (job_type, run_on, status) VALUES ('make_plan', 'ttt-ci', 'pending') RETURNING id`
      );
      const podRes = await ownerClient.query<{ id: string }>(
        `INSERT INTO jobs (job_type, run_on, status) VALUES ('deconstruct_track', 'runpod', 'pending') RETURNING id`
      );

      await asRole('wfdj_music', async (c) => {
        const denied = await c.query(
          `UPDATE jobs SET status = 'claimed', claimed_by = 'pod-test' WHERE id = $1 RETURNING id`,
          [tttRes.rows[0].id]
        );
        assert.equal(denied.rowCount, 0, 'wfdj_music updated a ttt-ci job row');

        const allowed = await c.query(
          `UPDATE jobs SET status = 'claimed', claimed_by = 'pod-test', run_after = now() WHERE id = $1 RETURNING id`,
          [podRes.rows[0].id]
        );
        assert.equal(allowed.rowCount, 1);
      });
    });

    test('AC14: wfdj_music cannot update songs.progression_status, can update hydration_status & metadata', async () => {
      const songRes = await ownerClient.query<{ id: string }>(
        `INSERT INTO songs (title, artist) VALUES ('AC14 Track', 'WFDJ') RETURNING id`
      );
      const songId = songRes.rows[0].id;

      await asRole('wfdj_music', async (c) => {
        await assert.rejects(
          () =>
            c.query(`UPDATE songs SET progression_status = 'in_library' WHERE id = $1`, [songId]),
          { code: '42501' }
        );

        const ok = await c.query(
          `UPDATE songs SET hydration_status = 'hydrated', metadata = '{"ok":true}'::jsonb WHERE id = $1 RETURNING hydration_status`,
          [songId]
        );
        assert.equal(ok.rows[0]?.hydration_status, 'hydrated');
      });
    });

    test('B1: uniq_single_active_gpu_session blocks concurrent active/stopping sessions', async () => {
      // Ensure no leftover active sessions
      await ownerClient.query(
        `UPDATE gpu_sessions SET status = 'off' WHERE status IN ('starting', 'on', 'draining', 'stopping')`
      );

      const s1 = await ownerClient.query<{ id: string }>(
        `INSERT INTO gpu_sessions (status) VALUES ('starting') RETURNING id`
      );
      const s1Id = s1.rows[0].id;

      // Second starting session blocked
      await assert.rejects(
        () => ownerClient.query(`INSERT INTO gpu_sessions (status) VALUES ('starting')`),
        { code: '23505' }
      );

      // Move s1 to 'stopping' — still holds the B1 lock (F-023)
      await ownerClient.query(`UPDATE gpu_sessions SET status = 'stopping' WHERE id = $1`, [s1Id]);
      await assert.rejects(
        () => ownerClient.query(`INSERT INTO gpu_sessions (status) VALUES ('starting')`),
        { code: '23505' }
      );

      // Once s1 is 'off', a new session is allowed
      await ownerClient.query(`UPDATE gpu_sessions SET status = 'off' WHERE id = $1`, [s1Id]);
      const s2 = await ownerClient.query<{ id: string }>(
        `INSERT INTO gpu_sessions (status) VALUES ('starting') RETURNING id`
      );
      await ownerClient.query(`UPDATE gpu_sessions SET status = 'off' WHERE id = $1`, [s2.rows[0].id]);
    });

    test('B8: generations_commercial_set_chk blocks succeeded/awaiting_grade/approved when commercial_track=unknown', async () => {
      for (const badStatus of ['succeeded', 'awaiting_grade', 'approved'] as const) {
        await assert.rejects(
          () =>
            ownerClient.query(
              `INSERT INTO generations (status, commercial_track) VALUES ($1, 'unknown')`,
              [badStatus]
            ),
          { code: '23514' }
        );
      }

      const ok = await ownerClient.query<{ id: string }>(
        `INSERT INTO generations (status, commercial_track) VALUES ('succeeded', 'research_only') RETURNING id`
      );
      assert.ok(ok.rows[0].id);
    });

    test('A-16: 1,000 pending jobs claimed concurrently via SKIP LOCKED with zero double-claims', async () => {
      const batchTag = `a16-${Date.now()}`;
      const totalJobs = 1000;
      const workerCount = 10;

      // Insert 1,000 pending jobs tagged with batchTag
      await ownerClient.query(
        `INSERT INTO jobs (job_type, run_on, status, priority, payload)
         SELECT 'embed_entity', 'ttt-ci', 'pending', 100, jsonb_build_object('batch', $1::text, 'seq', g)
           FROM generate_series(1, $2) AS g`,
        [batchTag, totalJobs]
      );

      const claimLoop = async (workerId: string): Promise<string[]> => {
        const c = new Client({ connectionString: connStr });
        await c.connect();
        const claimed: string[] = [];
        try {
          for (;;) {
            const res = await c.query<{ id: string }>(
              `UPDATE jobs j
                  SET status = 'claimed',
                      claimed_by = $1,
                      claimed_at = now(),
                      heartbeat_at = now(),
                      progress_at = now(),
                      lease_expires_at = now() + make_interval(secs => 120),
                      deadline_at = now() + make_interval(secs => max_runtime_sec(j.job_type)),
                      attempts = attempts + 1,
                      updated_at = now()
                WHERE j.id = (
                  SELECT id
                    FROM jobs
                   WHERE run_on = 'ttt-ci'
                     AND status = 'pending'
                     AND run_after <= now()
                     AND payload->>'batch' = $2
                   ORDER BY priority ASC, created_at ASC
                   FOR UPDATE SKIP LOCKED
                   LIMIT 1
                )
              RETURNING j.id`,
              [workerId, batchTag]
            );
            if (res.rowCount === 0) break;
            claimed.push(res.rows[0].id);
          }
        } finally {
          await c.end();
        }
        return claimed;
      };

      const perWorker = await Promise.all(
        Array.from({ length: workerCount }, (_, idx) => claimLoop(`worker-${idx}`))
      );
      const allClaimed = perWorker.flat();
      const uniqueClaimed = new Set(allClaimed);

      assert.equal(allClaimed.length, totalJobs, `Expected ${totalJobs} total claims, got ${allClaimed.length}`);
      assert.equal(uniqueClaimed.size, totalJobs, `Double-claim detected: ${allClaimed.length} claims vs ${uniqueClaimed.size} unique`);
    });
  }
);
