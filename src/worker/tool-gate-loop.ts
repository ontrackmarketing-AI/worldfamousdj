/**
 * Independent non-blocking 1 s `tool_gate_requests` polling loop
 * (WFDJ-PRD.md §7.3, §8.4, §10.3, Amendment #10).
 *
 * Runs alongside `LaneBoundedWorker` so heavy batch jobs never block tool gates.
 * Defaults to fail-closed (`denied` / `decided_by='outage'`) whenever Jev J8 is
 * unconfigured, degraded, or throws.
 */

import type { Logger, Queryable, ToolGateStatus } from '../shared/index.js';

export interface ToolGateRequestRow {
  id: string;
  job_id: string;
  generation_id: string | null;
  verb: string;
  args_summary: Record<string, unknown>;
  project_diff: Record<string, unknown>;
  status: ToolGateStatus;
  decided_by: string | null;
  jev_answers: Record<string, unknown> | null;
  reason: string | null;
  slack_message_ts: string | null;
  created_at: Date;
  decided_at: Date | null;
  expires_at: Date;
}

export interface ToolGateEvaluation {
  decision: 'allowed' | 'denied' | 'asked';
  decidedBy: string;
  reason: string;
  jevAnswers?: Record<string, unknown> | null;
  jevDegraded?: boolean;
}

export type EvaluateToolGateFn = (
  req: ToolGateRequestRow,
) => Promise<ToolGateEvaluation>;

export type PostToolGateApprovalCardFn = (
  req: ToolGateRequestRow,
  evaluation: ToolGateEvaluation,
) => Promise<{ ts?: string } | void>;

export interface ToolGateLoopOptions {
  pool: Queryable;
  logger: Logger;
  intervalMs?: number;
  evaluateToolGate?: EvaluateToolGateFn;
  postApprovalCard?: PostToolGateApprovalCardFn;
  slackBotToken?: string;
  slackChannelId?: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

export interface ToolGateTickResult {
  expiredCount: number;
  processedCount: number;
  allowedCount: number;
  deniedCount: number;
  askedCount: number;
}

/**
 * Default fail-closed evaluator used until Wave 6 wires Jev J8 (§7.3).
 */
export const failClosedToolGateEvaluator: EvaluateToolGateFn = async (
  req,
): Promise<ToolGateEvaluation> => ({
  decision: 'denied',
  decidedBy: 'outage',
  reason: `Tool gate fail-closed for '${req.verb}': Jev J8 evaluator unavailable`,
  jevAnswers: null,
  jevDegraded: true,
});

/**
 * Builds Block Kit payload with Curator Approve / Deny buttons for an `asked` tool gate.
 */
export function buildToolGateSlackBlocks(
  req: ToolGateRequestRow,
  evaluation: ToolGateEvaluation,
): unknown[] {
  const argsPreview = JSON.stringify(req.args_summary ?? {}).slice(0, 600);
  return [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text:
          `:shield: *Tool Gate Approval Needed* — \`${req.verb}\`\n` +
          `*Reason:* ${evaluation.reason}\n` +
          `*Job:* \`${req.job_id}\`${req.generation_id ? ` · *Gen:* \`${req.generation_id}\`` : ''}\n` +
          `*Args:* \`${argsPreview}\``,
      },
    },
    {
      type: 'actions',
      block_id: `tool_gate_${req.id}`,
      elements: [
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Approve' },
          style: 'primary',
          action_id: 'tool_gate_approve',
          value: req.id,
        },
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Deny' },
          style: 'danger',
          action_id: 'tool_gate_deny',
          value: req.id,
        },
      ],
    },
  ];
}

export function createSlackToolGateCardPoster(opts: {
  slackBotToken: string;
  slackChannelId: string;
  fetchImpl?: typeof fetch;
}): PostToolGateApprovalCardFn {
  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  return async (req, evaluation) => {
    const resp = await fetchFn('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${opts.slackBotToken}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({
        channel: opts.slackChannelId,
        text: `Tool gate approval requested for ${req.verb}: ${evaluation.reason}`,
        blocks: buildToolGateSlackBlocks(req, evaluation),
      }),
    });
    if (!resp.ok) {
      throw new Error(`Slack chat.postMessage HTTP ${resp.status}`);
    }
    const body = (await resp.json()) as { ok?: boolean; ts?: string; error?: string };
    if (!body.ok) {
      throw new Error(`Slack chat.postMessage failed: ${body.error ?? 'unknown_error'}`);
    }
    return { ts: body.ts };
  };
}

export class ToolGateLoop {
  private readonly pool: Queryable;
  private readonly logger: Logger;
  private readonly intervalMs: number;
  private readonly evaluateToolGate: EvaluateToolGateFn;
  private readonly postApprovalCard?: PostToolGateApprovalCardFn;
  private readonly now: () => Date;

  private timer: NodeJS.Timeout | null = null;
  private runningTick = false;
  private stopping = false;
  private activePromise: Promise<ToolGateTickResult> | null = null;

  constructor(opts: ToolGateLoopOptions) {
    this.pool = opts.pool;
    this.logger = opts.logger.child({ component: 'tool_gate_loop' });
    this.intervalMs = opts.intervalMs ?? 1_000;
    this.evaluateToolGate = opts.evaluateToolGate ?? failClosedToolGateEvaluator;
    this.now = opts.now ?? (() => new Date());

    if (opts.postApprovalCard) {
      this.postApprovalCard = opts.postApprovalCard;
    } else if (opts.slackBotToken && opts.slackChannelId) {
      this.postApprovalCard = createSlackToolGateCardPoster({
        slackBotToken: opts.slackBotToken,
        slackChannelId: opts.slackChannelId,
        fetchImpl: opts.fetchImpl,
      });
    }
  }

  async tick(): Promise<ToolGateTickResult> {
    const summary: ToolGateTickResult = {
      expiredCount: 0,
      processedCount: 0,
      allowedCount: 0,
      deniedCount: 0,
      askedCount: 0,
    };

    if (this.runningTick) return summary;
    this.runningTick = true;

    const run = async (): Promise<ToolGateTickResult> => {
      const nowIso = this.now().toISOString();

      // 1. Expire rows past expires_at (pending or asked)
      const expRes = await this.pool.query<{ id: string }>(
        `UPDATE tool_gate_requests
            SET status = 'expired',
                decided_by = COALESCE(decided_by, 'timeout'),
                reason = COALESCE(reason, 'Approval window expired'),
                decided_at = $1
          WHERE status IN ('pending', 'asked')
            AND expires_at <= $1
          RETURNING id`,
        [nowIso],
      );
      summary.expiredCount = expRes.rows.length;

      // 2. Fetch pending non-expired requests
      const pendingRes = await this.pool.query<ToolGateRequestRow>(
        `SELECT *
           FROM tool_gate_requests
          WHERE status = 'pending'
            AND expires_at > $1
          ORDER BY created_at ASC
          LIMIT 10`,
        [nowIso],
      );

      for (const req of pendingRes.rows) {
        if (this.stopping) break;

        let evaluation: ToolGateEvaluation;
        try {
          evaluation = await this.evaluateToolGate(req);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn('tool_gate_eval_error_fail_closed', {
            requestId: req.id,
            verb: req.verb,
            err: msg,
          });
          evaluation = {
            decision: 'denied',
            decidedBy: 'outage',
            reason: `Evaluator error (fail-closed): ${msg.slice(0, 300)}`,
            jevAnswers: null,
            jevDegraded: true,
          };
        }

        if (evaluation.decision === 'asked') {
          let slackTs: string | null = null;
          if (this.postApprovalCard) {
            try {
              const cardRes = await this.postApprovalCard(req, evaluation);
              slackTs = cardRes?.ts ?? null;
            } catch (err) {
              this.logger.error('tool_gate_slack_card_failed', {
                requestId: req.id,
                verb: req.verb,
                err,
              });
            }
          }

          await this.pool.query(
            `UPDATE tool_gate_requests
                SET status = 'asked',
                    decided_by = $2,
                    jev_answers = $3::jsonb,
                    reason = $4,
                    slack_message_ts = COALESCE($5, slack_message_ts)
              WHERE id = $1
                AND status = 'pending'`,
            [
              req.id,
              evaluation.decidedBy,
              evaluation.jevAnswers ? JSON.stringify(evaluation.jevAnswers) : null,
              evaluation.reason,
              slackTs,
            ],
          );
          summary.askedCount += 1;
        } else {
          await this.pool.query(
            `UPDATE tool_gate_requests
                SET status = $2,
                    decided_by = $3,
                    jev_answers = $4::jsonb,
                    reason = $5,
                    decided_at = $6
              WHERE id = $1
                AND status = 'pending'`,
            [
              req.id,
              evaluation.decision,
              evaluation.decidedBy,
              evaluation.jevAnswers ? JSON.stringify(evaluation.jevAnswers) : null,
              evaluation.reason,
              nowIso,
            ],
          );
          if (evaluation.decision === 'allowed') {
            summary.allowedCount += 1;
          } else {
            summary.deniedCount += 1;
          }
        }
        summary.processedCount += 1;
      }

      return summary;
    };

    try {
      this.activePromise = run();
      return await this.activePromise;
    } catch (err) {
      this.logger.error('tool_gate_tick_error', { err });
      return summary;
    } finally {
      this.runningTick = false;
      this.activePromise = null;
    }
  }

  start(): void {
    if (this.timer) return;
    this.stopping = false;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.intervalMs);
    this.timer.unref?.();
    this.logger.info('tool_gate_loop_started', { intervalMs: this.intervalMs });
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.activePromise) {
      await this.activePromise.catch(() => undefined);
    }
    this.logger.info('tool_gate_loop_stopped');
  }
}
