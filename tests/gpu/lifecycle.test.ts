/**
 * Wave 4 + Worker/Watchdog Runtime Core test suite (`node:test`, offline).
 *
 * Covers:
 * 1. Single-active GPU lock (`23505`) returning existing active session cleanly
 * 2. Stock-out retries (30/60/120 s < 420 s timeout) + GPU fallback rate lookup + exhaustion
 * 3. Adopt-by-name idempotency + atomic `status='starting'` guard + zero standing R2 secrets
 * 4. Live accrued dollar cap refusal + `budget_overrides` + nightly drain window refusal
 * 5. Orphan reconciler (kills >5 min stray studio pod; spares <5 min, `wfdj-seed-*`, debug, active)
 * 6. Idle rule: paused with fresh `progress_at`, unpaused on hung job, 5 min warning
 * 7. Empty drain immediate `draining -> stopping` vs active job waiting
 * 8. Verified terminate holding `stopping` lock until 404 + critical alert on timeout
 * 9. Lane-bounded worker running interactive job while batch slot is occupied
 * 10. ToolGateLoop fail-closed outage, asked Approve/Deny card, and expiration
 * 11. `cache_prune` local TTL/budget, 15% low-disk alert, and R2 protection of approved/posted objects
 * 12. DST-safe scheduler (`stats_pull` at B+30m on spring-forward night)
 * 13. Incident relay 10 min dedupe + critical Bryson DM + Neon-down (>2 min) webhook fallback + dead-man ping
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm, utimes, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type pg from 'pg';
import {
  MemoryMediaStore,
  createLogger,
  loadWatchdogConfig,
  loadWorkerConfig,
  type JobRow,
  type JobType,
  type Queryable,
} from '../../src/shared/index.js';
import {
  HttpRunPodClient,
  RunPodApiError,
  StubRunPodClient,
  StubTailscaleOAuthClient,
} from '../../src/worker/clients/runpod.js';
import {
  computeLiveGpuSpend,
  ensureGpuSession,
  type GpuSessionRow,
} from '../../src/worker/gpu-session.js';
import { runCachePrune } from '../../src/worker/handlers/cache-prune.js';
import { LaneBoundedWorker } from '../../src/worker/registry.js';
import { ToolGateLoop, type ToolGateRequestRow } from '../../src/worker/tool-gate-loop.js';
import { GpuWatchdog } from '../../src/watchdog/gpu-watchdog.js';
import {
  IncidentRelay,
  type OpsIncidentRow,
  type SlackSender,
} from '../../src/watchdog/incident-relay.js';
import { computeDueScheduledJobs } from '../../src/watchdog/scheduler.js';
import { classifyStuckJob } from '../../src/watchdog/sweeper.js';

const silentLogger = createLogger('wfdj-test', {
  level: 'error',
  stream: () => undefined,
});

function makeWorkerCfg(overrides: Record<string, string> = {}) {
  return loadWorkerConfig({
    WFDJ_STUB: '1',
    RUNPOD_GPU_TYPE: 'NVIDIA RTX PRO 6000 Blackwell Server Edition',
    RUNPOD_GPU_FALLBACKS: 'NVIDIA RTX PRO 6000 Blackwell Workstation Edition',
    RUNPOD_FALLBACK_HOURLY_RATES_USD: JSON.stringify({
      'NVIDIA RTX PRO 6000 Blackwell Workstation Edition': 2.49,
    }),
    RUNPOD_HOURLY_RATE_USD: '2.69',
    RUNPOD_STOCK_RETRY_MAX: '3',
    RUNPOD_STOCK_BACKOFF_SEC: '30,60,120',
    BUDGET_DAILY_USD: '25',
    BUDGET_MONTHLY_USD: '300',
    ...overrides,
  });
}

function makeWatchdogCfg(overrides: Record<string, string> = {}) {
  return loadWatchdogConfig({
    WFDJ_STUB: '1',
    RUNPOD_IDLE_MINUTES: '20',
    RUNPOD_IDLE_WARN_MINUTES: '5',
    RUNPOD_HARD_CAP_MINUTES: '240',
    RUNPOD_PROVISION_TIMEOUT_SEC: '420',
    RUNPOD_HEALTH_TIMEOUT_SEC: '300',
    RUNPOD_ORPHAN_GRACE_SEC: '300',
    RUNPOD_STOP_VERIFY_SEC: '120',
    NIGHTLY_DRAIN_MINUTES: '15',
    BUDGET_DAILY_USD: '25',
    BUDGET_MONTHLY_USD: '300',
    BUDGET_WARN_PCT: '80',
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// Deterministic In-Memory Postgres Harness for GPU / Jobs / Incidents / ToolGate
// ---------------------------------------------------------------------------

interface BudgetOverrideRec {
  id: string;
  extra_usd: number;
  valid_until: Date;
}

interface MediaObjectRec {
  id: string;
  uri: string;
  owner_table: string;
  owner_id: string | null;
  kind: string;
  expires_at: Date | null;
  deleted_at: Date | null;
}

class InMemoryWfdjDb implements Queryable {
  sessions = new Map<string, GpuSessionRow>();
  overrides: BudgetOverrideRec[] = [];
  jobs = new Map<string, JobRow>();
  incidents: OpsIncidentRow[] = [];
  toolGates = new Map<string, ToolGateRequestRow>();
  mediaObjects = new Map<string, MediaObjectRec>();
  approvedGenerationIds = new Set<string>();
  postedGenerationIds = new Set<string>();
  failQueriesWith: Error | null = null;

  private seq = 1;

  nextUuid(prefix = '00000000-0000-4000-8000-'): string {
    return `${prefix}${String(this.seq++).padStart(12, '0')}`;
  }

  activeSession(): GpuSessionRow | undefined {
    for (const s of this.sessions.values()) {
      if (['starting', 'on', 'draining', 'stopping'].includes(s.status)) {
        return s;
      }
    }
    return undefined;
  }

  async query<T extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values: unknown[] = [],
  ): Promise<pg.QueryResult<T>> {
    if (this.failQueriesWith) {
      throw this.failQueriesWith;
    }

    const sql = text.replace(/\s+/g, ' ').trim();
    const ok = <R>(rows: R[]): pg.QueryResult<T> => ({
      command: 'SELECT',
      rowCount: rows.length,
      oid: 0,
      fields: [],
      rows: rows as unknown as T[],
    });

    // --- gpu_sessions: completed spend ---
    if (sql.includes('AS daily_usd') && sql.includes('FROM gpu_sessions')) {
      const dayStart = Date.parse(String(values[0]));
      const nextDayStart = Date.parse(String(values[1]));
      const monthStart = Date.parse(String(values[2]));
      const nextMonthStart = Date.parse(String(values[3]));
      let daily = 0;
      let monthly = 0;
      for (const s of this.sessions.values()) {
        if (s.status !== 'off' && s.status !== 'failed') continue;
        const ts = (s.pod_created_at ?? s.started_at).getTime();
        const cost = Number(s.estimated_cost_usd ?? 0) || 0;
        if (ts >= monthStart && ts < nextMonthStart) {
          monthly += cost;
          if (ts >= dayStart && ts < nextDayStart) {
            daily += cost;
          }
        }
      }
      return ok([{ daily_usd: daily, monthly_usd: monthly }]);
    }

    // --- gpu_sessions: active sessions for live accrued spend ---
    if (sql.includes('SELECT pod_created_at, hourly_rate_usd FROM gpu_sessions')) {
      const rows = [...this.sessions.values()]
        .filter(
          (s) =>
            ['starting', 'on', 'draining', 'stopping'].includes(s.status) &&
            s.pod_created_at !== null,
        )
        .map((s) => ({
          pod_created_at: s.pod_created_at,
          hourly_rate_usd: s.hourly_rate_usd,
        }));
      return ok(rows);
    }

    // --- budget_overrides ---
    if (sql.includes('FROM budget_overrides')) {
      const nowMs = Date.parse(String(values[0]));
      const sum = this.overrides
        .filter((o) => o.valid_until.getTime() > nowMs)
        .reduce((acc, o) => acc + o.extra_usd, 0);
      return ok([{ extra_usd: sum }]);
    }

    // --- INSERT INTO gpu_sessions (enforcing uniq_single_active_gpu_session -> 23505) ---
    if (sql.startsWith('INSERT INTO gpu_sessions')) {
      if (this.activeSession()) {
        const err = new Error(
          'duplicate key value violates unique constraint "uniq_single_active_gpu_session"',
        ) as Error & { code: string };
        err.code = '23505';
        throw err;
      }
      const id = String(values[0]);
      const startedAt = new Date(String(values[8]));
      const row: GpuSessionRow = {
        id,
        provider: 'runpod',
        pod_id: null,
        pod_name: String(values[3]),
        template_id: String(values[1]),
        gpu_type: String(values[2]),
        status: 'starting',
        started_by_slack_user: values[4] ? String(values[4]) : null,
        started_by_actor_type: String(values[5]),
        started_by_actor_id: String(values[6]),
        origin_command: values[7] as 'music_start' | 'music_make',
        started_at: startedAt,
        last_activity_at: startedAt,
        pod_created_at: null,
        pod_running_at: null,
        vllm_ready_at: null,
        reaper_ready_at: null,
        pod_heartbeat_at: null,
        idle_snooze_until: null,
        extend_count: 0,
        idle_minutes: Number(values[9]),
        hard_cap_minutes: Number(values[10]),
        hard_cap_at: new Date(String(values[11])),
        nightly_boundary_at: new Date(String(values[12])),
        hourly_rate_usd: Number(values[13]),
        stop_requested_at: null,
        stop_verified_at: null,
        stopped_at: null,
        stop_reason: null,
        fail_reason: null,
        estimated_cost_usd: null,
        meta: {},
        created_at: startedAt,
        updated_at: startedAt,
      };
      this.sessions.set(id, row);
      return ok([{ ...row }]);
    }

    // --- SELECT active gpu_sessions ---
    if (sql.includes("FROM gpu_sessions WHERE status IN ('starting', 'on', 'draining', 'stopping')")) {
      const act = this.activeSession();
      return ok(act ? [{ ...act }] : []);
    }

    // --- SELECT status FROM gpu_sessions WHERE id = $1 ---
    if (sql === 'SELECT status FROM gpu_sessions WHERE id = $1') {
      const s = this.sessions.get(String(values[0]));
      return ok(s ? [{ status: s.status }] : []);
    }

    if (sql.startsWith('UPDATE gpu_sessions SET pod_id = $2') && sql.includes("status = 'stopping'")) {
      const s = this.sessions.get(String(values[0]));
      if (!s || s.status !== 'starting') return ok([]);
      s.pod_id = String(values[1]);
      s.status = 'stopping';
      s.stop_reason = 'provision_timeout';
      s.pod_created_at = new Date(String(values[3]));
      return ok([{ ...s }]);
    }

    // --- UPDATE gpu_sessions SET pod_id = ... WHERE id = $1 AND status = 'starting' ---
    if (sql.startsWith('UPDATE gpu_sessions SET pod_id = $2')) {
      const s = this.sessions.get(String(values[0]));
      if (!s || s.status !== 'starting') return ok([]);
      s.pod_id = String(values[1]);
      s.pod_created_at = new Date(String(values[2]));
      s.gpu_type = String(values[3]);
      s.hourly_rate_usd = Number(values[4]);
      return ok([{ ...s }]);
    }

    // --- UPDATE gpu_sessions SET status = 'failed', stop_reason = 'stockout' / 'error' / 'provision_timeout' ---
    if (sql.startsWith("UPDATE gpu_sessions SET status = 'failed'")) {
      const s = this.sessions.get(String(values[0]));
      if (!s) return ok([]);
      if (sql.includes("AND status = 'starting'") && s.status !== 'starting') return ok([]);
      if (sql.includes("stop_reason = 'stockout'")) {
        s.status = 'failed';
        s.stop_reason = 'stockout';
        s.fail_reason = String(values[1]);
      } else if (sql.includes("stop_reason = 'provision_timeout'")) {
        s.status = 'failed';
        s.stop_reason = 'provision_timeout';
        s.stopped_at = new Date(String(values[1]));
      } else if (sql.includes("stop_reason = 'error'")) {
        s.status = 'failed';
        s.stop_reason = 'error';
        s.fail_reason = String(values[1]);
      } else {
        s.status = 'failed';
        s.stop_reason = values[1] as GpuSessionRow['stop_reason'];
        s.fail_reason = String(values[2]);
        s.stopped_at = new Date(String(values[3]));
        s.stop_verified_at = new Date(String(values[3]));
        if (values[4] !== undefined) s.estimated_cost_usd = Number(values[4]);
      }
      return ok([{ ...s }]);
    }

    // --- UPDATE gpu_sessions SET status = 'on' ---
    if (sql.startsWith("UPDATE gpu_sessions SET status = 'on'")) {
      const s = this.sessions.get(String(values[0]));
      if (!s || s.status !== 'starting') return ok([]);
      s.status = 'on';
      s.last_activity_at = new Date(String(values[1]));
      return ok([{ ...s }]);
    }

    // --- UPDATE gpu_sessions SET pod_running_at ---
    if (sql.startsWith('UPDATE gpu_sessions SET pod_running_at = $2')) {
      const s = this.sessions.get(String(values[0]));
      if (!s || s.status !== 'starting' || s.pod_running_at !== null) return ok([]);
      s.pod_running_at = new Date(String(values[1]));
      return ok([{ ...s }]);
    }

    // --- UPDATE gpu_sessions SET status = 'draining' ---
    if (sql.startsWith("UPDATE gpu_sessions SET status = 'draining'")) {
      const s = this.sessions.get(String(values[0]));
      if (!s || s.status !== 'on') return ok([]);
      s.status = 'draining';
      s.stop_reason = s.stop_reason ?? (values[1] as GpuSessionRow['stop_reason']);
      s.meta = { ...s.meta, drain_started_at: String(values[2]) };
      return ok([{ ...s }]);
    }

    // --- UPDATE gpu_sessions SET status = 'stopping' ---
    if (sql.startsWith("UPDATE gpu_sessions SET status = 'stopping'")) {
      const s = this.sessions.get(String(values[0]));
      if (!s || !['starting', 'on', 'draining'].includes(s.status)) return ok([]);
      s.status = 'stopping';
      s.stop_reason = s.stop_reason ?? (values[1] as GpuSessionRow['stop_reason']);
      return ok([{ ...s }]);
    }

    // --- UPDATE gpu_sessions SET status = 'off' ---
    if (sql.startsWith("UPDATE gpu_sessions SET status = 'off'")) {
      const s = this.sessions.get(String(values[0]));
      if (!s || s.status !== 'stopping') return ok([]);
      s.status = 'off';
      s.stopped_at = new Date(String(values[1]));
      s.stop_verified_at = new Date(String(values[1]));
      s.estimated_cost_usd = values[2] !== undefined ? Number(values[2]) : 0;
      return ok([{ ...s }]);
    }

    // --- UPDATE gpu_sessions idle_warned_for ---
    if (sql.includes("jsonb_build_object('idle_warned_for'")) {
      const s = this.sessions.get(String(values[0]));
      if (s) {
        s.meta = { ...s.meta, idle_warned_for: String(values[1]) };
      }
      return ok(s ? [s] : []);
    }

    // --- UPDATE gpu_sessions orphan_reconcile ---
    if (sql.includes("'orphan_reconcile'")) {
      for (const s of this.sessions.values()) {
        if (
          (s.pod_id === values[0] || s.pod_name === values[1]) &&
          !['starting', 'on', 'draining', 'stopping'].includes(s.status)
        ) {
          s.stop_reason = s.stop_reason ?? 'orphan_reconcile';
        }
      }
      return ok([]);
    }

    // --- jobs: running pod jobs for idle pause check ---
    if (sql.includes("SELECT id, job_type, progress_at FROM jobs WHERE run_on = 'runpod' AND status = 'running'")) {
      const rows = [...this.jobs.values()]
        .filter((j) => j.run_on === 'runpod' && j.status === 'running')
        .map((j) => ({ id: j.id, job_type: j.job_type, progress_at: j.progress_at }));
      return ok(rows);
    }

    // --- jobs: count active pod jobs for draining ---
    if (sql.includes("SELECT COUNT(*)::int AS cnt FROM jobs WHERE run_on = 'runpod' AND status IN ('claimed', 'running')")) {
      const cnt = [...this.jobs.values()].filter(
        (j) => j.run_on === 'runpod' && (j.status === 'claimed' || j.status === 'running'),
      ).length;
      return ok([{ cnt }]);
    }

    // --- jobs: lane-bounded claim query ---
    if (sql.startsWith("UPDATE jobs j SET status = 'claimed'")) {
      const workerId = String(values[0]);
      const runOn = String(values[1]);
      const allowedTypes = new Set(values[3] as string[]);
      const now = new Date();
      const candidates = [...this.jobs.values()]
        .filter(
          (j) =>
            j.run_on === runOn &&
            j.status === 'pending' &&
            j.run_after.getTime() <= now.getTime() &&
            allowedTypes.has(j.job_type),
        )
        .sort((a, b) =>
          a.priority !== b.priority
            ? a.priority - b.priority
            : a.created_at.getTime() - b.created_at.getTime(),
        );
      const chosen = candidates[0];
      if (!chosen) return ok([]);
      chosen.status = 'claimed';
      chosen.claimed_by = workerId;
      chosen.claimed_at = now;
      chosen.heartbeat_at = now;
      chosen.progress_at = now;
      chosen.attempts += 1;
      return ok([{ ...chosen }]);
    }

    if (sql.startsWith("UPDATE jobs SET status = 'running'")) {
      const j = this.jobs.get(String(values[0]));
      if (!j || j.claimed_by !== values[1] || j.status !== 'claimed') return ok([]);
      j.status = 'running';
      return ok([{ id: j.id }]);
    }

    if (sql.startsWith('UPDATE jobs SET progress_at = now()')) {
      const j = this.jobs.get(String(values[0]));
      if (!j || j.claimed_by !== values[1] || j.status !== 'running') return ok([]);
      j.progress_at = new Date();
      j.progress_note = String(values[2]);
      return ok([{ id: j.id }]);
    }

    if (sql.startsWith('UPDATE jobs SET heartbeat_at = now()')) {
      const j = this.jobs.get(String(values[0]));
      if (!j || j.claimed_by !== values[1] || j.status !== 'running') return ok([]);
      j.heartbeat_at = new Date();
      return ok([{ id: j.id }]);
    }

    if (sql.startsWith("UPDATE jobs SET status = 'succeeded'")) {
      const j = this.jobs.get(String(values[0]));
      if (!j || j.claimed_by !== values[1] || j.status !== 'running') return ok([]);
      j.status = 'succeeded';
      j.result = JSON.parse(String(values[2])) as Record<string, unknown>;
      j.finished_at = new Date();
      return ok([{ id: j.id }]);
    }

    if (sql.startsWith("UPDATE jobs SET status = 'failed'")) {
      const j = this.jobs.get(String(values[0]));
      if (!j || j.claimed_by !== values[1] || j.status !== 'running') return ok([]);
      j.status = 'failed';
      j.error_message = String(values[2]);
      j.fail_reason = String(values[3]);
      j.finished_at = new Date();
      return ok([{ id: j.id }]);
    }

    if (sql.startsWith("UPDATE jobs SET status = 'pending'")) {
      const j = this.jobs.get(String(values[0]));
      if (j && (j.status === 'claimed' || j.status === 'running')) {
        j.status = 'pending';
        j.claimed_by = null;
        return ok([{ id: j.id }]);
      }
      return ok([]);
    }

    // --- ops_incidents ---
    if (sql.startsWith('INSERT INTO ops_incidents')) {
      const row: OpsIncidentRow = {
        id: this.nextUuid(),
        severity: values[0] as OpsIncidentRow['severity'],
        source: String(values[1]),
        message: String(values[2]),
        payload: JSON.parse(String(values[3] ?? '{}')) as Record<string, unknown>,
        dedupe_key: values[4] ? String(values[4]) : null,
        gpu_session_id: values[5] ? String(values[5]) : null,
        job_id: values[6] ? String(values[6]) : null,
        work_item_id: values[7] ? String(values[7]) : null,
        relayed_to_slack_at: null,
        created_at: new Date(),
      };
      this.incidents.push(row);
      return ok([{ id: row.id }]);
    }

    if (sql.includes('FROM ops_incidents WHERE relayed_to_slack_at IS NULL')) {
      const rows = this.incidents.filter((i) => i.relayed_to_slack_at === null);
      return ok(rows.map((r) => ({ ...r })));
    }

    if (sql.startsWith('UPDATE ops_incidents SET relayed_to_slack_at = $2')) {
      const ids = new Set(values[0] as string[]);
      const ts = new Date(String(values[1]));
      for (const inc of this.incidents) {
        if (ids.has(inc.id)) inc.relayed_to_slack_at = ts;
      }
      return ok([]);
    }

    // --- tool_gate_requests ---
    if (sql.startsWith("UPDATE tool_gate_requests SET status = 'expired'")) {
      const nowMs = Date.parse(String(values[0]));
      const expired: Array<{ id: string }> = [];
      for (const req of this.toolGates.values()) {
        if (
          (req.status === 'pending' || req.status === 'asked') &&
          req.expires_at.getTime() <= nowMs
        ) {
          req.status = 'expired';
          req.decided_by = req.decided_by ?? 'timeout';
          req.decided_at = new Date(nowMs);
          expired.push({ id: req.id });
        }
      }
      return ok(expired);
    }

    if (sql.includes("FROM tool_gate_requests WHERE status = 'pending'")) {
      const nowMs = Date.parse(String(values[0]));
      const pending = [...this.toolGates.values()].filter(
        (r) => r.status === 'pending' && r.expires_at.getTime() > nowMs,
      );
      return ok(pending.map((r) => ({ ...r })));
    }

    if (sql.startsWith("UPDATE tool_gate_requests SET status = 'asked'")) {
      const req = this.toolGates.get(String(values[0]));
      if (req && req.status === 'pending') {
        req.status = 'asked';
        req.decided_by = String(values[1]);
        req.reason = String(values[3]);
        req.slack_message_ts = values[4] ? String(values[4]) : req.slack_message_ts;
      }
      return ok([]);
    }

    if (sql.startsWith('UPDATE tool_gate_requests SET status = $2')) {
      const req = this.toolGates.get(String(values[0]));
      if (req && req.status === 'pending') {
        req.status = values[1] as ToolGateRequestRow['status'];
        req.decided_by = String(values[2]);
        req.reason = String(values[4]);
        req.decided_at = new Date(String(values[5]));
      }
      return ok([]);
    }

    // --- media_objects (cache_prune) ---
    if (sql.includes('FROM media_objects mo')) {
      const nowMs = Date.parse(String(values[0]));
      const rows = [...this.mediaObjects.values()].filter((mo) => {
        if (mo.deleted_at !== null || !mo.expires_at) return false;
        if (mo.expires_at.getTime() > nowMs) return false;
        if (mo.owner_table === 'generations' && mo.owner_id) {
          if (this.approvedGenerationIds.has(mo.owner_id)) return false;
          if (this.postedGenerationIds.has(mo.owner_id)) return false;
        }
        return true;
      });
      return ok(rows);
    }

    if (sql.startsWith('UPDATE media_objects SET deleted_at = $2')) {
      const mo = this.mediaObjects.get(String(values[0]));
      if (mo && mo.deleted_at === null) {
        mo.deleted_at = new Date(String(values[1]));
      }
      return ok([]);
    }

    return ok([]);
  }

  addJob(overrides: Partial<JobRow> & { job_type: JobType }): JobRow {
    const now = new Date();
    const row: JobRow = {
      id: overrides.id ?? this.nextUuid(),
      job_type: overrides.job_type,
      status: overrides.status ?? 'pending',
      priority: overrides.priority ?? 100,
      payload: overrides.payload ?? {},
      result: overrides.result ?? null,
      error_message: overrides.error_message ?? null,
      fail_reason: overrides.fail_reason ?? null,
      attempts: overrides.attempts ?? 0,
      max_attempts: overrides.max_attempts ?? 3,
      run_on: overrides.run_on ?? 'ttt-ci',
      claimed_by: overrides.claimed_by ?? null,
      claimed_at: overrides.claimed_at ?? null,
      run_after: overrides.run_after ?? now,
      lease_expires_at: overrides.lease_expires_at ?? null,
      heartbeat_at: overrides.heartbeat_at ?? null,
      progress_at: overrides.progress_at ?? null,
      progress_note: overrides.progress_note ?? null,
      deadline_at: overrides.deadline_at ?? null,
      idempotency_key: overrides.idempotency_key ?? null,
      parent_job_id: overrides.parent_job_id ?? null,
      gpu_session_id: overrides.gpu_session_id ?? null,
      slack_channel_id: overrides.slack_channel_id ?? null,
      slack_message_ts: overrides.slack_message_ts ?? null,
      actor_type: overrides.actor_type ?? 'system',
      actor_id: overrides.actor_id ?? 'test',
      created_at: overrides.created_at ?? now,
      updated_at: overrides.updated_at ?? now,
      finished_at: overrides.finished_at ?? null,
    };
    this.jobs.set(row.id, row);
    return row;
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Wave 4 GPU Session Lifecycle & 5-Layer Billing Guards', () => {
  it('1. enforces single-active GPU lock (23505) and returns existing active session cleanly', async () => {
    const db = new InMemoryWfdjDb();
    const runpod = new StubRunPodClient();
    const tailscale = new StubTailscaleOAuthClient();
    const cfg = makeWorkerCfg();
    const now = () => new Date('2026-12-01T18:00:00Z'); // 12:00 CST

    const first = await ensureGpuSession(
      { pool: db, runpod, tailscale, cfg, logger: silentLogger, now, sleep: async () => undefined },
      { actorType: 'curator', actorId: 'U_BRYSON' },
      'music_start',
    );
    assert.equal(first.ok, true);
    assert.equal(first.created, true);
    assert.equal(first.alreadyActive, false);
    assert.ok(first.session.pod_id);

    // Verify ZERO standing R2 secrets in pod env
    const createdEnv = runpod.getCreatedEnv(first.session.pod_id!)!;
    assert.equal(createdEnv.WFDJ_SESSION_ID, first.session.id);
    assert.equal(createdEnv.WFDJ_VITAL_ARCHIVE_SHA256, 'a'.repeat(64));
    assert.equal(createdEnv.POD_SESSION_STARTED_AT_EPOCH, String(Math.floor(now().getTime() / 1000)));
    assert.ok(createdEnv.DATABASE_URL_MUSIC);
    assert.ok(createdEnv.VLLM_API_KEY);
    assert.ok(createdEnv.NIGHTLY_BOUNDARY_AT);
    assert.ok(createdEnv.TAILSCALE_AUTHKEY_STUDIO.startsWith('tskey-auth-stub-'));
    assert.equal('R2_ACCESS_KEY_ID' in createdEnv, false);
    assert.equal('R2_SECRET_ACCESS_KEY' in createdEnv, false);
    assert.equal('DATABASE_URL' in createdEnv, false);
    assert.equal('SLACK_BOT_TOKEN' in createdEnv, false);

    // Second concurrent call hits 23505 and returns existing active session without calling RunPod
    const second = await ensureGpuSession(
      { pool: db, runpod, tailscale, cfg, logger: silentLogger, now, sleep: async () => undefined },
      { actorType: 'collaborator', actorId: 'U_GRAYSON' },
      'music_make',
    );
    assert.equal(second.ok, true);
    assert.equal(second.created, false);
    assert.equal(second.alreadyActive, true);
    assert.equal(second.session.id, first.session.id);
    assert.equal(runpod.getCreateCalls().length, 1);
  });

  it('2. retries stock-outs with 30/60/120 s backoff (< 420 s timeout) cycling GPU fallbacks and rate lookup', async () => {
    const db = new InMemoryWfdjDb();
    // Fail 1st attempt (Server Edition -> stockout), succeed 2nd attempt (Workstation Edition @ $2.49/hr)
    const runpod = new StubRunPodClient({ stockoutCount: 1 });
    const tailscale = new StubTailscaleOAuthClient();
    const cfg = makeWorkerCfg();
    const sleptMs: number[] = [];

    const res = await ensureGpuSession(
      {
        pool: db,
        runpod,
        tailscale,
        cfg,
        logger: silentLogger,
        now: () => new Date('2026-12-01T18:00:00Z'),
        sleep: async (ms) => {
          sleptMs.push(ms);
        },
      },
      { actorType: 'curator', actorId: 'U_BRYSON' },
      'music_start',
    );

    assert.equal(res.ok, true);
    assert.deepEqual(sleptMs, [30_000]);
    assert.equal(
      res.session.gpu_type,
      'NVIDIA RTX PRO 6000 Blackwell Workstation Edition',
    );
    assert.equal(Number(res.session.hourly_rate_usd), 2.49);

    // Exhaust all 4 attempts (initial + 3 retries: 30, 60, 120 s = 210 s < 420 s timeout)
    const db2 = new InMemoryWfdjDb();
    const runpod2 = new StubRunPodClient({ stockoutCount: 10 });
    const sleptMs2: number[] = [];
    const exhausted = await ensureGpuSession(
      {
        pool: db2,
        runpod: runpod2,
        tailscale,
        cfg,
        logger: silentLogger,
        now: () => new Date('2026-12-01T18:00:00Z'),
        sleep: async (ms) => {
          sleptMs2.push(ms);
        },
      },
      { actorType: 'curator', actorId: 'U_BRYSON' },
      'music_start',
    );

    assert.equal(exhausted.ok, false);
    assert.equal(exhausted.reason, 'stockout');
    assert.deepEqual(sleptMs2, [30_000, 60_000, 120_000]);
    const totalRetrySec = sleptMs2.reduce((a, b) => a + b, 0) / 1000;
    assert.ok(totalRetrySec < cfg.RUNPOD_PROVISION_TIMEOUT_SEC);
    const failedSession = db2.sessions.get(exhausted.sessionId!)!;
    assert.equal(failedSession.status, 'failed');
    assert.equal(failedSession.stop_reason, 'stockout');
  });

  it('3. adopts existing pod by pod_name and enforces atomic status=starting guard before & after createPod', async () => {
    const db = new InMemoryWfdjDb();
    const runpod = new StubRunPodClient();
    const tailscale = new StubTailscaleOAuthClient();
    const cfg = makeWorkerCfg();
    const fixedSessionId = 'abcdef12-3456-4789-8abc-1234567890ab';

    // Pre-seed pod matching pod_name = 'wfdj-studio-abcdef12'
    runpod.seedPod({
      id: 'pod_existing_adopt',
      name: 'wfdj-studio-abcdef12',
      status: 'RUNNING',
      createdAt: '2026-12-01T17:59:00Z',
    });

    const adoptedRes = await ensureGpuSession(
      {
        pool: db,
        runpod,
        tailscale,
        cfg,
        logger: silentLogger,
        now: () => new Date('2026-12-01T18:00:00Z'),
        sleep: async () => undefined,
        generateSessionId: () => fixedSessionId,
      },
      { actorType: 'curator', actorId: 'U_BRYSON' },
      'music_start',
    );
    assert.equal(adoptedRes.ok, true);
    assert.equal(adoptedRes.adopted, true);
    assert.equal(adoptedRes.session.pod_id, 'pod_existing_adopt');
    assert.equal(runpod.getCreateCalls().length, 0);

    // Race test: watchdog marks session 'failed' mid-createPod -> worker immediately terminates pod
    const dbRace = new InMemoryWfdjDb();
    const raceSessionId = '11223344-5566-4777-8888-999900001111';
    const runpodRace = new StubRunPodClient({
      onBeforeCreate: () => {
        const s = dbRace.sessions.get(raceSessionId);
        if (s) {
          s.status = 'failed';
          s.stop_reason = 'provision_timeout';
        }
      },
    });
    const raceRes = await ensureGpuSession(
      {
        pool: dbRace,
        runpod: runpodRace,
        tailscale,
        cfg,
        logger: silentLogger,
        now: () => new Date('2026-12-01T18:00:00Z'),
        sleep: async () => undefined,
        generateSessionId: () => raceSessionId,
      },
      { actorType: 'curator', actorId: 'U_BRYSON' },
      'music_start',
    );
    assert.equal(raceRes.ok, false);
    assert.equal(raceRes.reason, 'session_aborted');
    assert.equal(runpodRace.getTerminateCalls().length, 1);
  });

  it('4. refuses start on live accrued dollar cap and nightly drain window; respects budget_overrides', async () => {
    const db = new InMemoryWfdjDb();
    const runpod = new StubRunPodClient();
    const tailscale = new StubTailscaleOAuthClient();
    const cfg = makeWorkerCfg({ BUDGET_DAILY_USD: '10', BUDGET_MONTHLY_USD: '300' });
    const nowUtc = new Date('2026-12-01T18:00:00Z'); // 12:00 CST

    // Completed session today: $6.00
    db.sessions.set('done-1', {
      id: 'done-1',
      provider: 'runpod',
      pod_id: 'pod_old',
      pod_name: 'wfdj-studio-old',
      template_id: 'tpl',
      gpu_type: cfg.RUNPOD_GPU_TYPE,
      status: 'off',
      started_by_slack_user: 'U_BRYSON',
      started_by_actor_type: 'curator',
      started_by_actor_id: 'U_BRYSON',
      origin_command: 'music_start',
      started_at: new Date('2026-12-01T10:00:00Z'),
      last_activity_at: new Date('2026-12-01T12:00:00Z'),
      pod_created_at: new Date('2026-12-01T10:00:00Z'),
      pod_running_at: null,
      vllm_ready_at: null,
      reaper_ready_at: null,
      pod_heartbeat_at: null,
      idle_snooze_until: null,
      extend_count: 0,
      idle_minutes: 20,
      hard_cap_minutes: 240,
      hard_cap_at: null,
      nightly_boundary_at: null,
      hourly_rate_usd: 2.69,
      stop_requested_at: null,
      stop_verified_at: new Date('2026-12-01T12:00:00Z'),
      stopped_at: new Date('2026-12-01T12:00:00Z'),
      stop_reason: 'idle',
      fail_reason: null,
      estimated_cost_usd: 6.0,
      meta: {},
      created_at: new Date('2026-12-01T10:00:00Z'),
      updated_at: new Date('2026-12-01T12:00:00Z'),
    });

    // Active session running 2 hours @ $2.69/hr = $5.38 live accrued -> total $11.38 >= $10 cap
    db.sessions.set('active-1', {
      ...db.sessions.get('done-1')!,
      id: 'active-1',
      pod_id: 'pod_live',
      status: 'on',
      pod_created_at: new Date('2026-12-01T16:00:00Z'),
      estimated_cost_usd: null,
      stopped_at: null,
      stop_verified_at: null,
    });

    const liveSpend = await computeLiveGpuSpend(db, nowUtc, {
      tz: 'America/Chicago',
      dailyCapUsd: 10,
      monthlyCapUsd: 300,
    });
    assert.equal(liveSpend.dailyCompletedUsd, 6);
    assert.equal(liveSpend.activeAccruedUsd, 5.38);
    assert.equal(liveSpend.dailyTotalUsd, 11.38);
    assert.equal(liveSpend.dailyExceeded, true);

    const refused = await ensureGpuSession(
      { pool: db, runpod, tailscale, cfg, logger: silentLogger, now: () => nowUtc },
      { actorType: 'curator', actorId: 'U_BRYSON' },
      'music_start',
    );
    assert.equal(refused.ok, false);
    assert.equal(refused.reason, 'budget_cap_daily');
    assert.equal(runpod.getCreateCalls().length, 0);

    // Add +$10 budget override -> spend $11.38 < $20.00 effective cap
    db.overrides.push({
      id: 'ovr-1',
      extra_usd: 10,
      valid_until: new Date('2026-12-02T00:00:00Z'),
    });
    const spendWithOverride = await computeLiveGpuSpend(db, nowUtc, {
      tz: 'America/Chicago',
      dailyCapUsd: 10,
      monthlyCapUsd: 300,
    });
    assert.equal(spendWithOverride.effectiveDailyCapUsd, 20);
    assert.equal(spendWithOverride.dailyExceeded, false);

    // Nightly drain window refusal: 01:50 CST on 2026-12-01 = 07:50 UTC (10 min before 02:00 CST)
    const drainTime = new Date('2026-12-01T07:50:00Z');
    const drainRefused = await ensureGpuSession(
      { pool: db, runpod, tailscale, cfg, logger: silentLogger, now: () => drainTime },
      { actorType: 'curator', actorId: 'U_BRYSON' },
      'music_start',
    );
    assert.equal(drainRefused.ok, false);
    assert.equal(drainRefused.reason, 'nightly_drain');
    assert.match(drainRefused.message, /Nightly stop in 10 minutes/);
  });

  it('5. orphan reconciler kills >5 min stray studio pod and spares <5 min, wfdj-seed-*, debug, and active pods', async () => {
    const db = new InMemoryWfdjDb();
    const nowUtc = new Date('2026-12-01T18:00:00Z');
    const runpod = new StubRunPodClient({ now: () => nowUtc });
    const cfg = makeWatchdogCfg();

    // Active legitimate session pod
    db.sessions.set('sess-active', {
      id: 'sess-active',
      provider: 'runpod',
      pod_id: 'pod_active',
      pod_name: 'wfdj-studio-active01',
      template_id: 'tpl',
      gpu_type: 'RTX',
      status: 'on',
      started_by_slack_user: null,
      started_by_actor_type: 'curator',
      started_by_actor_id: 'U_BRYSON',
      origin_command: 'music_start',
      started_at: new Date('2026-12-01T17:00:00Z'),
      last_activity_at: new Date('2026-12-01T17:55:00Z'),
      pod_created_at: new Date('2026-12-01T17:00:00Z'),
      pod_running_at: null,
      vllm_ready_at: null,
      reaper_ready_at: null,
      pod_heartbeat_at: null,
      idle_snooze_until: null,
      extend_count: 0,
      idle_minutes: 20,
      hard_cap_minutes: 240,
      hard_cap_at: null,
      nightly_boundary_at: null,
      hourly_rate_usd: 2.69,
      stop_requested_at: null,
      stop_verified_at: null,
      stopped_at: null,
      stop_reason: null,
      fail_reason: null,
      estimated_cost_usd: null,
      meta: {},
      created_at: new Date('2026-12-01T17:00:00Z'),
      updated_at: new Date('2026-12-01T17:00:00Z'),
    });

    runpod.seedPod({
      id: 'pod_active',
      name: 'wfdj-studio-active01',
      tags: { wfdj: 'studio' },
      createdAt: '2026-12-01T17:00:00Z',
    });
    runpod.seedPod({
      id: 'pod_orphan_old',
      name: 'wfdj-studio-deadbeef',
      tags: { wfdj: 'studio' },
      createdAt: '2026-12-01T17:40:00Z', // 20 min old -> KILL
    });
    runpod.seedPod({
      id: 'pod_orphan_young',
      name: 'wfdj-studio-newborn1',
      tags: { wfdj: 'studio' },
      createdAt: '2026-12-01T17:58:00Z', // 2 min old -> SPARE (< 5 min grace)
    });
    runpod.seedPod({
      id: 'pod_seed',
      name: 'wfdj-seed-volume-init',
      tags: { wfdj: 'studio' }, // Even if tagged, wfdj-seed-* is ALWAYS spared
      createdAt: '2026-12-01T16:00:00Z',
    });
    runpod.seedPod({
      id: 'pod_manual_debug',
      name: 'bryson-debug-box',
      tags: {},
      createdAt: '2026-12-01T16:00:00Z',
    });

    const watchdog = new GpuWatchdog({
      pool: db,
      runpod,
      cfg,
      logger: silentLogger,
      now: () => nowUtc,
      sleep: async () => undefined,
      stopVerifyPollMs: 1,
    });

    const res = await watchdog.reconcileOrphans(nowUtc);
    assert.deepEqual(res.killedPodIds, ['pod_orphan_old']);
    assert.ok(res.sparedPodIds.includes('pod_active'));
    assert.ok(res.sparedPodIds.includes('pod_orphan_young'));
    assert.ok(res.sparedPodIds.includes('pod_seed'));
    assert.ok(res.sparedPodIds.includes('pod_manual_debug'));
    assert.equal(await runpod.getPod('pod_orphan_old'), null);
    assert.ok(await runpod.getPod('pod_seed'));
    assert.equal(db.incidents.length, 1);
    assert.equal(db.incidents[0]!.severity, 'error');
  });

  it('6. pauses idle countdown only while a running pod job has fresh progress_at, and stops on hung job', async () => {
    const db = new InMemoryWfdjDb();
    let currentNow = new Date('2026-12-01T18:30:00Z');
    const runpod = new StubRunPodClient({ now: () => currentNow });
    runpod.seedPod({ id: 'pod_idle_test', name: 'wfdj-studio-idle0001', status: 'RUNNING' });

    // Session last_activity_at was 25 min ago (> 20 min idle limit)
    db.sessions.set('sess-idle', {
      id: 'sess-idle',
      provider: 'runpod',
      pod_id: 'pod_idle_test',
      pod_name: 'wfdj-studio-idle0001',
      template_id: 'tpl',
      gpu_type: 'RTX',
      status: 'on',
      started_by_slack_user: 'U_BRYSON',
      started_by_actor_type: 'curator',
      started_by_actor_id: 'U_BRYSON',
      origin_command: 'music_start',
      started_at: new Date('2026-12-01T18:00:00Z'),
      last_activity_at: new Date('2026-12-01T18:05:00Z'),
      pod_created_at: new Date('2026-12-01T18:00:00Z'),
      pod_running_at: new Date('2026-12-01T18:01:00Z'),
      vllm_ready_at: new Date('2026-12-01T18:02:00Z'),
      reaper_ready_at: new Date('2026-12-01T18:02:00Z'),
      pod_heartbeat_at: new Date('2026-12-01T18:29:30Z'),
      idle_snooze_until: null,
      extend_count: 0,
      idle_minutes: 20,
      hard_cap_minutes: 240,
      hard_cap_at: new Date('2026-12-01T22:00:00Z'),
      nightly_boundary_at: new Date('2026-12-02T08:00:00Z'),
      hourly_rate_usd: 2.69,
      stop_requested_at: null,
      stop_verified_at: null,
      stopped_at: null,
      stop_reason: null,
      fail_reason: null,
      estimated_cost_usd: null,
      meta: {},
      created_at: new Date('2026-12-01T18:00:00Z'),
      updated_at: new Date('2026-12-01T18:05:00Z'),
    });

    // Running music_make job (stallSec=300) with fresh progress 60 s ago -> MUST pause idle!
    const podJob = db.addJob({
      job_type: 'music_make',
      run_on: 'runpod',
      status: 'running',
      progress_at: new Date('2026-12-01T18:29:00Z'),
    });

    const watchdog = new GpuWatchdog({
      pool: db,
      runpod,
      cfg: makeWatchdogCfg(),
      logger: silentLogger,
      now: () => currentNow,
      sleep: async () => undefined,
    });

    const pausedRes = await watchdog.reconcileActiveSession(currentNow);
    assert.equal(pausedRes.action, 'steady_on');
    assert.equal(pausedRes.idlePaused, true);
    assert.equal(db.sessions.get('sess-idle')!.status, 'on');

    // Now simulate hung job: progress_at is 360 s old (> 300 s stallSec) -> stops pausing -> idle stop!
    podJob.progress_at = new Date('2026-12-01T18:24:00Z');
    const hungRes = await watchdog.reconcileActiveSession(currentNow);
    assert.equal(hungRes.action, 'stopping_started');
    assert.equal(hungRes.stopReason, 'idle');
    assert.equal(db.sessions.get('sess-idle')!.status, 'stopping');
  });

  it('7. transitions draining -> stopping immediately once no pod jobs are running', async () => {
    const db = new InMemoryWfdjDb();
    const nowUtc = new Date('2026-12-02T07:47:00Z'); // 13 min before 02:00 CST boundary
    const runpod = new StubRunPodClient({ now: () => nowUtc });
    runpod.seedPod({ id: 'pod_drain', name: 'wfdj-studio-drain001', status: 'RUNNING' });

    db.sessions.set('sess-drain', {
      id: 'sess-drain',
      provider: 'runpod',
      pod_id: 'pod_drain',
      pod_name: 'wfdj-studio-drain001',
      template_id: 'tpl',
      gpu_type: 'RTX',
      status: 'draining',
      started_by_slack_user: 'U_BRYSON',
      started_by_actor_type: 'curator',
      started_by_actor_id: 'U_BRYSON',
      origin_command: 'music_start',
      started_at: new Date('2026-12-02T06:00:00Z'),
      last_activity_at: new Date('2026-12-02T07:40:00Z'),
      pod_created_at: new Date('2026-12-02T06:00:00Z'),
      pod_running_at: null,
      vllm_ready_at: null,
      reaper_ready_at: null,
      pod_heartbeat_at: null,
      idle_snooze_until: null,
      extend_count: 0,
      idle_minutes: 20,
      hard_cap_minutes: 240,
      hard_cap_at: new Date('2026-12-02T10:00:00Z'),
      nightly_boundary_at: new Date('2026-12-02T08:00:00Z'),
      hourly_rate_usd: 2.69,
      stop_requested_at: null,
      stop_verified_at: null,
      stopped_at: null,
      stop_reason: 'nightly_force',
      fail_reason: null,
      estimated_cost_usd: null,
      meta: { drain_started_at: '2026-12-02T07:45:00Z' },
      created_at: new Date('2026-12-02T06:00:00Z'),
      updated_at: new Date('2026-12-02T07:45:00Z'),
    });

    // While a pod job is running, stay in draining
    const job = db.addJob({
      job_type: 'deconstruct_track',
      run_on: 'runpod',
      status: 'running',
    });

    const watchdog = new GpuWatchdog({
      pool: db,
      runpod,
      cfg: makeWatchdogCfg(),
      logger: silentLogger,
      now: () => nowUtc,
      sleep: async () => undefined,
    });

    const busyRes = await watchdog.reconcileActiveSession(nowUtc);
    assert.equal(busyRes.action, 'waiting_drain');
    assert.equal(db.sessions.get('sess-drain')!.status, 'draining');

    // Once job finishes -> immediate draining -> stopping (doesn't burn 13 min waiting for boundary!)
    job.status = 'succeeded';
    const emptyRes = await watchdog.reconcileActiveSession(nowUtc);
    assert.equal(emptyRes.action, 'stopping_started');
    assert.equal(emptyRes.stopReason, 'nightly_force');
    assert.equal(db.sessions.get('sess-drain')!.status, 'stopping');
  });

  it('8. verified terminate holds stopping lock until 404 and raises critical alert when unverified', async () => {
    const db = new InMemoryWfdjDb();
    let clockMs = Date.parse('2026-12-01T19:00:00Z');
    const now = () => new Date(clockMs);
    const runpod = new StubRunPodClient({
      now,
      neverDisappearPodIds: ['pod_zombie'],
    });
    runpod.seedPod({ id: 'pod_zombie', name: 'wfdj-studio-zombie01', status: 'RUNNING' });

    db.sessions.set('sess-stop', {
      id: 'sess-stop',
      provider: 'runpod',
      pod_id: 'pod_zombie',
      pod_name: 'wfdj-studio-zombie01',
      template_id: 'tpl',
      gpu_type: 'RTX',
      status: 'stopping',
      started_by_slack_user: 'U_BRYSON',
      started_by_actor_type: 'curator',
      started_by_actor_id: 'U_BRYSON',
      origin_command: 'music_start',
      started_at: new Date('2026-12-01T18:00:00Z'),
      last_activity_at: new Date('2026-12-01T18:40:00Z'),
      pod_created_at: new Date('2026-12-01T18:00:00Z'),
      pod_running_at: null,
      vllm_ready_at: null,
      reaper_ready_at: null,
      pod_heartbeat_at: null,
      idle_snooze_until: null,
      extend_count: 0,
      idle_minutes: 20,
      hard_cap_minutes: 240,
      hard_cap_at: null,
      nightly_boundary_at: null,
      hourly_rate_usd: 2.69,
      stop_requested_at: null,
      stop_verified_at: null,
      stopped_at: null,
      stop_reason: 'idle',
      fail_reason: null,
      estimated_cost_usd: null,
      meta: {},
      created_at: new Date('2026-12-01T18:00:00Z'),
      updated_at: new Date('2026-12-01T19:00:00Z'),
    });

    const watchdog = new GpuWatchdog({
      pool: db,
      runpod,
      cfg: makeWatchdogCfg({ RUNPOD_STOP_VERIFY_SEC: '120' }),
      logger: silentLogger,
      now,
      stopVerifyPollMs: 5_000,
      sleep: async (ms) => {
        clockMs += ms;
      },
    });

    // Zombie pod does not 404 within 120 s -> MUST stay 'stopping' (lock held!) + critical incident
    const unverifiedRes = await watchdog.reconcileActiveSession();
    assert.equal(unverifiedRes.action, 'stop_unverified');
    assert.equal(db.sessions.get('sess-stop')!.status, 'stopping');
    assert.ok(db.activeSession(), 'Single-active lock must remain held while stopping');
    assert.equal(db.incidents.some((i) => i.severity === 'critical'), true);

    // Now pod actually terminates after 2 polls -> transitions to 'off' with verified cost
    runpod.setNeverDisappear('pod_zombie', false);
    runpod.setTerminateDelayPolls(2);
    const verifiedRes = await watchdog.reconcileActiveSession();
    assert.equal(verifiedRes.action, 'stopped_verified');
    const finalRow = db.sessions.get('sess-stop')!;
    assert.equal(finalRow.status, 'off');
    assert.ok(finalRow.stop_verified_at);
    assert.ok(Number(finalRow.estimated_cost_usd) > 2.69);
    assert.equal(db.activeSession(), undefined);
  });
});

describe('Lane-Bounded Worker, ToolGateLoop, CachePrune & Scheduler', () => {
  it('9. runs interactive job immediately while the single batch slot is busy', async () => {
    const db = new InMemoryWfdjDb();
    const events: string[] = [];

    let releaseBatch!: () => void;
    const batchGate = new Promise<void>((resolve) => {
      releaseBatch = resolve;
    });
    let batchStarted!: () => void;
    const batchStartedP = new Promise<void>((resolve) => {
      batchStarted = resolve;
    });

    const batchJob1 = db.addJob({ job_type: 'video_prep', priority: 40 });
    const batchJob2 = db.addJob({ job_type: 'cache_prune', priority: 150 });
    const interactiveJob = db.addJob({ job_type: 'make_plan', priority: 20 });

    const worker = new LaneBoundedWorker({
      pool: db,
      logger: silentLogger,
      workerId: 'test-worker',
      pollMs: 100,
      interactiveSlots: 2,
      batchSlots: 1,
      handlers: {
        video_prep: async (ctx) => {
          events.push('batch1:start');
          await ctx.progress('encoding');
          batchStarted();
          await batchGate;
          events.push('batch1:end');
          return { encoded: true };
        },
        cache_prune: async () => {
          events.push('batch2:run');
        },
        make_plan: async (ctx) => {
          events.push('interactive:start');
          await ctx.progress('planning');
          events.push('interactive:end');
          return { planned: true };
        },
      },
    });

    // Launch batch1 + interactive concurrently; batch2 MUST wait because batchSlots=1
    const launched1 = await worker.pollOnce();
    assert.equal(launched1, 2);
    await batchStartedP;

    // Wait briefly for interactive job to finish while batch1 is still blocked
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(db.jobs.get(interactiveJob.id)!.status, 'succeeded');
    assert.equal(db.jobs.get(batchJob1.id)!.status, 'running');
    assert.equal(db.jobs.get(batchJob2.id)!.status, 'pending');
    assert.ok(events.includes('interactive:end'));
    assert.equal(events.includes('batch2:run'), false);

    // Release batch1, then poll again for batch2
    releaseBatch();
    await worker.waitForInFlight();
    assert.equal(db.jobs.get(batchJob1.id)!.status, 'succeeded');

    const launched2 = await worker.pollOnce();
    assert.equal(launched2, 1);
    await worker.waitForInFlight();
    assert.equal(db.jobs.get(batchJob2.id)!.status, 'succeeded');
  });

  it('10. ToolGateLoop fails closed on outage, posts Approve/Deny buttons on asked, and expires stale rows', async () => {
    const db = new InMemoryWfdjDb();
    const nowUtc = new Date('2026-12-01T18:00:00Z');

    // Pending request -> default fail-closed evaluator -> denied/outage
    db.toolGates.set('tg-outage', {
      id: 'tg-outage',
      job_id: 'job-1',
      generation_id: null,
      verb: 'fx.load-preset',
      args_summary: { track: 'Sub_Bass' },
      project_diff: {},
      status: 'pending',
      decided_by: null,
      jev_answers: null,
      reason: null,
      slack_message_ts: null,
      created_at: new Date('2026-12-01T17:59:00Z'),
      decided_at: null,
      expires_at: new Date('2026-12-01T18:09:00Z'),
    });

    // Expired request
    db.toolGates.set('tg-expired', {
      ...db.toolGates.get('tg-outage')!,
      id: 'tg-expired',
      expires_at: new Date('2026-12-01T17:59:30Z'),
    });

    const failClosedLoop = new ToolGateLoop({
      pool: db,
      logger: silentLogger,
      now: () => nowUtc,
    });
    const r1 = await failClosedLoop.tick();
    assert.equal(r1.expiredCount, 1);
    assert.equal(r1.deniedCount, 1);
    assert.equal(db.toolGates.get('tg-expired')!.status, 'expired');
    assert.equal(db.toolGates.get('tg-outage')!.status, 'denied');
    assert.equal(db.toolGates.get('tg-outage')!.decided_by, 'outage');

    // Asked request -> posts Slack Approve/Deny card
    db.toolGates.set('tg-asked', {
      ...db.toolGates.get('tg-outage')!,
      id: 'tg-asked',
      status: 'pending',
      decided_by: null,
      decided_at: null,
    });
    const postedCards: string[] = [];
    const askLoop = new ToolGateLoop({
      pool: db,
      logger: silentLogger,
      now: () => nowUtc,
      evaluateToolGate: async () => ({
        decision: 'asked',
        decidedBy: 'jev',
        reason: 'Low confidence on destructive trim',
      }),
      postApprovalCard: async (req) => {
        postedCards.push(req.id);
        return { ts: '1700000000.000100' };
      },
    });
    const r2 = await askLoop.tick();
    assert.equal(r2.askedCount, 1);
    assert.deepEqual(postedCards, ['tg-asked']);
    assert.equal(db.toolGates.get('tg-asked')!.status, 'asked');
    assert.equal(db.toolGates.get('tg-asked')!.slack_message_ts, '1700000000.000100');
  });

  it('11. cache_prune enforces local TTLs, low-disk 15% alert, and protects approved/posted R2 media_objects', async () => {
    const tmpRoot = await mkdtemp(join(tmpdir(), 'wfdj-cache-test-'));
    try {
      const httpDir = join(tmpRoot, 'http');
      await mkdir(httpDir, { recursive: true });
      const oldFile = join(httpDir, 'old.bin');
      const freshFile = join(httpDir, 'fresh.bin');
      await writeFile(oldFile, Buffer.alloc(1024, 1));
      await writeFile(freshFile, Buffer.alloc(1024, 2));

      const nowUtc = new Date('2026-12-01T18:00:00Z');
      const twoDaysAgo = new Date(nowUtc.getTime() - 2 * 86_400_000);
      await utimes(oldFile, twoDaysAgo, twoDaysAgo);
      await utimes(freshFile, nowUtc, nowUtc);

      const db = new InMemoryWfdjDb();
      const mediaStore = new MemoryMediaStore();
      await mediaStore.put('r2://wfdj-media/gen/expired/clip.mp4', 'expired');
      await mediaStore.put('r2://wfdj-media/gen/approved/clip.mp4', 'approved');

      db.approvedGenerationIds.add('gen-approved');
      db.mediaObjects.set('mo-exp', {
        id: 'mo-exp',
        uri: 'r2://wfdj-media/gen/expired/clip.mp4',
        owner_table: 'generations',
        owner_id: 'gen-rejected',
        kind: 'video',
        expires_at: new Date('2026-11-30T00:00:00Z'),
        deleted_at: null,
      });
      db.mediaObjects.set('mo-app', {
        id: 'mo-app',
        uri: 'r2://wfdj-media/gen/approved/clip.mp4',
        owner_table: 'generations',
        owner_id: 'gen-approved',
        kind: 'video',
        expires_at: new Date('2026-11-30T00:00:00Z'),
        deleted_at: null,
      });

      const cfg = makeWorkerCfg({ CACHE_ROOT: tmpRoot });
      const res = await runCachePrune({
        pool: db,
        mediaStore,
        cfg,
        logger: silentLogger,
        now: () => nowUtc,
        getDiskStats: async () => ({ freeBytes: 10, totalBytes: 100, freePct: 10 }), // < 15%
      });

      assert.equal(res.localDeletedByTtl, 1);
      assert.equal(res.lowDiskStop, true);
      assert.equal(res.r2DeletedCount, 1);
      assert.equal((await mediaStore.head('r2://wfdj-media/gen/expired/clip.mp4')).exists, false);
      assert.equal((await mediaStore.head('r2://wfdj-media/gen/approved/clip.mp4')).exists, true);
      assert.equal(db.incidents.some((i) => i.dedupe_key === 'disk:low_free_space'), true);
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('12. DST-safe scheduler computes stats_pull at B+30 min on Spring-Forward night (03:30 CDT)', () => {
    const cfg = makeWatchdogCfg();
    // 2026-03-08 is US Spring Forward: 02:00 does not exist -> B = 03:00 CDT (08:00 UTC)
    // B + 30 min = 03:30 CDT = 08:30 UTC
    const beforeStats = computeDueScheduledJobs(new Date('2026-03-08T08:29:00Z'), cfg);
    assert.equal(beforeStats.some((j) => j.jobType === 'stats_pull'), false);

    const atStats = computeDueScheduledJobs(new Date('2026-03-08T08:30:00Z'), cfg);
    const statsJob = atStats.find((j) => j.jobType === 'stats_pull');
    assert.ok(statsJob);
    assert.equal(statsJob.idempotencyKey, 'stats_pull:2026-03-08T08:30:00.000Z');
  });
});

describe('Incident Relay, 10-Min Dedupe & Neon-Down Webhook Fallback', () => {
  it('keeps connected Socket Mode healthy and alerts only after a sustained disconnect', async () => {
    let socket = 'connected';
    let nowMs = Date.parse('2026-12-03T19:35:00Z');
    const now = () => new Date(nowMs);
    const pool = {
      async query() {
        return { rows: [
          { service: 'wfdj-bot', at: now(), detail: { socket } },
          { service: 'wfdj-worker', at: now(), detail: {} },
        ] };
      },
    } as unknown as Queryable;
    const alerts: string[] = [];
    const relay = new IncidentRelay({
      pool,
      cfg: makeWatchdogCfg(),
      logger: silentLogger,
      slack: {
        async postChannelMessage() {},
        async postDirectMessage() {},
        async postWebhook(message) { alerts.push(message); },
      },
      now,
    });

    await relay.checkServiceHeartbeats();
    nowMs += 3 * 60_000;
    assert.equal((await relay.checkServiceHeartbeats()).botSocketDownAlerted, false);

    socket = 'reconnecting';
    await relay.checkServiceHeartbeats();
    nowMs += 119_000;
    assert.equal((await relay.checkServiceHeartbeats()).botSocketDownAlerted, false);
    nowMs += 1_000;
    assert.equal((await relay.checkServiceHeartbeats()).botSocketDownAlerted, true);
    assert.equal(alerts.length, 1);

    socket = 'connected';
    nowMs += 10 * 60_000;
    assert.equal((await relay.checkServiceHeartbeats()).botSocketDownAlerted, false);
  });

  it('13. collapses duplicate dedupe_keys over 10 min, DMs Bryson on critical, and falls back to webhook when Neon is down > 2 min', async () => {
    const db = new InMemoryWfdjDb();
    let nowMs = Date.parse('2026-12-01T18:00:00Z');
    const now = () => new Date(nowMs);

    const channelPosts: Array<{ channel: string; text: string }> = [];
    const dmPosts: Array<{ userId: string; text: string }> = [];
    const webhookPosts: string[] = [];

    const slack: SlackSender = {
      postChannelMessage: async (channel, text) => {
        channelPosts.push({ channel, text });
      },
      postDirectMessage: async (userId, text) => {
        dmPosts.push({ userId, text });
      },
      postWebhook: async (text) => {
        webhookPosts.push(text);
      },
    };

    const relay = new IncidentRelay({
      pool: db,
      cfg: makeWatchdogCfg(),
      logger: silentLogger,
      slack,
      now,
    });

    // Insert 2 identical dedupe_key warn incidents + 1 critical incident
    await db.query(
      'INSERT INTO ops_incidents (severity, source, message, payload, dedupe_key, gpu_session_id, job_id, work_item_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      ['warn', 'watchdog', 'Queue stuck', '{}', 'queue:stuck_ttt_ci', null, null, null],
    );
    await db.query(
      'INSERT INTO ops_incidents (severity, source, message, payload, dedupe_key, gpu_session_id, job_id, work_item_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      ['warn', 'watchdog', 'Queue stuck', '{}', 'queue:stuck_ttt_ci', null, null, null],
    );
    await db.query(
      'INSERT INTO ops_incidents (severity, source, message, payload, dedupe_key, gpu_session_id, job_id, work_item_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      ['critical', 'watchdog', 'Stop unverified!', '{}', 'gpu:stop_unverified:1', null, null, null],
    );

    const r1 = await relay.relayPendingIncidents();
    assert.equal(r1.fetchedCount, 3);
    assert.equal(r1.postedCount, 2); // collapsed 2 warns into 1 + 1 critical
    assert.equal(r1.dmCount, 1);
    assert.match(channelPosts[0]!.text, /\(x2\)/);
    assert.equal(dmPosts[0]!.userId, 'U_STUB_BRYSON');

    // Another identical warn 5 min later (< 10 min window) -> suppressed!
    nowMs += 5 * 60_000;
    await db.query(
      'INSERT INTO ops_incidents (severity, source, message, payload, dedupe_key, gpu_session_id, job_id, work_item_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      ['warn', 'watchdog', 'Queue stuck', '{}', 'queue:stuck_ttt_ci', null, null, null],
    );
    const r2 = await relay.relayPendingIncidents();
    assert.equal(r2.postedCount, 0);
    assert.equal(r2.suppressedCount, 1);

    // Dead-man ping includes active_session=false when idle
    const pingIdle = await relay.sendDeadManPing();
    assert.equal(pingIdle.activeSession, 'false');
    assert.match(pingIdle.body, /active_session=false/);

    // Simulate Neon DB outage: first failure sets timer (no webhook yet)
    db.failQueriesWith = new Error('ECONNREFUSED neon.tech');
    const out1 = await relay.relayPendingIncidents();
    assert.equal(out1.neonDownFallbackSent, false);
    assert.equal(webhookPosts.length, 0);

    // 2 min 10 s later -> direct SLACK_ALERT_WEBHOOK_URL fallback fires!
    nowMs += 130_000;
    const out2 = await relay.relayPendingIncidents();
    assert.equal(out2.neonDownFallbackSent, true);
    assert.equal(webhookPosts.length, 1);
    assert.match(webhookPosts[0]!, /Neon DB unreachable/);
  });

  it('14. HttpRunPodClient enforces REST v2 Secure Cloud, empty ports, DELETE terminate, and strips env', async () => {
    const requests: Array<{ url: string; method: string; body: unknown }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ url, method, body });

      if (method === 'POST' && url.endsWith('/pods')) {
        return new Response(
          JSON.stringify({
            id: 'rp_live_1',
            name: 'wfdj-studio-test1234',
            status: 'CREATED',
            env: { VLLM_API_KEY: 'super-secret-must-be-stripped' },
            tags: { wfdj: 'studio' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (method === 'DELETE' && url.endsWith('/pods/rp_live_1')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (method === 'GET' && url.endsWith('/pods/rp_live_1')) {
        return new Response('', { status: 404 });
      }
      return new Response('[]', { status: 200 });
    };

    const client = new HttpRunPodClient({
      apiKey: 'rpa_test_scoped_key',
      fetchImpl: mockFetch,
    });

    const created = await client.createPod({
      name: 'wfdj-studio-test1234',
      templateId: 'tpl_1',
      gpuTypeId: 'NVIDIA RTX PRO 6000 Blackwell Server Edition',
      cloud: 'SECURE',
      datacenterId: 'US-TX-3',
      networkVolumeId: 'vol_1',
      ports: [],
      env: { VLLM_API_KEY: 'secret' },
      registryAuthId: 'registry-1',
      tags: { wfdj: 'studio' },
    });
    assert.equal(created.id, 'rp_live_1');
    assert.equal('env' in (created as unknown as Record<string, unknown>), false);

    const createReq = requests[0]!;
    assert.equal(createReq.url, 'https://api.runpod.io/v2/pods');
    assert.deepEqual((createReq.body as Record<string, unknown>).ports, []);
    assert.deepEqual(createReq.body, {
      name: 'wfdj-studio-test1234', templateId: 'tpl_1',
      gpu: { id: 'NVIDIA RTX PRO 6000 Blackwell Server Edition', count: 1 },
      cloud: 'SECURE', dataCenterIds: ['US-TX-3'],
      mounts: { network: [{ volumeId: 'vol_1', path: '/workspace' }] },
      ports: [], env: { VLLM_API_KEY: 'secret' }, registry: 'registry-1',
    });

    const term = await client.terminatePod('rp_live_1');
    assert.equal(term.terminated, true);
    assert.equal(requests[1]!.url, 'https://api.runpod.io/v2/pods/rp_live_1');
    assert.equal(requests[1]!.method, 'DELETE');
    assert.equal(requests[1]!.body, undefined);

    const gone = await client.getPod('rp_live_1');
    assert.equal(gone, null);
  });

  it('walks all inventory pages and rejects incomplete inventory', async () => {
    const urls: string[] = [];
    const client = new HttpRunPodClient({ apiKey: 'test', fetchImpl: async (input) => {
      const url = String(input); urls.push(url);
      return new Response(JSON.stringify(url.includes('cursor=')
        ? { pods: [{ id: 'b', name: 'second', status: 'RUNNING' }], pagination: { hasNextPage: false, nextCursor: null } }
        : { pods: [{ id: 'a', name: 'first', status: 'RUNNING' }], pagination: { hasNextPage: true, nextCursor: 'next' } }), { status: 200 });
    }});
    assert.deepEqual((await client.listPods()).map((p) => p.id), ['a', 'b']);
    assert.match(urls[1]!, /cursor=next/);
    const broken = new HttpRunPodClient({ apiKey: 'test', fetchImpl: async () => new Response('{}', { status: 200 }) });
    await assert.rejects(() => broken.listPods(), /malformed/);
  });

  it('blocks creation when inventory discovery remains unavailable', async () => {
    const db = new InMemoryWfdjDb();
    const runpod = new StubRunPodClient();
    let attempts = 0;
    runpod.listPods = async () => { attempts++; throw new Error('inventory outage'); };
    const result = await ensureGpuSession(
      { pool: db, runpod, tailscale: new StubTailscaleOAuthClient(), cfg: makeWorkerCfg(), logger: silentLogger,
        now: () => new Date('2026-12-01T18:00:00Z'), sleep: async () => undefined },
      { actorType: 'curator', actorId: 'U_BRYSON' }, 'music_start');
    assert.equal(result.ok, false);
    assert.ok(attempts > 1);
    assert.equal(runpod.getCreateCalls().length, 0);
    assert.equal(db.activeSession(), undefined);
  });

  it('serializes genuinely concurrent starts while creation is in flight', async () => {
    const db = new InMemoryWfdjDb();
    let unblock!: () => void;
    let entered!: () => void;
    const inCreate = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { unblock = resolve; });
    const runpod = new StubRunPodClient({ onBeforeCreate: async () => { entered(); await gate; } });
    const deps = { pool: db, runpod, tailscale: new StubTailscaleOAuthClient(), cfg: makeWorkerCfg(),
      logger: silentLogger, now: () => new Date('2026-12-01T18:00:00Z'), sleep: async () => undefined };
    const actor = { actorType: 'curator' as const, actorId: 'U_BRYSON' };
    const first = ensureGpuSession(deps, actor, 'music_start');
    await inCreate;
    const second = await ensureGpuSession(deps, actor, 'music_start');
    assert.equal(second.ok && second.alreadyActive, true);
    unblock();
    assert.equal((await first).ok, true);
    assert.equal(runpod.getCreateCalls().length, 1);
  });

  it('retains ambiguous create lock across empty and failed inventory until pod becomes visible', async () => {
    const db = new InMemoryWfdjDb();
    const runpod = new StubRunPodClient();
    runpod.createPod = async () => { throw new RunPodApiError('timeout after send', { status: 0, isRetryable: true }); };
    let ms = Date.parse('2026-12-01T18:00:00Z');
    const now = () => new Date(ms);
    const result = await ensureGpuSession({ pool: db, runpod, tailscale: new StubTailscaleOAuthClient(),
      cfg: makeWorkerCfg(), logger: silentLogger, now, sleep: async () => undefined },
      { actorType: 'curator', actorId: 'U_BRYSON' }, 'music_start');
    assert.equal(result.ok, false);
    const session = db.activeSession()!;
    assert.equal(session.status, 'starting');
    ms += 421_000;
    const originalList = runpod.listPods.bind(runpod);
    runpod.listPods = async () => { throw new Error('inventory unavailable'); };
    const watchdog = new GpuWatchdog({ pool: db, runpod, cfg: makeWatchdogCfg(), logger: silentLogger,
      now, sleep: async () => undefined });
    await watchdog.reconcileActiveSession();
    assert.equal(db.activeSession()!.status, 'starting');
    runpod.listPods = originalList;
    await watchdog.reconcileActiveSession();
    assert.equal(db.activeSession()!.status, 'starting');
    runpod.seedPod({ id: 'delayed', name: session.pod_name!, status: 'RUNNING' });
    await watchdog.reconcileActiveSession();
    assert.equal(db.activeSession()!.status, 'stopping');
    assert.equal(db.activeSession()!.pod_id, 'delayed');
    assert.equal(db.incidents.some((incident) => incident.severity === 'critical'), true);
    await watchdog.reconcileActiveSession();
    assert.equal(db.activeSession(), undefined);
  });

  it('holds the allocation lock when create succeeds with malformed response', async () => {
    const db = new InMemoryWfdjDb();
    const client = new HttpRunPodClient({ apiKey: 'test', fetchImpl: async (_input, init) => {
      if (init?.method === 'POST') return new Response('{}', { status: 201 });
      return new Response(JSON.stringify({ pods: [], pagination: { hasNextPage: false, nextCursor: null } }), { status: 200 });
    }});
    const result = await ensureGpuSession({ pool: db, runpod: client, tailscale: new StubTailscaleOAuthClient(),
      cfg: makeWorkerCfg(), logger: silentLogger, now: () => new Date('2026-12-01T18:00:00Z'), sleep: async () => undefined },
      { actorType: 'curator', actorId: 'U_BRYSON' }, 'music_start');
    assert.equal(result.ok, false);
    assert.equal(db.activeSession()!.status, 'starting');
  });

  it('waits for a newly created pod after a transient GET 404', async () => {
    const db = new InMemoryWfdjDb();
    const runpod = new StubRunPodClient();
    const now = () => new Date('2026-12-01T18:00:00Z');
    const result = await ensureGpuSession({ pool: db, runpod, tailscale: new StubTailscaleOAuthClient(),
      cfg: makeWorkerCfg(), logger: silentLogger, now, sleep: async () => undefined },
      { actorType: 'curator', actorId: 'U_BRYSON' }, 'music_start');
    assert.equal(result.ok, true);
    const get = runpod.getPod.bind(runpod);
    runpod.getPod = async () => null;
    const watchdog = new GpuWatchdog({ pool: db, runpod, cfg: makeWatchdogCfg(), logger: silentLogger, now });
    assert.equal((await watchdog.reconcileActiveSession()).action, 'waiting_starting');
    assert.equal(db.activeSession()!.status, 'starting');
    runpod.getPod = get;
  });

  it('retries failed termination on subsequent ticks and requires a GET 404', async () => {
    const db = new InMemoryWfdjDb();
    const runpod = new StubRunPodClient();
    runpod.seedPod({ id: 'term', name: 'wfdj-studio-term', status: 'RUNNING' });
    let attempts = 0;
    const original = runpod.terminatePod.bind(runpod);
    runpod.terminatePod = async (id) => { if (++attempts === 1) throw new Error('CLI failure'); return original(id); };
    const watchdog = new GpuWatchdog({ pool: db, runpod, cfg: makeWatchdogCfg(), logger: silentLogger,
      stopVerifyPollMs: 1, sleep: async () => undefined });
    assert.equal(await watchdog.terminateAndVerify('term', 0), false);
    assert.equal(await watchdog.terminateAndVerify('term', 0), true);
    assert.equal(attempts, 2);
    let getCalled = false;
    runpod.terminatePod = async () => ({ terminated: true, alreadyGone: true });
    runpod.getPod = async () => { getCalled = true; return null; };
    assert.equal(await watchdog.terminateAndVerify('term', 0), true);
    assert.equal(getCalled, true);
  });

  it('15. classifyStuckJob evaluates lease -> stall -> deadline in strict §10.3 order', () => {
    const db = new InMemoryWfdjDb();
    const nowUtc = new Date('2026-12-01T18:10:00Z');
    const base = db.addJob({
      job_type: 'make_plan', // stallSec = 60
      status: 'running',
      lease_expires_at: new Date('2026-12-01T18:12:00Z'),
      progress_at: new Date('2026-12-01T18:09:30Z'),
      deadline_at: new Date('2026-12-01T18:11:00Z'),
    });
    assert.equal(classifyStuckJob(base, nowUtc), null);

    // Expired lease wins even if also stalled and past deadline
    assert.equal(
      classifyStuckJob(
        {
          ...base,
          lease_expires_at: new Date('2026-12-01T18:09:00Z'),
          progress_at: new Date('2026-12-01T18:00:00Z'),
          deadline_at: new Date('2026-12-01T18:05:00Z'),
        },
        nowUtc,
      ),
      'lease_expired',
    );

    // Stalled wins over deadline when lease is still valid
    assert.equal(
      classifyStuckJob(
        {
          ...base,
          progress_at: new Date('2026-12-01T18:08:00Z'), // 120 s > 60 s stallSec
          deadline_at: new Date('2026-12-01T18:05:00Z'),
        },
        nowUtc,
      ),
      'stalled',
    );

    // Deadline triggers when lease and progress are fresh
    assert.equal(
      classifyStuckJob(
        {
          ...base,
          deadline_at: new Date('2026-12-01T18:09:59Z'),
        },
        nowUtc,
      ),
      'deadline',
    );
  });

  it('16. LaneBoundedWorker releases leases on SIGTERM grace timeout and discards late results after lease loss', async () => {
    const db = new InMemoryWfdjDb();
    const stuckJob = db.addJob({ job_type: 'make_plan', priority: 20 });

    let releaseHandler!: () => void;
    let markStarted!: () => void;
    const handlerStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });

    const worker = new LaneBoundedWorker({
      pool: db,
      logger: silentLogger,
      workerId: 'w-grace',
      handlers: {
        make_plan: async () => {
          markStarted();
          await new Promise<void>((r) => {
            releaseHandler = r;
          });
          return { late: true };
        },
      },
    });

    const launched = await worker.pollOnce();
    assert.equal(launched, 1);
    await handlerStarted;

    const stopRes = await worker.stop(15);
    assert.equal(stopRes.drained, false);
    assert.equal(stopRes.releasedCount, 1);
    assert.equal(db.jobs.get(stuckJob.id)!.status, 'pending');
    assert.equal(db.jobs.get(stuckJob.id)!.claimed_by, null);

    // Even when late handler finally resolves, guarded WHERE status='running' discards it
    releaseHandler();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(db.jobs.get(stuckJob.id)!.status, 'pending');
  });
});
