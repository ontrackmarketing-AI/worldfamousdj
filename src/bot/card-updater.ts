/**
 * Coalesced Slack `chat.update` rate-limiter (≥ 3 s per card) and in-memory
 * 1-hour ack-latency ring buffer (WFDJ-PRD.md §10.7, §12.1).
 */

import type { Logger } from '../shared/index.js';

export interface SlackChatUpdateClient {
  chat: {
    update(args: {
      channel: string;
      ts: string;
      text: string;
      blocks?: Record<string, unknown>[];
    }): Promise<unknown>;
  };
}

export interface CardUpdatePayload {
  channel: string;
  ts: string;
  text: string;
  blocks?: Record<string, unknown>[];
}

interface CardSlot {
  lastSentAtMs: number;
  pending: CardUpdatePayload | null;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface CardUpdaterOptions {
  /** Minimum interval between `chat.update` calls for the same card (default 3000 ms). */
  minIntervalMs?: number;
  now?: () => number;
  logger?: Logger;
}

/**
 * Coalesces rapid `chat.update` calls per `(channel, ts)` card to at most one
 * update every `minIntervalMs` (default 3,000 ms per §10.7). Fails soft if Slack
 * is unreachable so queue processing is never blocked.
 */
export class CardUpdater {
  private readonly client: SlackChatUpdateClient;
  private readonly minIntervalMs: number;
  private readonly now: () => number;
  private readonly logger?: Logger;
  private readonly slots = new Map<string, CardSlot>();
  private closed = false;

  constructor(client: SlackChatUpdateClient, options: CardUpdaterOptions = {}) {
    this.client = client;
    this.minIntervalMs = options.minIntervalMs ?? 3_000;
    this.now = options.now ?? (() => Date.now());
    this.logger = options.logger;
  }

  private key(channel: string, ts: string): string {
    return `${channel}:${ts}`;
  }

  /**
   * Schedules or executes a coalesced `chat.update` for the target card.
   * Returns `true` if dispatched immediately, `false` if coalesced/deferred.
   */
  async scheduleUpdate(payload: CardUpdatePayload): Promise<boolean> {
    if (this.closed) return false;
    const k = this.key(payload.channel, payload.ts);
    const nowMs = this.now();
    let slot = this.slots.get(k);
    if (!slot) {
      slot = { lastSentAtMs: 0, pending: null, timer: null };
      this.slots.set(k, slot);
    }

    const elapsed = nowMs - slot.lastSentAtMs;
    if (slot.timer === null && (slot.lastSentAtMs === 0 || elapsed >= this.minIntervalMs)) {
      slot.lastSentAtMs = nowMs;
      slot.pending = null;
      await this.dispatch(payload);
      return true;
    }

    // Coalesce: keep only the latest payload and flush once the interval expires.
    slot.pending = payload;
    if (slot.timer === null) {
      const waitMs = Math.max(1, this.minIntervalMs - Math.max(0, elapsed));
      slot.timer = setTimeout(() => {
        void this.flushSlot(k);
      }, waitMs);
      if (typeof slot.timer.unref === 'function') {
        slot.timer.unref();
      }
    }
    return false;
  }

  private async flushSlot(k: string): Promise<void> {
    const slot = this.slots.get(k);
    if (!slot) return;
    slot.timer = null;
    if (this.closed || !slot.pending) return;

    const next = slot.pending;
    slot.pending = null;
    slot.lastSentAtMs = this.now();
    await this.dispatch(next);
  }

  private async dispatch(payload: CardUpdatePayload): Promise<void> {
    try {
      await this.client.chat.update({
        channel: payload.channel,
        ts: payload.ts,
        text: payload.text,
        ...(payload.blocks ? { blocks: payload.blocks } : {}),
      });
    } catch (err) {
      this.logger?.warn('slack_card_update_failed', {
        channel: payload.channel,
        ts: payload.ts,
        err,
      });
    }
  }

  /**
   * Immediately flushes any queued card updates (useful before shutdown or in tests).
   */
  async flushAll(): Promise<void> {
    const keys = [...this.slots.keys()];
    for (const k of keys) {
      const slot = this.slots.get(k);
      if (!slot) continue;
      if (slot.timer !== null) {
        clearTimeout(slot.timer);
        slot.timer = null;
      }
      if (slot.pending) {
        const next = slot.pending;
        slot.pending = null;
        slot.lastSentAtMs = this.now();
        await this.dispatch(next);
      }
    }
  }

  /** Cancels all pending timers and prevents new scheduled updates. */
  close(): void {
    this.closed = true;
    for (const slot of this.slots.values()) {
      if (slot.timer !== null) {
        clearTimeout(slot.timer);
        slot.timer = null;
      }
      slot.pending = null;
    }
    this.slots.clear();
  }
}

// --- 1-hour Ack-Latency Ring Buffer (§10.7, §12.1) ---

interface AckSample {
  tsMs: number;
  durationMs: number;
}

const ONE_HOUR_MS = 3_600_000;
const DEFAULT_MAX_SAMPLES = 10_000;

export class AckLatencyRingBuffer {
  private readonly windowMs: number;
  private readonly maxSamples: number;
  private readonly samples: AckSample[] = [];
  private head = 0;

  constructor(windowMs = ONE_HOUR_MS, maxSamples = DEFAULT_MAX_SAMPLES) {
    this.windowMs = windowMs;
    this.maxSamples = maxSamples;
  }

  record(durationMs: number, nowMs = Date.now()): void {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    this.samples.push({ tsMs: nowMs, durationMs });
    this.prune(nowMs);
  }

  private prune(nowMs: number): void {
    const cutoff = nowMs - this.windowMs;
    while (this.head < this.samples.length && this.samples[this.head]!.tsMs < cutoff) {
      this.head++;
    }
    const activeCount = this.samples.length - this.head;
    if (activeCount > this.maxSamples) {
      this.head = this.samples.length - this.maxSamples;
    }
    if (this.head > 1024 && this.head * 2 >= this.samples.length) {
      this.samples.splice(0, this.head);
      this.head = 0;
    }
  }

  getP99Ms(nowMs = Date.now()): number | null {
    this.prune(nowMs);
    const active = this.samples.slice(this.head);
    if (active.length === 0) return null;
    const sorted = active.map((s) => s.durationMs).sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.99) - 1);
    return Math.round(sorted[idx]! * 10) / 10;
  }

  size(nowMs = Date.now()): number {
    this.prune(nowMs);
    return this.samples.length - this.head;
  }

  clear(): void {
    this.samples.length = 0;
    this.head = 0;
  }
}

const defaultAckBuffer = new AckLatencyRingBuffer();

export function recordAckMs(durationMs: number, nowMs = Date.now()): void {
  defaultAckBuffer.record(durationMs, nowMs);
}

export function getAckP99Ms(nowMs = Date.now()): number | null {
  return defaultAckBuffer.getP99Ms(nowMs);
}

export function resetAckMetrics(): void {
  defaultAckBuffer.clear();
}

/**
 * Wraps a Slack Bolt `ack` callback to measure & record ack latency.
 */
export async function timedAck<T>(
  ackFn: () => Promise<T>,
  buffer: AckLatencyRingBuffer = defaultAckBuffer,
): Promise<T> {
  const start = performance.now();
  try {
    return await ackFn();
  } finally {
    const elapsed = performance.now() - start;
    buffer.record(elapsed);
  }
}
