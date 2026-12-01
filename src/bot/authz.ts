/**
 * Slack authorization matrix enforcement & audit logging (WFDJ-PRD.md §3.2, §3.3).
 *
 * Rules:
 * - Commands and interactive actions are accepted ONLY from `SLACK_TEAM_ID`.
 * - Actor must resolve via `resolveSlackActor` (Bryson = curator, Grayson = collaborator).
 *   Unknown users are ALWAYS rejected (never mapped to 'system').
 * - Channel must match the action's allowed `#wfdj-*` channels.
 * - Curator-only commands & spend/publish/lesson/tool-gate overrides reject collaborators.
 * - Every denied attempt logs an append-only `collab_events` row (`event_type = 'authz_denied'`).
 */

import {
  resolveSlackActor,
  type ActorType,
  type BotConfig,
  type Queryable,
  type SlackHumanActor,
} from '../shared/index.js';

export const AUTHZ_DENIED_MESSAGE = 'Not authorized for this command';

export type BotChannelKey = 'ingest' | 'grades' | 'gen' | 'stats' | 'ops' | 'brain';

export type AuthzAction =
  // Slash commands (§3.3)
  | 'music:start'
  | 'music:stop'
  | 'music:status'
  | 'music:make'
  | 'music:extend'
  | 'review:add'
  | 'review:next'
  | 'review:status'
  | 'review:archive'
  | 'work:ledger'
  | 'sound:list'
  | 'sound:mutate'
  | 'pop:flag'
  | 'budget:show'
  | 'budget:override'
  | 'ops:read'
  | 'ops:mutate'
  // Interactive modals, buttons & file uploads (§3.3)
  | 'rubric:submit'
  | 'hydration:upload'
  | 'card:helper'
  | 'spend:override'
  | 'post:mark_posted'
  | 'post:status'
  | 'publish:override'
  | 'lesson:decide'
  | 'tool_gate:decide'
  | 'asset:commercial_clear'
  | 'gpu:extend'
  | 'gpu:stop_confirm';

export interface AuthzRule {
  readonly curatorAllowed: boolean;
  readonly collaboratorAllowed: boolean;
  readonly channels: readonly BotChannelKey[] | 'any_allowed' | 'modal_or_any_allowed';
}

const ALL_CHANNEL_KEYS: readonly BotChannelKey[] = [
  'ingest',
  'grades',
  'gen',
  'stats',
  'ops',
  'brain',
];

/**
 * Exhaustive §3.3 command & interactive button authorization matrix.
 */
export const AUTHZ_MATRIX: Readonly<Record<AuthzAction, AuthzRule>> = {
  'music:start': { curatorAllowed: true, collaboratorAllowed: true, channels: ['gen'] },
  'music:stop': { curatorAllowed: true, collaboratorAllowed: true, channels: ['gen', 'ops'] },
  'music:status': { curatorAllowed: true, collaboratorAllowed: true, channels: 'any_allowed' },
  'music:make': { curatorAllowed: true, collaboratorAllowed: true, channels: ['gen'] },
  'music:extend': { curatorAllowed: true, collaboratorAllowed: true, channels: ['gen'] },

  'review:add': { curatorAllowed: true, collaboratorAllowed: true, channels: ['ingest', 'grades'] },
  'review:next': { curatorAllowed: true, collaboratorAllowed: true, channels: ['grades'] },
  'review:status': { curatorAllowed: true, collaboratorAllowed: true, channels: ['grades'] },
  'review:archive': { curatorAllowed: true, collaboratorAllowed: false, channels: ['grades'] },

  'work:ledger': { curatorAllowed: true, collaboratorAllowed: true, channels: 'any_allowed' },

  'sound:list': { curatorAllowed: true, collaboratorAllowed: true, channels: ['brain'] },
  'sound:mutate': { curatorAllowed: true, collaboratorAllowed: false, channels: ['brain'] },

  'pop:flag': { curatorAllowed: true, collaboratorAllowed: true, channels: ['stats'] },

  'budget:show': { curatorAllowed: true, collaboratorAllowed: true, channels: ['ops'] },
  'budget:override': { curatorAllowed: true, collaboratorAllowed: false, channels: ['ops'] },

  'ops:read': { curatorAllowed: true, collaboratorAllowed: true, channels: ['ops'] },
  'ops:mutate': { curatorAllowed: true, collaboratorAllowed: false, channels: ['ops'] },

  'rubric:submit': { curatorAllowed: true, collaboratorAllowed: true, channels: ['grades', 'gen'] },
  'hydration:upload': {
    curatorAllowed: true,
    collaboratorAllowed: true,
    channels: ['grades', 'ingest'],
  },
  'card:helper': {
    curatorAllowed: true,
    collaboratorAllowed: true,
    channels: ['grades', 'gen', 'stats'],
  },
  'spend:override': { curatorAllowed: true, collaboratorAllowed: false, channels: ['gen'] },
  'post:mark_posted': { curatorAllowed: true, collaboratorAllowed: true, channels: ['gen'] },
  'post:status': { curatorAllowed: true, collaboratorAllowed: true, channels: ['gen', 'stats', 'ops'] },
  'publish:override': { curatorAllowed: true, collaboratorAllowed: false, channels: ['gen'] },
  'lesson:decide': { curatorAllowed: true, collaboratorAllowed: false, channels: ['brain'] },
  'tool_gate:decide': { curatorAllowed: true, collaboratorAllowed: false, channels: ['ops'] },
  'asset:commercial_clear': {
    curatorAllowed: true,
    collaboratorAllowed: false,
    channels: 'modal_or_any_allowed',
  },
  'gpu:extend': { curatorAllowed: true, collaboratorAllowed: true, channels: ['gen', 'ops'] },
  'gpu:stop_confirm': { curatorAllowed: true, collaboratorAllowed: true, channels: ['gen', 'ops'] },
};

export type BotAuthzConfig = Pick<
  BotConfig,
  | 'SLACK_TEAM_ID'
  | 'SLACK_USER_BRYSON'
  | 'SLACK_USER_GRAYSON'
  | 'SLACK_CHANNEL_INGEST'
  | 'SLACK_CHANNEL_GRADES'
  | 'SLACK_CHANNEL_GEN'
  | 'SLACK_CHANNEL_STATS'
  | 'SLACK_CHANNEL_OPS'
  | 'SLACK_CHANNEL_BRAIN'
>;

export function getChannelId(cfg: BotAuthzConfig, key: BotChannelKey): string {
  switch (key) {
    case 'ingest':
      return cfg.SLACK_CHANNEL_INGEST;
    case 'grades':
      return cfg.SLACK_CHANNEL_GRADES;
    case 'gen':
      return cfg.SLACK_CHANNEL_GEN;
    case 'stats':
      return cfg.SLACK_CHANNEL_STATS;
    case 'ops':
      return cfg.SLACK_CHANNEL_OPS;
    case 'brain':
      return cfg.SLACK_CHANNEL_BRAIN;
  }
}

export function getAllAllowedChannelIds(cfg: BotAuthzConfig): string[] {
  return ALL_CHANNEL_KEYS.map((key) => getChannelId(cfg, key));
}

export function isAllowedChannel(channelId: string | undefined | null, cfg: BotAuthzConfig): boolean {
  if (!channelId) return false;
  return getAllAllowedChannelIds(cfg).includes(channelId);
}

export interface AuthzCheckInput {
  teamId: string | undefined | null;
  userId: string | undefined | null;
  channelId: string | undefined | null;
  action: AuthzAction;
  detail?: Record<string, unknown>;
}

export type AuthzDenyReason =
  | 'wrong_team'
  | 'unknown_user'
  | 'wrong_channel'
  | 'curator_only';

export type AuthzDecision =
  | {
      allowed: true;
      actor: SlackHumanActor;
    }
  | {
      allowed: false;
      reason: AuthzDenyReason;
      message: string;
      actor: SlackHumanActor | null;
    };

/**
 * Pure synchronous §3.3 authorization check.
 */
export function evaluateAuthz(input: AuthzCheckInput, cfg: BotAuthzConfig): AuthzDecision {
  if (!input.teamId || input.teamId.trim() !== cfg.SLACK_TEAM_ID) {
    return {
      allowed: false,
      reason: 'wrong_team',
      message: AUTHZ_DENIED_MESSAGE,
      actor: null,
    };
  }

  const actor = resolveSlackActor(input.userId, cfg);
  if (!actor) {
    return {
      allowed: false,
      reason: 'unknown_user',
      message: AUTHZ_DENIED_MESSAGE,
      actor: null,
    };
  }

  const rule = AUTHZ_MATRIX[input.action];

  if (actor.actorType === 'curator' && !rule.curatorAllowed) {
    return {
      allowed: false,
      reason: 'curator_only',
      message: AUTHZ_DENIED_MESSAGE,
      actor,
    };
  }
  if (actor.actorType === 'collaborator' && !rule.collaboratorAllowed) {
    return {
      allowed: false,
      reason: 'curator_only',
      message: AUTHZ_DENIED_MESSAGE,
      actor,
    };
  }

  const channelId = input.channelId?.trim() || null;
  if (rule.channels === 'modal_or_any_allowed') {
    if (channelId !== null && !isAllowedChannel(channelId, cfg)) {
      return {
        allowed: false,
        reason: 'wrong_channel',
        message: AUTHZ_DENIED_MESSAGE,
        actor,
      };
    }
  } else if (rule.channels === 'any_allowed') {
    if (!isAllowedChannel(channelId, cfg)) {
      return {
        allowed: false,
        reason: 'wrong_channel',
        message: AUTHZ_DENIED_MESSAGE,
        actor,
      };
    }
  } else {
    const allowedIds = rule.channels.map((k) => getChannelId(cfg, k));
    if (!channelId || !allowedIds.includes(channelId)) {
      return {
        allowed: false,
        reason: 'wrong_channel',
        message: AUTHZ_DENIED_MESSAGE,
        actor,
      };
    }
  }

  return { allowed: true, actor };
}

/**
 * Records a denied authorization attempt to the append-only `collab_events` table.
 * Unknown Slack users are logged with `actor_type = 'crowd'` (never `'system'`, F-071)
 * and `actor_id = 'unauthorized:<userId>'`.
 */
export async function logAuthzDenied(
  client: Queryable,
  input: AuthzCheckInput,
  decision: Extract<AuthzDecision, { allowed: false }>,
): Promise<void> {
  const actorType: ActorType = decision.actor?.actorType ?? 'crowd';
  const actorId =
    decision.actor?.actorId ?? `unauthorized:${input.userId?.trim() || 'unknown'}`;

  await client.query(
    `INSERT INTO collab_events (actor_type, actor_id, event_type, channel, payload)
     VALUES ($1, $2, 'authz_denied', $3, $4::jsonb)`,
    [
      actorType,
      actorId,
      input.channelId ?? null,
      JSON.stringify({
        action: input.action,
        reason: decision.reason,
        team_id: input.teamId ?? null,
        raw_user_id: input.userId ?? null,
        channel_id: input.channelId ?? null,
        ...(input.detail ?? {}),
      }),
    ],
  );
}

/**
 * Evaluates authorization and persists `collab_events` (`event_type = 'authz_denied'`)
 * before returning when denied.
 */
export async function authorizeAndAudit(
  client: Queryable,
  input: AuthzCheckInput,
  cfg: BotAuthzConfig,
): Promise<AuthzDecision> {
  const decision = evaluateAuthz(input, cfg);
  if (!decision.allowed) {
    await logAuthzDenied(client, input, decision);
  }
  return decision;
}
