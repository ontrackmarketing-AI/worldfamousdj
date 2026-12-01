/**
 * Provider-agnostic Jev 1.14 ("System One") client & all 4 MVP call sites
 * (WFDJ-PRD.md v2.1 §7.3, §11.3):
 *
 * - J1 (`rerankAssetsJ1`): Call 1 — score per candidate, keep top 8 >= JEV_MIN_RELEVANCE (0.35)
 * - J2 (`checkAnswerabilityJ2`): Call 2 (sequential after J1 filters to <= 8) — `noul` check
 * - J4 (`pickExperimentFitJ4`): `choice` over active experiment codes + 'none' (outage -> 'none')
 * - J8 (`createJevToolGateEvaluator`): `choice` allow/deny/ask matching `EvaluateToolGateFn`
 *   (fail-closed `denied` / `decidedBy: 'outage'` on ANY error, timeout, or outage)
 */

import { z } from 'zod';
import type {
  ActorType,
  DecisionType,
  Logger,
  Queryable,
} from '../../shared/index.js';
import type {
  EvaluateToolGateFn,
  ToolGateEvaluation,
  ToolGateRequestRow,
} from '../tool-gate-loop.js';

export const DEFAULT_JEV_PATH = '/typesafe/v1/systemone';
export const DEFAULT_JEV_MODEL = 'typesafeai-jev-1-14-0';
export const DEFAULT_JEV_TIMEOUT_MS = 4_000;
export const DEFAULT_JEV_RETRY_DELAY_MS = 500;
export const MAX_JEV_STATE_TOKENS = 24_000;
/** Strict safety ceiling strictly below 24,000 tokens (32K reading safe). */
export const JEV_STATE_TOKEN_BUDGET = 23_500;

export const DEFAULT_JEV_MIN_RELEVANCE = 0.35;
export const DEFAULT_JEV_ANSWERABLE_MIN = 0.5;
export const DEFAULT_JEV_GATE_ALLOW_MIN = 0.8;
export const DEFAULT_JEV_GATE_DENY_MIN = 0.5;
export const DEFAULT_JEV_KEEP = 8;

// ---------------------------------------------------------------------------
// Question & Answer Schemas / Types
// ---------------------------------------------------------------------------

export interface JevScoreQuestion {
  id: string;
  type: 'score';
  prompt: string;
  candidate_id?: string;
}

export interface JevNoulQuestion {
  id: string;
  type: 'noul';
  prompt: string;
}

export interface JevChoiceQuestion {
  id: string;
  type: 'choice';
  prompt: string;
  choices: readonly string[];
}

export interface JevBoxQuestion {
  id: string;
  type: 'box';
  prompt: string;
}

export type JevQuestion =
  | JevScoreQuestion
  | JevNoulQuestion
  | JevChoiceQuestion
  | JevBoxQuestion;

const unitProbSchema = z.number().finite().min(0).max(1);

export const jevScoreAnswerSchema = z.object({
  id: z.string().min(1),
  type: z.literal('score'),
  score: unitProbSchema,
  candidate_id: z.string().min(1).optional(),
});

export const jevNoulAnswerSchema = z.object({
  id: z.string().min(1),
  type: z.literal('noul'),
  probs: z.object({
    yes: unitProbSchema,
    no: unitProbSchema,
    unclear: unitProbSchema,
  }),
});

export const jevChoiceAnswerSchema = z.object({
  id: z.string().min(1),
  type: z.literal('choice'),
  choice: z.string().min(1),
  probs: z.record(z.string(), unitProbSchema),
});

export const jevBoxAnswerSchema = z.object({
  id: z.string().min(1),
  type: z.literal('box'),
  value: z.record(z.string(), z.unknown()),
});

export const jevAnswerSchema = z.discriminatedUnion('type', [
  jevScoreAnswerSchema,
  jevNoulAnswerSchema,
  jevChoiceAnswerSchema,
  jevBoxAnswerSchema,
]);

export type JevScoreAnswer = z.infer<typeof jevScoreAnswerSchema>;
export type JevNoulAnswer = z.infer<typeof jevNoulAnswerSchema>;
export type JevChoiceAnswer = z.infer<typeof jevChoiceAnswerSchema>;
export type JevBoxAnswer = z.infer<typeof jevBoxAnswerSchema>;
export type JevAnswer = z.infer<typeof jevAnswerSchema>;

const jevRawResponseSchema = z.object({
  model: z.string().optional(),
  answers: z.array(jevAnswerSchema),
});

export type JevOutageReason =
  | 'disabled'
  | 'timeout'
  | 'http_error'
  | 'network_error'
  | 'invalid_schema'
  | 'unknown_id';

export class JevOutageError extends Error {
  readonly reason: JevOutageReason;
  readonly statusCode?: number;

  constructor(reason: JevOutageReason, message: string, statusCode?: number) {
    super(message);
    this.name = 'JevOutageError';
    this.reason = reason;
    this.statusCode = statusCode;
  }
}

export interface JevDecisionLogContext {
  decisionType: DecisionType;
  summary: string;
  planningSessionId?: string | null;
  generationId?: string | null;
  jobId?: string | null;
  actorType?: ActorType;
  actorId?: string;
  thresholds?: Record<string, unknown>;
  candidates?: unknown;
  chosen?: unknown;
}

export interface JevAskOptions {
  /** Allowed candidate/choice IDs; any unknown ID returned by Jev counts as an outage (§7.3). */
  knownIds?: ReadonlySet<string> | readonly string[];
  signal?: AbortSignal;
  /** Optional decision-log metadata when `HttpJevClient` logs directly. */
  decisionContext?: JevDecisionLogContext;
  /** Skip client-level auto decision_log write when caller logs a richer site-level row. */
  skipClientDecisionLog?: boolean;
}

export interface JevAskResult {
  model: string;
  answers: JevAnswer[];
  latencyMs: number;
  truncatedState: boolean;
  estimatedStateTokens: number;
}

export interface JevClient {
  readonly model: string;
  readonly enabled: boolean;
  ask(
    state: string,
    questions: readonly JevQuestion[],
    options?: JevAskOptions,
  ): Promise<JevAskResult>;
}

// ---------------------------------------------------------------------------
// State Token Budget (< 24,000 tokens) & Answer Validation
// ---------------------------------------------------------------------------

/** Conservative token estimator (4 chars per token). */
export function estimateJevTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

/**
 * Truncates state strictly below 24,000 tokens (default 23,500 tokens) using
 * head+tail preservation with an explicit truncation marker (§7.3).
 */
export function truncateJevState(
  state: string,
  maxTokens: number = JEV_STATE_TOKEN_BUDGET,
): { state: string; truncated: boolean; estimatedTokens: number } {
  const safeMaxTokens = Math.min(MAX_JEV_STATE_TOKENS - 1, Math.max(256, Math.floor(maxTokens)));
  const currentTokens = estimateJevTokens(state);
  if (currentTokens <= safeMaxTokens) {
    return { state, truncated: false, estimatedTokens: currentTokens };
  }

  const marker = '\n...[TRUNCATED TO FIT JEV <24K TOKEN BUDGET]...\n';
  const maxChars = safeMaxTokens * 4 - marker.length;
  const headChars = Math.floor(maxChars * 0.7);
  const tailChars = Math.max(0, maxChars - headChars);
  const truncatedText = `${state.slice(0, headChars)}${marker}${tailChars > 0 ? state.slice(state.length - tailChars) : ''}`;
  return {
    state: truncatedText,
    truncated: true,
    estimatedTokens: estimateJevTokens(truncatedText),
  };
}

/**
 * Validates raw Jev response JSON against Zod schema AND verifies every returned
 * answer matches a requested question ID, question type, allowed choice, and known IDs.
 * Throws `JevOutageError` on any violation (§7.3).
 */
export function validateJevAnswers(
  rawJson: unknown,
  questions: readonly JevQuestion[],
  knownIds?: ReadonlySet<string> | readonly string[],
): JevAnswer[] {
  const parsed = jevRawResponseSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new JevOutageError(
      'invalid_schema',
      `Jev response failed Zod validation: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  }

  const questionById = new Map<string, JevQuestion>();
  for (const q of questions) {
    questionById.set(q.id, q);
  }

  const knownSet: ReadonlySet<string> | null = knownIds
    ? knownIds instanceof Set
      ? knownIds
      : new Set(knownIds)
    : null;

  const seenIds = new Set<string>();
  const validated: JevAnswer[] = [];

  for (const ans of parsed.data.answers) {
    const q = questionById.get(ans.id);
    if (!q) {
      throw new JevOutageError(
        'unknown_id',
        `Jev answer referenced unknown question id '${ans.id}'`,
      );
    }
    if (seenIds.has(ans.id)) {
      throw new JevOutageError(
        'invalid_schema',
        `Jev response contained duplicate answer for question id '${ans.id}'`,
      );
    }
    if (ans.type !== q.type) {
      throw new JevOutageError(
        'invalid_schema',
        `Jev answer type '${ans.type}' does not match question '${q.id}' type '${q.type}'`,
      );
    }

    if (ans.type === 'score') {
      const candidateId = ans.candidate_id ?? (q as JevScoreQuestion).candidate_id ?? ans.id;
      if (knownSet && !knownSet.has(candidateId)) {
        throw new JevOutageError(
          'unknown_id',
          `Jev score answer referenced unknown candidate id '${candidateId}'`,
        );
      }
    }

    if (ans.type === 'choice') {
      const allowedChoices = new Set((q as JevChoiceQuestion).choices);
      if (!allowedChoices.has(ans.choice)) {
        throw new JevOutageError(
          'unknown_id',
          `Jev choice answer '${ans.choice}' is not in allowed choices [${[...allowedChoices].join(', ')}]`,
        );
      }
      for (const probKey of Object.keys(ans.probs)) {
        if (!allowedChoices.has(probKey)) {
          throw new JevOutageError(
            'unknown_id',
            `Jev choice probs referenced unknown label '${probKey}'`,
          );
        }
      }
      if (knownSet && !knownSet.has(ans.choice)) {
        throw new JevOutageError(
          'unknown_id',
          `Jev choice '${ans.choice}' is not in knownIds`,
        );
      }
    }

    seenIds.add(ans.id);
    validated.push(ans);
  }

  if (validated.length !== questions.length) {
    throw new JevOutageError(
      'invalid_schema',
      `Jev response returned ${validated.length} answers for ${questions.length} questions`,
    );
  }

  return validated;
}

// ---------------------------------------------------------------------------
// Decision Log Writer (append-only `decision_log` table)
// ---------------------------------------------------------------------------

export interface WriteJevDecisionLogParams {
  decisionType: DecisionType;
  summary: string;
  model: string;
  questions: readonly JevQuestion[];
  answers: readonly JevAnswer[] | null;
  thresholds: Record<string, unknown>;
  candidates: unknown;
  chosen: unknown;
  jevDegraded: boolean;
  error?: string | null;
  planningSessionId?: string | null;
  generationId?: string | null;
  jobId?: string | null;
  actorType?: ActorType;
  actorId?: string;
}

export async function writeJevDecisionLog(
  client: Queryable,
  params: WriteJevDecisionLogParams,
): Promise<{ id: string } | null> {
  const payload = {
    model: params.model,
    questions: params.questions,
    answers: params.answers,
    thresholds: params.thresholds,
    candidates: params.candidates,
    chosen: params.chosen,
    ...(params.error ? { error: params.error } : {}),
  };

  const res = await client.query<{ id: string }>(
    `INSERT INTO decision_log (
       planning_session_id, generation_id, job_id,
       decision_type, summary, payload,
       actor_type, actor_id, jev_degraded
     )
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)
     RETURNING id`,
    [
      params.planningSessionId ?? null,
      params.generationId ?? null,
      params.jobId ?? null,
      params.decisionType,
      params.summary,
      JSON.stringify(payload),
      params.actorType ?? 'system',
      params.actorId ?? 'jev',
      params.jevDegraded,
    ],
  );
  return res.rows[0] ?? null;
}

// ---------------------------------------------------------------------------
// HttpJevClient
// ---------------------------------------------------------------------------

export interface HttpJevClientConfig {
  baseUrl: string;
  token: string;
  path?: string;
  model?: string;
  enabled?: boolean;
  timeoutMs?: number;
  retryDelayMs?: number;
  maxStateTokens?: number;
  db?: Queryable;
  logger?: Logger;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
}

export class HttpJevClient implements JevClient {
  readonly model: string;
  readonly enabled: boolean;

  private readonly endpointUrl: string;
  private readonly token: string;
  private readonly timeoutMs: number;
  private readonly retryDelayMs: number;
  private readonly maxStateTokens: number;
  private readonly db?: Queryable;
  private readonly logger?: Logger;
  private readonly fetchImpl: typeof fetch;
  private readonly sleepImpl: (ms: number) => Promise<void>;

  constructor(cfg: HttpJevClientConfig) {
    if (!cfg.baseUrl) {
      throw new Error('HttpJevClient requires NEON_AI_GATEWAY_BASE_URL');
    }
    if (!cfg.token) {
      throw new Error('HttpJevClient requires NEON_AI_GATEWAY_TOKEN');
    }
    const cleanBase = cfg.baseUrl.replace(/\/+$/, '');
    const cleanPath = (cfg.path ?? DEFAULT_JEV_PATH).startsWith('/')
      ? (cfg.path ?? DEFAULT_JEV_PATH)
      : `/${cfg.path ?? DEFAULT_JEV_PATH}`;

    this.endpointUrl = `${cleanBase}${cleanPath}`;
    this.token = cfg.token;
    this.model = cfg.model ?? DEFAULT_JEV_MODEL;
    this.enabled = cfg.enabled ?? true;
    this.timeoutMs = cfg.timeoutMs ?? DEFAULT_JEV_TIMEOUT_MS;
    this.retryDelayMs = cfg.retryDelayMs ?? DEFAULT_JEV_RETRY_DELAY_MS;
    this.maxStateTokens = Math.min(
      MAX_JEV_STATE_TOKENS - 1,
      cfg.maxStateTokens ?? JEV_STATE_TOKEN_BUDGET,
    );
    this.db = cfg.db;
    this.logger = cfg.logger;
    this.fetchImpl = cfg.fetchImpl ?? globalThis.fetch;
    this.sleepImpl =
      cfg.sleepImpl ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  }

  private async maybeWriteDecisionLog(
    questions: readonly JevQuestion[],
    answers: readonly JevAnswer[] | null,
    jevDegraded: boolean,
    errorMsg: string | null,
    options?: JevAskOptions,
  ): Promise<void> {
    if (!this.db || options?.skipClientDecisionLog) return;
    const ctx = options?.decisionContext;
    try {
      await writeJevDecisionLog(this.db, {
        decisionType: ctx?.decisionType ?? 'plan',
        summary:
          ctx?.summary ??
          (jevDegraded
            ? `Jev call degraded (${errorMsg ?? 'outage'})`
            : `Jev call completed (${questions.length} questions)`),
        model: this.model,
        questions,
        answers,
        thresholds: ctx?.thresholds ?? {},
        candidates: ctx?.candidates ?? null,
        chosen: ctx?.chosen ?? null,
        jevDegraded,
        error: errorMsg,
        planningSessionId: ctx?.planningSessionId ?? null,
        generationId: ctx?.generationId ?? null,
        jobId: ctx?.jobId ?? null,
        actorType: ctx?.actorType ?? 'system',
        actorId: ctx?.actorId ?? 'jev',
      });
    } catch (err) {
      this.logger?.warn('jev_decision_log_write_failed', { err });
    }
  }

  private async executeSingleRequest(
    truncatedState: string,
    questions: readonly JevQuestion[],
    externalSignal?: AbortSignal,
  ): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`Jev request timed out after ${this.timeoutMs}ms`));
    }, this.timeoutMs);

    const onExternalAbort = (): void => {
      controller.abort(externalSignal?.reason ?? new Error('aborted'));
    };
    if (externalSignal) {
      if (externalSignal.aborted) {
        clearTimeout(timer);
        throw new JevOutageError('timeout', 'External abort signal already aborted');
      }
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const resp = await this.fetchImpl(this.endpointUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.token}`,
        },
        body: JSON.stringify({
          model: this.model,
          state: truncatedState,
          questions,
        }),
        signal: controller.signal,
      });

      if (!resp.ok) {
        const bodyText = await resp.text().catch(() => '');
        throw new JevOutageError(
          'http_error',
          `Jev HTTP ${resp.status}: ${bodyText.slice(0, 300)}`,
          resp.status,
        );
      }

      try {
        return (await resp.json()) as unknown;
      } catch (parseErr) {
        throw new JevOutageError(
          'invalid_schema',
          `Jev returned non-JSON body: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
        );
      }
    } catch (err) {
      if (err instanceof JevOutageError) {
        throw err;
      }
      const isAbort =
        controller.signal.aborted ||
        (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError'));
      throw new JevOutageError(
        isAbort ? 'timeout' : 'network_error',
        isAbort
          ? `Jev request timed out after ${this.timeoutMs}ms`
          : `Jev network error: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  async ask(
    state: string,
    questions: readonly JevQuestion[],
    options?: JevAskOptions,
  ): Promise<JevAskResult> {
    const startMs = Date.now();

    if (!this.enabled) {
      const err = new JevOutageError('disabled', 'JEV_ENABLED=false (outage simulated)');
      await this.maybeWriteDecisionLog(questions, null, true, err.message, options);
      throw err;
    }

    const prep = truncateJevState(state, this.maxStateTokens);
    let lastError: JevOutageError | null = null;

    // 1 initial attempt + 1 retry after 500 ms (§7.3).
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (attempt > 0) {
        await this.sleepImpl(this.retryDelayMs);
      }
      try {
        const rawJson = await this.executeSingleRequest(prep.state, questions, options?.signal);
        const answers = validateJevAnswers(rawJson, questions, options?.knownIds);
        const latencyMs = Date.now() - startMs;
        await this.maybeWriteDecisionLog(questions, answers, false, null, options);
        return {
          model: this.model,
          answers,
          latencyMs,
          truncatedState: prep.truncated,
          estimatedStateTokens: prep.estimatedTokens,
        };
      } catch (err) {
        const outage =
          err instanceof JevOutageError
            ? err
            : new JevOutageError(
                'network_error',
                err instanceof Error ? err.message : String(err),
              );
        lastError = outage;
        // Schema / unknown-id errors are still retried once per §7.3 ("one retry after 500 ms")
        // unless caller aborted externally.
        if (options?.signal?.aborted) break;
      }
    }

    const finalErr = lastError ?? new JevOutageError('network_error', 'Unknown Jev failure');
    await this.maybeWriteDecisionLog(questions, null, true, finalErr.message, options);
    throw finalErr;
  }
}

// ---------------------------------------------------------------------------
// StubJevClient (deterministic offline stub for WFDJ_STUB=1 & tests)
// ---------------------------------------------------------------------------

export interface StubJevCallRecord {
  index: number;
  state: string;
  questions: readonly JevQuestion[];
  truncatedState: boolean;
  estimatedStateTokens: number;
}

export type StubJevResponder = (
  state: string,
  questions: readonly JevQuestion[],
  callIndex: number,
) => JevAnswer[] | Promise<JevAnswer[]>;

export interface StubJevClientOptions {
  model?: string;
  enabled?: boolean;
  simulateOutage?: boolean;
  maxStateTokens?: number;
  defaultNoulYesProb?: number;
  responder?: StubJevResponder;
}

function tokenizeLower(text: string): Set<string> {
  const words = text.toLowerCase().match(/[a-z0-9_]+/g) ?? [];
  return new Set(words.filter((w) => w.length >= 2));
}

export class StubJevClient implements JevClient {
  readonly model: string;
  readonly enabled: boolean;
  readonly calls: StubJevCallRecord[] = [];

  private readonly simulateOutage: boolean;
  private readonly maxStateTokens: number;
  private readonly defaultNoulYesProb: number;
  private readonly responder?: StubJevResponder;

  constructor(opts: StubJevClientOptions = {}) {
    this.model = opts.model ?? DEFAULT_JEV_MODEL;
    this.enabled = opts.enabled ?? true;
    this.simulateOutage = opts.simulateOutage ?? false;
    this.maxStateTokens = opts.maxStateTokens ?? JEV_STATE_TOKEN_BUDGET;
    this.defaultNoulYesProb = opts.defaultNoulYesProb ?? 0.85;
    this.responder = opts.responder;
  }

  async ask(
    state: string,
    questions: readonly JevQuestion[],
    options?: JevAskOptions,
  ): Promise<JevAskResult> {
    const startMs = Date.now();
    const prep = truncateJevState(state, this.maxStateTokens);
    const callIndex = this.calls.length;
    this.calls.push({
      index: callIndex,
      state: prep.state,
      questions,
      truncatedState: prep.truncated,
      estimatedStateTokens: prep.estimatedTokens,
    });

    if (!this.enabled) {
      throw new JevOutageError('disabled', 'JEV_ENABLED=false (stub)');
    }
    if (this.simulateOutage) {
      throw new JevOutageError('http_error', 'StubJevClient simulated outage');
    }

    if (this.responder) {
      const custom = await this.responder(prep.state, questions, callIndex);
      const validated = validateJevAnswers({ answers: custom }, questions, options?.knownIds);
      return {
        model: this.model,
        answers: validated,
        latencyMs: Date.now() - startMs,
        truncatedState: prep.truncated,
        estimatedStateTokens: prep.estimatedTokens,
      };
    }

    const stateTokens = tokenizeLower(prep.state);
    const answers: JevAnswer[] = questions.map((q) => {
      if (q.type === 'score') {
        const promptTokens = tokenizeLower(q.prompt);
        let overlap = 0;
        for (const t of promptTokens) {
          if (stateTokens.has(t)) overlap += 1;
        }
        const ratio = promptTokens.size > 0 ? overlap / Math.min(promptTokens.size, 8) : 0;
        const score = Math.min(0.96, Math.max(0.2, 0.32 + ratio * 0.6));
        return {
          id: q.id,
          type: 'score',
          score: Math.round(score * 1000) / 1000,
          ...(q.candidate_id ? { candidate_id: q.candidate_id } : {}),
        };
      }

      if (q.type === 'noul') {
        const yes = this.defaultNoulYesProb;
        const no = Math.max(0, Math.round((1 - yes) * 0.7 * 1000) / 1000);
        const unclear = Math.max(0, Math.round((1 - yes - no) * 1000) / 1000);
        return {
          id: q.id,
          type: 'noul',
          probs: { yes, no, unclear },
        };
      }

      if (q.type === 'choice') {
        const choices = q.choices;
        // Tool gate heuristic for ['allow', 'deny', 'ask']
        if (choices.includes('allow') && choices.includes('deny') && choices.includes('ask')) {
          const lowerState = prep.state.toLowerCase();
          if (lowerState.includes('delete') || lowerState.includes('rm ') || lowerState.includes('lua')) {
            return {
              id: q.id,
              type: 'choice',
              choice: 'deny',
              probs: { allow: 0.05, deny: 0.85, ask: 0.1 },
            };
          }
          if (lowerState.includes('render') || lowerState.includes('overwrite')) {
            return {
              id: q.id,
              type: 'choice',
              choice: 'ask',
              probs: { allow: 0.4, deny: 0.15, ask: 0.45 },
            };
          }
          return {
            id: q.id,
            type: 'choice',
            choice: 'allow',
            probs: { allow: 0.9, deny: 0.03, ask: 0.07 },
          };
        }

        // Experiment fit heuristic: pick first choice whose code tokens appear in state, else 'none'
        let picked = choices.includes('none') ? 'none' : (choices[0] ?? 'none');
        for (const c of choices) {
          if (c === 'none') continue;
          const cTokens = tokenizeLower(c);
          let match = false;
          for (const t of cTokens) {
            if (stateTokens.has(t)) {
              match = true;
              break;
            }
          }
          if (match) {
            picked = c;
            break;
          }
        }
        const probs: Record<string, number> = {};
        const rest = choices.length > 1 ? 0.2 / (choices.length - 1) : 0;
        for (const c of choices) {
          probs[c] = c === picked ? 0.8 : Math.round(rest * 1000) / 1000;
        }
        return {
          id: q.id,
          type: 'choice',
          choice: picked,
          probs,
        };
      }

      return {
        id: q.id,
        type: 'box',
        value: {},
      };
    });

    const validated = validateJevAnswers({ answers }, questions, options?.knownIds);
    return {
      model: this.model,
      answers: validated,
      latencyMs: Date.now() - startMs,
      truncatedState: prep.truncated,
      estimatedStateTokens: prep.estimatedTokens,
    };
  }
}

export interface CreateJevClientConfig {
  WFDJ_STUB?: boolean;
  JEV_ENABLED?: boolean;
  NEON_AI_GATEWAY_BASE_URL?: string;
  NEON_AI_GATEWAY_TOKEN?: string;
  JEV_PATH?: string;
  JEV_MODEL?: string;
  JEV_TIMEOUT_MS?: number;
  db?: Queryable;
  logger?: Logger;
}

export function createJevClient(cfg: CreateJevClientConfig): JevClient {
  if (cfg.WFDJ_STUB) {
    return new StubJevClient({
      model: cfg.JEV_MODEL ?? DEFAULT_JEV_MODEL,
      enabled: cfg.JEV_ENABLED ?? true,
    });
  }
  return new HttpJevClient({
    baseUrl: cfg.NEON_AI_GATEWAY_BASE_URL ?? '',
    token: cfg.NEON_AI_GATEWAY_TOKEN ?? '',
    path: cfg.JEV_PATH ?? DEFAULT_JEV_PATH,
    model: cfg.JEV_MODEL ?? DEFAULT_JEV_MODEL,
    enabled: cfg.JEV_ENABLED ?? true,
    timeoutMs: cfg.JEV_TIMEOUT_MS ?? DEFAULT_JEV_TIMEOUT_MS,
    db: cfg.db,
    logger: cfg.logger,
  });
}

// ---------------------------------------------------------------------------
// MVP Call Site J1: Rerank Assets (Call 1)
// ---------------------------------------------------------------------------

export interface J1Candidate {
  id: string;
  sourceTable?: string;
  text: string;
  rrf?: number;
}

export interface J1TargetContext {
  bpm?: number | null;
  camelot?: string | null;
  lane?: string | null;
}

export interface J1RerankOptions {
  minRelevance?: number;
  keep?: number;
  db?: Queryable;
  planningSessionId?: string | null;
  jobId?: string | null;
  actorType?: ActorType;
  actorId?: string;
  signal?: AbortSignal;
}

export interface J1ScoredCandidate<T extends J1Candidate = J1Candidate> {
  candidate: T;
  score: number | null;
}

export interface J1RerankResult<T extends J1Candidate = J1Candidate> {
  kept: J1ScoredCandidate<T>[];
  allScored: J1ScoredCandidate<T>[];
  jevDegraded: boolean;
  error?: string;
}

/**
 * J1 Rerank (§7.3 Call 1):
 * Scores every retrieved candidate (400-char text cap per candidate), sorts by score,
 * and keeps the top `keep` (default 8) with `score >= JEV_MIN_RELEVANCE` (0.35).
 * Outage -> falls back to RRF top 8 with `jevDegraded: true`.
 */
export async function rerankAssetsJ1<T extends J1Candidate>(
  jev: JevClient,
  brief: string,
  target: J1TargetContext,
  candidates: readonly T[],
  opts: J1RerankOptions = {},
): Promise<J1RerankResult<T>> {
  const minRelevance = opts.minRelevance ?? DEFAULT_JEV_MIN_RELEVANCE;
  const keep = Math.max(1, Math.floor(opts.keep ?? DEFAULT_JEV_KEEP));

  if (candidates.length === 0) {
    return { kept: [], allScored: [], jevDegraded: false };
  }

  const stateParts = [
    `Brief: ${brief}`,
    target.bpm ? `Target BPM: ${target.bpm}` : '',
    target.camelot ? `Target Camelot key: ${target.camelot}` : '',
    target.lane ? `Target lane: ${target.lane}` : '',
  ].filter(Boolean);
  const state = stateParts.join('\n');

  const questions: JevScoreQuestion[] = candidates.map((c) => ({
    id: c.id,
    type: 'score',
    candidate_id: c.id,
    prompt: `How well does this asset serve the brief?\n${c.text.slice(0, 400)}`,
  }));

  const candidateIds = new Set(candidates.map((c) => c.id));

  try {
    const res = await jev.ask(state, questions, {
      knownIds: candidateIds,
      signal: opts.signal,
      skipClientDecisionLog: Boolean(opts.db),
    });

    const scoreById = new Map<string, number>();
    for (const ans of res.answers) {
      if (ans.type === 'score') {
        scoreById.set(ans.id, ans.score);
      }
    }

    const allScored: J1ScoredCandidate<T>[] = candidates
      .map((candidate) => ({
        candidate,
        score: scoreById.get(candidate.id) ?? 0,
      }))
      .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

    const kept = allScored
      .filter((item) => (item.score ?? 0) >= minRelevance)
      .slice(0, keep);

    if (opts.db) {
      await writeJevDecisionLog(opts.db, {
        decisionType: 'rag_rerank',
        summary: `J1 reranked ${candidates.length} candidates -> kept ${kept.length} (min=${minRelevance})`,
        model: res.model,
        questions,
        answers: res.answers,
        thresholds: { min_relevance: minRelevance, keep },
        candidates: candidates.map((c) => c.id),
        chosen: kept.map((k) => ({ id: k.candidate.id, score: k.score })),
        jevDegraded: false,
        planningSessionId: opts.planningSessionId ?? null,
        jobId: opts.jobId ?? null,
        actorType: opts.actorType ?? 'system',
        actorId: opts.actorId ?? 'jev',
      });
    }

    return { kept, allScored, jevDegraded: false };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    // Outage behavior (§7.3): preserve RRF order, top 8, jevDegraded=true.
    const fallbackAll: J1ScoredCandidate<T>[] = candidates.map((candidate) => ({
      candidate,
      score: null,
    }));
    const fallbackKept = fallbackAll.slice(0, keep);

    if (opts.db) {
      await writeJevDecisionLog(opts.db, {
        decisionType: 'rag_rerank',
        summary: `J1 rerank degraded (outage -> RRF top ${fallbackKept.length}): ${errMsg.slice(0, 160)}`,
        model: jev.model,
        questions,
        answers: null,
        thresholds: { min_relevance: minRelevance, keep },
        candidates: candidates.map((c) => c.id),
        chosen: fallbackKept.map((k) => ({ id: k.candidate.id, score: null })),
        jevDegraded: true,
        error: errMsg,
        planningSessionId: opts.planningSessionId ?? null,
        jobId: opts.jobId ?? null,
        actorType: opts.actorType ?? 'system',
        actorId: opts.actorId ?? 'jev',
      });
    }

    return {
      kept: fallbackKept,
      allScored: fallbackAll,
      jevDegraded: true,
      error: errMsg,
    };
  }
}

// ---------------------------------------------------------------------------
// MVP Call Site J2: Answerability Check (Call 2 — sequential AFTER J1)
// ---------------------------------------------------------------------------

export interface J2AnswerabilityOptions {
  answerableMin?: number;
  db?: Queryable;
  planningSessionId?: string | null;
  jobId?: string | null;
  actorType?: ActorType;
  actorId?: string;
  signal?: AbortSignal;
}

export interface J2AnswerabilityResult {
  answerable: boolean;
  answerableProb: number | null;
  probs: { yes: number; no: number; unclear: number } | null;
  jevDegraded: boolean;
  error?: string;
}

/**
 * J2 Answerability (§7.3 Call 2):
 * Runs sequentially AFTER J1 filters to `<= 8` kept assets because questions in one
 * Jev call cannot see each other's answers.
 * `p(yes) < 0.50` -> `answerable: false` (blocks with curator override).
 * Outage -> `answerable: false`, `jevDegraded: true` (curator confirm required).
 */
export async function checkAnswerabilityJ2(
  jev: JevClient,
  brief: string,
  keptAssets: readonly J1Candidate[],
  opts: J2AnswerabilityOptions = {},
): Promise<J2AnswerabilityResult> {
  const answerableMin = opts.answerableMin ?? DEFAULT_JEV_ANSWERABLE_MIN;
  const cappedAssets = keptAssets.slice(0, DEFAULT_JEV_KEEP);

  const assetLines = cappedAssets
    .map((a, idx) => `[${idx + 1}] (${a.id}) ${a.text.slice(0, 400)}`)
    .join('\n');
  const state = `Brief: ${brief}\n\nKept assets (${cappedAssets.length}):\n${assetLines}`;

  const questions: JevNoulQuestion[] = [
    {
      id: 'j2_answerable',
      type: 'noul',
      prompt: 'Can a clip that satisfies the brief be built from only these assets?',
    },
  ];

  try {
    const res = await jev.ask(state, questions, {
      signal: opts.signal,
      skipClientDecisionLog: Boolean(opts.db),
    });

    const noul = res.answers[0];
    if (!noul || noul.type !== 'noul') {
      throw new JevOutageError('invalid_schema', 'J2 expected a noul answer');
    }

    const answerableProb = noul.probs.yes;
    const answerable = answerableProb >= answerableMin;

    if (opts.db) {
      await writeJevDecisionLog(opts.db, {
        decisionType: 'answerability',
        summary: `J2 answerability p(yes)=${answerableProb.toFixed(3)} (min=${answerableMin}) -> ${answerable ? 'pass' : 'block'}`,
        model: res.model,
        questions,
        answers: res.answers,
        thresholds: { answerable_min: answerableMin },
        candidates: cappedAssets.map((a) => a.id),
        chosen: { answerable, p_yes: answerableProb },
        jevDegraded: false,
        planningSessionId: opts.planningSessionId ?? null,
        jobId: opts.jobId ?? null,
        actorType: opts.actorType ?? 'system',
        actorId: opts.actorId ?? 'jev',
      });
    }

    return {
      answerable,
      answerableProb,
      probs: noul.probs,
      jevDegraded: false,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    if (opts.db) {
      await writeJevDecisionLog(opts.db, {
        decisionType: 'answerability',
        summary: `J2 answerability degraded (outage -> unanswerable): ${errMsg.slice(0, 160)}`,
        model: jev.model,
        questions,
        answers: null,
        thresholds: { answerable_min: answerableMin },
        candidates: cappedAssets.map((a) => a.id),
        chosen: { answerable: false, p_yes: null },
        jevDegraded: true,
        error: errMsg,
        planningSessionId: opts.planningSessionId ?? null,
        jobId: opts.jobId ?? null,
        actorType: opts.actorType ?? 'system',
        actorId: opts.actorId ?? 'jev',
      });
    }

    return {
      answerable: false,
      answerableProb: null,
      probs: null,
      jevDegraded: true,
      error: errMsg,
    };
  }
}

// ---------------------------------------------------------------------------
// MVP Call Site J4: Experiment Fit
// ---------------------------------------------------------------------------

export interface ActiveExperimentCandidate {
  id: string;
  code: string;
  title: string;
  hypothesis: string | null;
}

export interface J4ExperimentFitOptions {
  db?: Queryable;
  planningSessionId?: string | null;
  jobId?: string | null;
  actorType?: ActorType;
  actorId?: string;
  signal?: AbortSignal;
}

export interface J4ExperimentFitResult<T extends ActiveExperimentCandidate = ActiveExperimentCandidate> {
  chosenCode: string;
  experiment: T | null;
  probs: Record<string, number> | null;
  jevDegraded: boolean;
  error?: string;
}

/**
 * J4 Experiment Fit (§7.3 & §11.3):
 * Single `choice` question over active experiment codes plus `'none'`.
 * Outage -> `'none'` (consistent with §7.3 & §11.3; avoids applying ill-fitting patches).
 */
export async function pickExperimentFitJ4<T extends ActiveExperimentCandidate>(
  jev: JevClient,
  brief: string,
  activeExperiments: readonly T[],
  opts: J4ExperimentFitOptions = {},
): Promise<J4ExperimentFitResult<T>> {
  if (activeExperiments.length === 0) {
    return {
      chosenCode: 'none',
      experiment: null,
      probs: { none: 1 },
      jevDegraded: false,
    };
  }

  const choices = [...activeExperiments.map((e) => e.code), 'none'];
  const expLines = activeExperiments
    .map((e) => `- ${e.code}: ${e.title}${e.hypothesis ? ` — ${e.hypothesis}` : ''}`)
    .join('\n');
  const state = `Brief: ${brief}\n\nActive experiments:\n${expLines}`;

  const questions: JevChoiceQuestion[] = [
    {
      id: 'j4_experiment_fit',
      type: 'choice',
      prompt: 'Which active experiment best fits this brief, or none?',
      choices,
    },
  ];

  const byCode = new Map<string, T>();
  for (const e of activeExperiments) {
    byCode.set(e.code, e);
  }

  try {
    const res = await jev.ask(state, questions, {
      knownIds: new Set(choices),
      signal: opts.signal,
      skipClientDecisionLog: Boolean(opts.db),
    });

    const ans = res.answers[0];
    if (!ans || ans.type !== 'choice') {
      throw new JevOutageError('invalid_schema', 'J4 expected a choice answer');
    }

    const chosenCode = ans.choice;
    const experiment = chosenCode === 'none' ? null : (byCode.get(chosenCode) ?? null);
    if (chosenCode !== 'none' && !experiment) {
      throw new JevOutageError('unknown_id', `J4 returned unknown experiment code '${chosenCode}'`);
    }

    if (opts.db) {
      await writeJevDecisionLog(opts.db, {
        decisionType: 'experiment_assign',
        summary: `J4 experiment fit -> '${chosenCode}'`,
        model: res.model,
        questions,
        answers: res.answers,
        thresholds: {},
        candidates: choices,
        chosen: { code: chosenCode, experiment_id: experiment?.id ?? null },
        jevDegraded: false,
        planningSessionId: opts.planningSessionId ?? null,
        jobId: opts.jobId ?? null,
        actorType: opts.actorType ?? 'system',
        actorId: opts.actorId ?? 'jev',
      });
    }

    return {
      chosenCode,
      experiment,
      probs: ans.probs,
      jevDegraded: false,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    if (opts.db) {
      await writeJevDecisionLog(opts.db, {
        decisionType: 'experiment_assign',
        summary: `J4 experiment fit outage -> 'none': ${errMsg.slice(0, 160)}`,
        model: jev.model,
        questions,
        answers: null,
        thresholds: {},
        candidates: choices,
        chosen: { code: 'none', experiment_id: null },
        jevDegraded: true,
        error: errMsg,
        planningSessionId: opts.planningSessionId ?? null,
        jobId: opts.jobId ?? null,
        actorType: opts.actorType ?? 'system',
        actorId: opts.actorId ?? 'jev',
      });
    }

    return {
      chosenCode: 'none',
      experiment: null,
      probs: null,
      jevDegraded: true,
      error: errMsg,
    };
  }
}

// ---------------------------------------------------------------------------
// MVP Call Site J8: Tool Gate Evaluator (fail-closed on ANY error/outage)
// ---------------------------------------------------------------------------

export interface J8ToolGateOptions {
  allowMin?: number;
  denyMin?: number;
  gearLookup?: (req: ToolGateRequestRow) => Promise<number | null>;
}

/**
 * J8 Tool Gate Evaluator (§7.3):
 * Implements `EvaluateToolGateFn` for `ToolGateLoop` (`src/worker/tool-gate-loop.ts`).
 * - `allow` if `p(allow) >= 0.80` (`JEV_GATE_ALLOW_MIN`)
 * - `deny` if `p(deny) >= 0.50`
 * - else `ask` (curator Slack approval buttons, 10-minute expiry -> `denied`)
 * - FAIL-CLOSED `{ decision: 'denied', decidedBy: 'outage', jevDegraded: true }`
 *   on ANY error, timeout, schema failure, or `JEV_ENABLED=false`.
 */
export function createJevToolGateEvaluator(
  jev: JevClient,
  client: Queryable,
  logger: Logger,
  opts: J8ToolGateOptions = {},
): EvaluateToolGateFn {
  const allowMin = opts.allowMin ?? DEFAULT_JEV_GATE_ALLOW_MIN;
  const denyMin = opts.denyMin ?? DEFAULT_JEV_GATE_DENY_MIN;
  const log = logger.child({ component: 'jev_tool_gate_j8' });

  return async (req: ToolGateRequestRow): Promise<ToolGateEvaluation> => {
    let jobGear: number | null = null;
    if (opts.gearLookup) {
      jobGear = await opts.gearLookup(req).catch(() => null);
    } else if (req.generation_id) {
      try {
        const gRes = await client.query<{ gear: number | null }>(
          `SELECT gear FROM generations WHERE id = $1 LIMIT 1`,
          [req.generation_id],
        );
        jobGear = gRes.rows[0]?.gear ?? null;
      } catch {
        jobGear = null;
      }
    }

    const state = JSON.stringify(
      {
        verb: req.verb,
        args_summary: req.args_summary ?? {},
        project_diff: req.project_diff ?? {},
        job_gear: jobGear,
      },
      null,
      2,
    );

    const choices = ['allow', 'deny', 'ask'] as const;
    const questions: JevChoiceQuestion[] = [
      {
        id: 'j8_tool_gate',
        type: 'choice',
        prompt: `Should DAW tool verb '${req.verb}' be allowed, denied, or asked of the curator?`,
        choices,
      },
    ];

    try {
      const res = await jev.ask(state, questions, {
        knownIds: new Set(choices),
        skipClientDecisionLog: true,
      });

      const ans = res.answers[0];
      if (!ans || ans.type !== 'choice') {
        throw new JevOutageError('invalid_schema', 'J8 expected a choice answer');
      }

      const pAllow = ans.probs.allow ?? (ans.choice === 'allow' ? 1 : 0);
      const pDeny = ans.probs.deny ?? (ans.choice === 'deny' ? 1 : 0);
      const pAsk = ans.probs.ask ?? (ans.choice === 'ask' ? 1 : 0);

      let decision: 'allowed' | 'denied' | 'asked';
      let reason: string;

      if (pAllow >= allowMin) {
        decision = 'allowed';
        reason = `Jev J8 allowed '${req.verb}' (p(allow)=${pAllow.toFixed(3)} >= ${allowMin})`;
      } else if (pDeny >= denyMin) {
        decision = 'denied';
        reason = `Jev J8 denied '${req.verb}' (p(deny)=${pDeny.toFixed(3)} >= ${denyMin})`;
      } else {
        decision = 'asked';
        reason = `Jev J8 requested curator approval for '${req.verb}' (p(allow)=${pAllow.toFixed(3)}, p(deny)=${pDeny.toFixed(3)}, p(ask)=${pAsk.toFixed(3)})`;
      }

      const jevAnswers = {
        model: res.model,
        choice: ans.choice,
        probs: { allow: pAllow, deny: pDeny, ask: pAsk },
      };

      await writeJevDecisionLog(client, {
        decisionType: 'tool_gate',
        summary: reason,
        model: res.model,
        questions,
        answers: res.answers,
        thresholds: { allow_min: allowMin, deny_min: denyMin },
        candidates: choices,
        chosen: { decision, verb: req.verb, probs: jevAnswers.probs },
        jevDegraded: false,
        generationId: req.generation_id,
        jobId: req.job_id,
        actorType: 'system',
        actorId: 'jev',
      }).catch((logErr) => {
        log.warn('tool_gate_decision_log_failed', { requestId: req.id, err: logErr });
      });

      return {
        decision,
        decidedBy: 'jev',
        reason,
        jevAnswers,
        jevDegraded: false,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const reason = `Tool gate fail-closed for '${req.verb}' (Jev outage): ${errMsg.slice(0, 240)}`;
      log.warn('jev_tool_gate_fail_closed', {
        requestId: req.id,
        verb: req.verb,
        err: errMsg,
      });

      await writeJevDecisionLog(client, {
        decisionType: 'tool_gate',
        summary: reason,
        model: jev.model,
        questions,
        answers: null,
        thresholds: { allow_min: allowMin, deny_min: denyMin },
        candidates: choices,
        chosen: { decision: 'denied', decided_by: 'outage', verb: req.verb },
        jevDegraded: true,
        error: errMsg,
        generationId: req.generation_id,
        jobId: req.job_id,
        actorType: 'system',
        actorId: 'outage',
      }).catch((logErr) => {
        log.warn('tool_gate_outage_decision_log_failed', { requestId: req.id, err: logErr });
      });

      return {
        decision: 'denied',
        decidedBy: 'outage',
        reason,
        jevAnswers: null,
        jevDegraded: true,
      };
    }
  };
}
