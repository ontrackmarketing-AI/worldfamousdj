/**
 * Watchdog observability, incident relay, liveness monitor & dead-man ping
 * (WFDJ-PRD.md §10.5, §10.7, §12.1).
 *
 * Responsibilities:
 * 1. 5 s `ops_incidents` -> Slack relay with 10-minute `dedupe_key` collapsing
 *    and Bryson DM (`SLACK_USER_BRYSON`) on `critical` severity.
 * 2. Stale `service_heartbeats` (> 90 s) alert for `wfdj-bot` and `wfdj-worker`
 *    plus bot Socket Mode down (> 2 min) and slow ack p99 (> 1500 ms).
 * 3. Neon-down (> 2 min) direct `SLACK_ALERT_WEBHOOK_URL` fallback.
 * 4. 60 s `HEALTHCHECK_PING_URL` dead-man ping including active-session flag.
 */

import {
  recordIncident,
  type IncidentSeverity,
  type Logger,
  type Queryable,
  type ServiceName,
  type WatchdogConfig,
} from '../shared/index.js';

export type IncidentRelayConfig = Pick<
  WatchdogConfig,
  | 'SLACK_BOT_TOKEN'
  | 'SLACK_CHANNEL_OPS'
  | 'SLACK_CHANNEL_BRAIN'
  | 'SLACK_USER_BRYSON'
  | 'SLACK_ALERT_WEBHOOK_URL'
  | 'HEALTHCHECK_PING_URL'
  | 'WFDJ_STUB'
>;

export interface OpsIncidentRow {
  id: string;
  severity: IncidentSeverity;
  source: string;
  message: string;
  payload: Record<string, unknown>;
  dedupe_key: string | null;
  gpu_session_id: string | null;
  job_id: string | null;
  work_item_id: string | null;
  relayed_to_slack_at: Date | string | null;
  created_at: Date | string;
}

export interface SlackSender {
  postChannelMessage(channel: string, text: string): Promise<void>;
  postDirectMessage(userId: string, text: string): Promise<void>;
  postWebhook(text: string): Promise<void>;
}

export interface IncidentRelayOptions {
  pool: Queryable;
  cfg: IncidentRelayConfig;
  logger: Logger;
  slack?: SlackSender;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  dedupeWindowMs?: number;
  heartbeatStaleMs?: number;
  neonDownThresholdMs?: number;
}

export interface RelayResult {
  fetchedCount: number;
  postedCount: number;
  suppressedCount: number;
  dmCount: number;
  neonDownFallbackSent: boolean;
}

export interface HeartbeatCheckResult {
  staleServices: ServiceName[];
  botSocketDownAlerted: boolean;
  ackSlowAlerted: boolean;
  neonDownFallbackSent: boolean;
}

export interface DeadManPingResult {
  sent: boolean;
  activeSession: 'true' | 'false' | 'unknown';
  body: string;
}

export function createHttpSlackSender(opts: {
  botToken: string;
  webhookUrl: string;
  fetchImpl?: typeof fetch;
  stub?: boolean;
}): SlackSender {
  const fetchFn = opts.fetchImpl ?? globalThis.fetch;

  const postSlackApi = async (channel: string, text: string): Promise<void> => {
    if (opts.stub && !opts.fetchImpl) return;
    const resp = await fetchFn('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${opts.botToken}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({ channel, text }),
    });
    if (!resp.ok) {
      throw new Error(`Slack chat.postMessage HTTP ${resp.status}`);
    }
    const data = (await resp.json()) as { ok?: boolean; error?: string };
    if (!data.ok) {
      throw new Error(`Slack chat.postMessage error: ${data.error ?? 'unknown'}`);
    }
  };

  return {
    postChannelMessage: (channel, text) => postSlackApi(channel, text),
    postDirectMessage: (userId, text) => postSlackApi(userId, text),
    postWebhook: async (text) => {
      if (opts.stub && !opts.fetchImpl) return;
      const resp = await fetchFn(opts.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      if (!resp.ok) {
        throw new Error(`Slack webhook HTTP ${resp.status}`);
      }
    },
  };
}

const SEVERITY_EMOJI: Readonly<Record<IncidentSeverity, string>> = {
  info: ':information_source:',
  warn: ':warning:',
  error: ':red_circle:',
  critical: ':rotating_light:',
};

function formatIncidentText(
  incident: OpsIncidentRow,
  count: number,
): string {
  const emoji = SEVERITY_EMOJI[incident.severity] ?? ':bell:';
  const countSuffix = count > 1 ? ` (x${count})` : '';
  return `${emoji} *[${incident.severity.toUpperCase()}]* \`${incident.source}\` — ${incident.message}${countSuffix}`;
}

export class IncidentRelay {
  private readonly pool: Queryable;
  private readonly cfg: IncidentRelayConfig;
  private readonly logger: Logger;
  private readonly slack: SlackSender;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;
  private readonly dedupeWindowMs: number;
  private readonly heartbeatStaleMs: number;
  private readonly neonDownThresholdMs: number;

  private readonly lastRelayedByKey = new Map<string, number>();
  private firstDbErrorAtMs: number | null = null;
  private lastNeonDownAlertAtMs: number | null = null;
  private firstBotSocketDownAtMs: number | null = null;
  private lastBotSocketAlertAtMs: number | null = null;

  constructor(opts: IncidentRelayOptions) {
    this.pool = opts.pool;
    this.cfg = opts.cfg;
    this.logger = opts.logger.child({ component: 'incident_relay' });
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
    this.now = opts.now ?? (() => new Date());
    this.dedupeWindowMs = opts.dedupeWindowMs ?? 10 * 60_000;
    this.heartbeatStaleMs = opts.heartbeatStaleMs ?? 90_000;
    this.neonDownThresholdMs = opts.neonDownThresholdMs ?? 2 * 60_000;
    this.slack =
      opts.slack ??
      createHttpSlackSender({
        botToken: opts.cfg.SLACK_BOT_TOKEN,
        webhookUrl: opts.cfg.SLACK_ALERT_WEBHOOK_URL,
        fetchImpl: opts.fetchImpl,
        stub: opts.cfg.WFDJ_STUB,
      });
  }

  private async handleDbError(context: string, err: unknown, nowUtc: Date): Promise<boolean> {
    const nowMs = nowUtc.getTime();
    if (this.firstDbErrorAtMs === null) {
      this.firstDbErrorAtMs = nowMs;
    }
    const outageMs = nowMs - this.firstDbErrorAtMs;
    this.logger.error('watchdog_db_query_failed', {
      context,
      outageMs,
      err,
    });

    if (outageMs >= this.neonDownThresholdMs) {
      const canAlert =
        this.lastNeonDownAlertAtMs === null ||
        nowMs - this.lastNeonDownAlertAtMs >= this.dedupeWindowMs;
      if (canAlert) {
        const outageMin = (outageMs / 60_000).toFixed(1);
        const msg =
          `:rotating_light: *[CRITICAL] Neon DB unreachable for ${outageMin} min* ` +
          `(context: \`${context}\`). Watchdog falling back to direct webhook. ` +
          `Error: ${err instanceof Error ? err.message : String(err)}`;
        try {
          await this.slack.postWebhook(msg);
          this.lastNeonDownAlertAtMs = nowMs;
          return true;
        } catch (webhookErr) {
          this.logger.error('watchdog_neon_down_webhook_failed', { err: webhookErr });
        }
      }
    }
    return false;
  }

  private markDbHealthy(): void {
    this.firstDbErrorAtMs = null;
  }

  private pruneDedupeCache(nowMs: number): void {
    for (const [k, ts] of this.lastRelayedByKey.entries()) {
      if (nowMs - ts >= this.dedupeWindowMs) {
        this.lastRelayedByKey.delete(k);
      }
    }
  }

  /**
   * 5 s `ops_incidents` Slack relay with 10-minute `dedupe_key` collapsing
   * and Bryson DM on `critical`.
   */
  async relayPendingIncidents(nowOverride?: Date): Promise<RelayResult> {
    const nowUtc = nowOverride ?? this.now();
    const nowMs = nowUtc.getTime();
    const result: RelayResult = {
      fetchedCount: 0,
      postedCount: 0,
      suppressedCount: 0,
      dmCount: 0,
      neonDownFallbackSent: false,
    };

    let rows: OpsIncidentRow[];
    try {
      const res = await this.pool.query<OpsIncidentRow>(
        `SELECT *
           FROM ops_incidents
          WHERE relayed_to_slack_at IS NULL
          ORDER BY created_at ASC
          LIMIT 100`,
      );
      rows = res.rows;
      this.markDbHealthy();
    } catch (err) {
      result.neonDownFallbackSent = await this.handleDbError(
        'relayPendingIncidents',
        err,
        nowUtc,
      );
      return result;
    }

    result.fetchedCount = rows.length;
    if (rows.length === 0) return result;

    this.pruneDedupeCache(nowMs);

    // Collapse rows within this batch by dedupe_key (null dedupe_keys stay distinct)
    interface IncidentGroup {
      dedupeKey: string | null;
      representative: OpsIncidentRow;
      ids: string[];
      hasCritical: boolean;
    }

    const groups: IncidentGroup[] = [];
    const byKey = new Map<string, IncidentGroup>();

    for (const row of rows) {
      if (row.dedupe_key) {
        const existing = byKey.get(row.dedupe_key);
        if (existing) {
          existing.ids.push(row.id);
          if (row.severity === 'critical') {
            existing.hasCritical = true;
            existing.representative = row;
          }
          continue;
        }
        const group: IncidentGroup = {
          dedupeKey: row.dedupe_key,
          representative: row,
          ids: [row.id],
          hasCritical: row.severity === 'critical',
        };
        byKey.set(row.dedupe_key, group);
        groups.push(group);
      } else {
        groups.push({
          dedupeKey: null,
          representative: row,
          ids: [row.id],
          hasCritical: row.severity === 'critical',
        });
      }
    }

    const relayedIds: string[] = [];

    for (const group of groups) {
      // Check 10-minute dedupe window
      if (group.dedupeKey) {
        const prevAt = this.lastRelayedByKey.get(group.dedupeKey);
        if (prevAt !== undefined && nowMs - prevAt < this.dedupeWindowMs) {
          result.suppressedCount += group.ids.length;
          relayedIds.push(...group.ids);
          continue;
        }
      }

      const targetChannel =
        group.representative.payload?.channel === 'brain'
          ? this.cfg.SLACK_CHANNEL_BRAIN
          : this.cfg.SLACK_CHANNEL_OPS;
      const text = formatIncidentText(group.representative, group.ids.length);

      try {
        await this.slack.postChannelMessage(targetChannel, text);
      } catch (slackErr) {
        this.logger.warn('incident_relay_bot_post_failed_using_webhook', {
          channel: targetChannel,
          err: slackErr,
        });
        try {
          await this.slack.postWebhook(text);
        } catch (webhookErr) {
          this.logger.error('incident_relay_all_transports_failed', { err: webhookErr });
          continue;
        }
      }

      result.postedCount += 1;
      if (group.dedupeKey) {
        this.lastRelayedByKey.set(group.dedupeKey, nowMs);
      }
      relayedIds.push(...group.ids);

      // Critical incidents ALSO DM Bryson (§12.1)
      if (group.hasCritical) {
        try {
          await this.slack.postDirectMessage(this.cfg.SLACK_USER_BRYSON, text);
          result.dmCount += 1;
        } catch (dmErr) {
          this.logger.error('incident_relay_critical_dm_failed', {
            userId: this.cfg.SLACK_USER_BRYSON,
            err: dmErr,
          });
        }
      }
    }

    if (relayedIds.length > 0) {
      try {
        await this.pool.query(
          `UPDATE ops_incidents
              SET relayed_to_slack_at = $2
            WHERE id = ANY($1::uuid[])`,
          [relayedIds, nowUtc.toISOString()],
        );
      } catch (err) {
        this.logger.error('incident_relay_stamp_failed', { err, count: relayedIds.length });
      }
    }

    return result;
  }

  /**
   * Monitors `service_heartbeats` for stale `wfdj-bot` / `wfdj-worker` (> 90 s),
   * bot Socket Mode disconnects (> 2 min), and slow Slack ack p99 (> 1500 ms).
   */
  async checkServiceHeartbeats(nowOverride?: Date): Promise<HeartbeatCheckResult> {
    const nowUtc = nowOverride ?? this.now();
    const nowMs = nowUtc.getTime();
    const result: HeartbeatCheckResult = {
      staleServices: [],
      botSocketDownAlerted: false,
      ackSlowAlerted: false,
      neonDownFallbackSent: false,
    };

    let rows: Array<{ service: ServiceName; at: Date | string; detail: Record<string, unknown> }>;
    try {
      const res = await this.pool.query<{
        service: ServiceName;
        at: Date | string;
        detail: Record<string, unknown>;
      }>(
        `SELECT service, at, detail
           FROM service_heartbeats
          WHERE service IN ('wfdj-bot', 'wfdj-worker')`,
      );
      rows = res.rows;
      this.markDbHealthy();
    } catch (err) {
      result.neonDownFallbackSent = await this.handleDbError(
        'checkServiceHeartbeats',
        err,
        nowUtc,
      );
      return result;
    }

    const byService = new Map<
      ServiceName,
      { atMs: number; detail: Record<string, unknown> }
    >();
    for (const row of rows) {
      const atMs = row.at instanceof Date ? row.at.getTime() : Date.parse(row.at);
      byService.set(row.service, { atMs, detail: row.detail ?? {} });
    }

    const monitored: ServiceName[] = ['wfdj-bot', 'wfdj-worker'];
    for (const svc of monitored) {
      const entry = byService.get(svc);
      if (!entry || nowMs - entry.atMs > this.heartbeatStaleMs) {
        result.staleServices.push(svc);
        const ageSec = entry ? Math.round((nowMs - entry.atMs) / 1000) : null;
        try {
          await recordIncident(this.pool, {
            severity: 'error',
            source: 'watchdog',
            dedupeKey: `heartbeat:stale:${svc}`,
            message:
              ageSec === null
                ? `Service heartbeat missing for \`${svc}\` (expected every 30 s).`
                : `Service \`${svc}\` heartbeat stale (${ageSec} s > ${Math.round(this.heartbeatStaleMs / 1000)} s).`,
            payload: { service: svc, age_sec: ageSec },
          });
        } catch (err) {
          this.logger.warn('heartbeat_stale_incident_write_failed', { service: svc, err });
        }
      }
    }

    // Check bot socket state & 1 h ack p99 (§10.7, §12.1)
    const botEntry = byService.get('wfdj-bot');
    if (botEntry) {
      const socketState = botEntry.detail.socket;
      if (typeof socketState === 'string' && socketState !== 'connected' && socketState !== 'open') {
        if (this.firstBotSocketDownAtMs === null) {
          this.firstBotSocketDownAtMs = nowMs;
        }
        const downMs = nowMs - this.firstBotSocketDownAtMs;
        if (
          downMs >= 2 * 60_000 &&
          (this.lastBotSocketAlertAtMs === null ||
            nowMs - this.lastBotSocketAlertAtMs >= this.dedupeWindowMs)
        ) {
          await this.slack
            .postWebhook(
              `:red_circle: *[ERROR] wfdj-bot Slack Socket Mode down* (state=\`${socketState}\` for ${(downMs / 60_000).toFixed(1)} min).`,
            )
            .catch((err) => {
              this.logger.error('bot_socket_down_webhook_failed', { err });
            });
          this.lastBotSocketAlertAtMs = nowMs;
          result.botSocketDownAlerted = true;
        }
      } else {
        this.firstBotSocketDownAtMs = null;
      }

      const ackP99 = Number(botEntry.detail.ack_p99_1h_ms);
      if (Number.isFinite(ackP99) && ackP99 > 1500) {
        result.ackSlowAlerted = true;
        try {
          await recordIncident(this.pool, {
            severity: 'warn',
            source: 'watchdog',
            dedupeKey: 'slack:ack_slow',
            message: `Slack ack p99 over 1 h is ${Math.round(ackP99)} ms (> 1500 ms target).`,
            payload: { ack_p99_1h_ms: ackP99 },
          });
        } catch (err) {
          this.logger.warn('ack_slow_incident_write_failed', { err });
        }
      }
    }

    return result;
  }

  /**
   * 60 s external dead-man ping (`HEALTHCHECK_PING_URL`), including whether a
   * GPU session is currently active so `#wfdj-alerts` shows whether money is at risk (§10.5).
   */
  async sendDeadManPing(nowOverride?: Date): Promise<DeadManPingResult> {
    const nowUtc = nowOverride ?? this.now();
    let activeSession: 'true' | 'false' | 'unknown' = 'unknown';
    let sessionDetail = '';

    try {
      const res = await this.pool.query<{ id: string; status: string; pod_id: string | null }>(
        `SELECT id, status, pod_id
           FROM gpu_sessions
          WHERE status IN ('starting', 'on', 'draining', 'stopping')
          LIMIT 1`,
      );
      this.markDbHealthy();
      if (res.rows[0]) {
        activeSession = 'true';
        sessionDetail = ` session_id=${res.rows[0].id} status=${res.rows[0].status} pod_id=${res.rows[0].pod_id ?? 'none'}`;
      } else {
        activeSession = 'false';
      }
    } catch (err) {
      await this.handleDbError('sendDeadManPing', err, nowUtc);
      activeSession = 'unknown';
    }

    const body = `wfdj-watchdog ok ts=${nowUtc.toISOString()} active_session=${activeSession}${sessionDetail}`;

    if (this.cfg.WFDJ_STUB && this.fetchImpl === globalThis.fetch) {
      return { sent: true, activeSession, body };
    }

    try {
      const resp = await this.fetchImpl(this.cfg.HEALTHCHECK_PING_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        body,
      });
      if (!resp.ok) {
        this.logger.warn('deadman_ping_non_2xx', { status: resp.status });
        return { sent: false, activeSession, body };
      }
      return { sent: true, activeSession, body };
    } catch (err) {
      this.logger.warn('deadman_ping_error', { err });
      return { sent: false, activeSession, body };
    }
  }
}
