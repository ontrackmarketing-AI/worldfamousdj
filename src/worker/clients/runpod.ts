/**
 * RunPod REST v2 client (`https://api.runpod.io/v2`) + Tailscale OAuth ephemeral
 * studio key minter + deterministic offline stubs (WFDJ-PRD.md §10.4, §10.5).
 *
 * Rules:
 * - Secure Cloud only (`cloud: 'SECURE'`).
 * - Empty `ports: []` (zero exposed public ports; Tailscale only).
 * - Every stop is a terminate (`DELETE /pods/{id}`).
 * - List filters are NOT trusted: `listPods()` returns all pods for client-side filtering.
 * - `env` payloads are NEVER returned or logged.
 */

import { randomBytes } from 'node:crypto';
import type { Logger } from '../../shared/index.js';

export const DEFAULT_RUNPOD_API_BASE = 'https://api.runpod.io/v2';
export const DEFAULT_RUNPOD_HTTP_TIMEOUT_MS = 30_000;

export interface RunPodPod {
  id: string;
  name: string;
  status: string;
  gpuType?: string;
  cloudType?: string;
  createdAt?: string;
  tags: Record<string, string>;
  costPerHr?: number;
  image?: string;
  disk?: number;
  gpuCount?: number;
  datacenterId?: string;
  ports?: string[];
  networkMounts?: Array<{volumeId:string; path:string}>;
  safeCommandAndNetwork?: boolean;
}

export interface CreatePodRequest {
  name: string;
  templateId: string;
  gpuTypeId: string;
  gpuCount?: number;
  cloud: 'SECURE';
  datacenterId: string;
  networkVolumeId: string;
  volumeMountPath?: string;
  registryAuthId?: string;
  image?: string;
  disk?: number;
  ports?: readonly string[];
  env: Record<string, string>;
  tags?: Record<string, string>;
}

export interface TerminatePodResult {
  terminated: boolean;
  alreadyGone: boolean;
}

export interface RunPodClient {
  createPod(req: CreatePodRequest): Promise<RunPodPod>;
  getPod(podId: string): Promise<RunPodPod | null>;
  listPods(): Promise<RunPodPod[]>;
  tagPod(podId: string, tags: Record<string, string>): Promise<void>;
  terminatePod(podId: string): Promise<TerminatePodResult>;
}

export class RunPodApiError extends Error {
  readonly status: number;
  readonly body: string;
  readonly isStockout: boolean;
  readonly isNotFound: boolean;
  readonly isRetryable: boolean;

  constructor(
    message: string,
    opts: {
      status: number;
      body?: string;
      isStockout?: boolean;
      isNotFound?: boolean;
      isRetryable?: boolean;
    },
  ) {
    super(message);
    this.name = 'RunPodApiError';
    this.status = opts.status;
    this.body = opts.body ?? '';
    this.isNotFound = opts.isNotFound ?? opts.status === 404;
    this.isStockout =
      opts.isStockout ?? (opts.status === 400 || opts.status === 409);
    this.isRetryable =
      opts.isRetryable ?? (opts.status === 429 || opts.status >= 500);
  }
}

function normalizeTags(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {};
  if (Array.isArray(raw)) {
    const out: Record<string, string> = {};
    for (const item of raw) {
      if (typeof item === 'string') {
        const idx = item.indexOf('=');
        if (idx > 0) {
          out[item.slice(0, idx)] = item.slice(idx + 1);
        }
      } else if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        if (typeof rec.key === 'string' && typeof rec.value === 'string') {
          out[rec.key] = rec.value;
        }
      }
    }
    return out;
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string') {
      out[k] = v;
    } else if (v !== undefined && v !== null) {
      out[k] = String(v);
    }
  }
  return out;
}

/**
 * Normalizes a RunPod REST v2 pod payload while stripping `env` so secrets
 * can never leak into callers or logs (§12.1).
 */
export function normalizeRunPodPod(raw: Record<string, unknown>): RunPodPod {
  const id = typeof raw.id === 'string' ? raw.id : '';
  const name = typeof raw.name === 'string' ? raw.name : '';
  const statusRaw =
    (typeof raw.status === 'string' && raw.status) ||
    (typeof raw.desiredStatus === 'string' && raw.desiredStatus) ||
    'UNKNOWN';

  let gpuType: string | undefined;
  if (typeof raw.gpuType === 'string') {
    gpuType = raw.gpuType;
  } else if (raw.gpu && typeof raw.gpu === 'object') {
    const g = raw.gpu as Record<string, unknown>;
    if (typeof g.id === 'string') gpuType = g.id;
    else if (typeof g.displayName === 'string') gpuType = g.displayName;
  } else if (raw.machine && typeof raw.machine === 'object') {
    const m = raw.machine as Record<string, unknown>;
    if (typeof m.gpuTypeId === 'string') gpuType = m.gpuTypeId;
  }

  const createdAt =
    (typeof raw.createdAt === 'string' && raw.createdAt) ||
    (typeof raw.created_at === 'string' && raw.created_at) ||
    undefined;

  const cloudType =
    (typeof raw.cloud === 'string' && raw.cloud) ||
    (typeof raw.cloudType === 'string' && raw.cloudType) ||
    undefined;

  const costPerHr =
    typeof raw.costPerHr === 'number'
      ? raw.costPerHr
      : typeof raw.cost_per_hr === 'number'
        ? raw.cost_per_hr
        : typeof raw.cost === 'number' ? raw.cost : undefined;
  const gpuCount = raw.gpu && typeof raw.gpu === 'object' && typeof (raw.gpu as Record<string, unknown>).count === 'number'
    ? (raw.gpu as Record<string, number>).count : undefined;

  const mounts = raw.mounts && typeof raw.mounts === 'object' ? raw.mounts as Record<string, unknown> : undefined;
  const network = mounts?.network;
  const networkMounts = Array.isArray(network) && network.every(item => item && typeof item === 'object'
    && typeof item.volumeId === 'string' && typeof item.path === 'string'
    && Object.keys(item).every(key => key === 'volumeId' || key === 'path'))
    ? network.map(item => ({volumeId:item.volumeId as string, path:item.path as string})) : undefined;

  return {
    id,
    name,
    status: statusRaw.toUpperCase(),
    gpuType,
    cloudType,
    createdAt,
    tags: normalizeTags(raw.tags),
    costPerHr,
    image: typeof raw.image === 'string' ? raw.image : undefined,
    disk: typeof raw.disk === 'number' ? raw.disk : undefined,
    gpuCount,
    datacenterId: typeof raw.dataCenterId === 'string' ? raw.dataCenterId : undefined,
    networkMounts,
    safeCommandAndNetwork: raw.args === '' && Array.isArray(raw.entrypoint) && raw.entrypoint.length === 0
      && Array.isArray(raw.cmd) && raw.cmd.length === 0
      && !!raw.globalNetworking && typeof raw.globalNetworking === 'object'
      && (raw.globalNetworking as Record<string, unknown>).enabled === false
      && !!mounts && Object.keys(mounts).every(key => ['network','persistent','global','external'].includes(key)) && !mounts.persistent
      && (mounts.global === undefined || (Array.isArray(mounts.global) && mounts.global.length === 0))
      && (mounts.external === undefined || (Array.isArray(mounts.external) && mounts.external.length === 0)),
    ports: Array.isArray(raw.ports) && raw.ports.every(port => typeof port === 'string') ? raw.ports : undefined,
  };
}

export interface HttpRunPodClientConfig {
  apiKey: string;
  apiBase?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  logger?: Logger;
}

/**
 * Production RunPod REST v2 client (`https://api.runpod.io/v2`).
 */
export class HttpRunPodClient implements RunPodClient {
  private readonly apiKey: string;
  private readonly apiBase: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly logger?: Logger;

  constructor(cfg: HttpRunPodClientConfig) {
    if (!cfg.apiKey.trim()) {
      throw new Error('HttpRunPodClient requires a non-empty apiKey');
    }
    this.apiKey = cfg.apiKey.trim();
    this.apiBase = (cfg.apiBase ?? DEFAULT_RUNPOD_API_BASE).replace(/\/+$/, '');
    this.timeoutMs = cfg.timeoutMs ?? DEFAULT_RUNPOD_HTTP_TIMEOUT_MS;
    this.fetchImpl = cfg.fetchImpl ?? globalThis.fetch;
    this.logger = cfg.logger;
  }

  private async requestJson<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<{ status: number; data: T | null }> {
    const url = `${this.apiBase}${path.startsWith('/') ? path : `/${path}`}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: 'application/json',
    };
    let serializedBody: string | undefined;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      serializedBody = JSON.stringify(body);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const resp = await this.fetchImpl(url, {
        method,
        headers,
        body: serializedBody,
        signal: controller.signal,
      });

      if (resp.status === 404) {
        return { status: 404, data: null };
      }

      const text = await resp.text().catch(() => '');
      if (!resp.ok) {
        const lower = text.toLowerCase();
        const isStockout =
          resp.status === 409 ||
          (resp.status === 400 &&
            (lower.includes('stock') ||
              lower.includes('capacity') ||
              lower.includes('available') ||
              lower.includes('supply') ||
              lower.includes('placement') ||
              lower.includes('no gpu') ||
              lower.length > 0));
        throw new RunPodApiError(
          `RunPod ${method} ${path} failed with HTTP ${resp.status}: ${text.slice(0, 300)}`,
          {
            status: resp.status,
            body: text.slice(0, 1000),
            isStockout,
          },
        );
      }

      if (!text.trim()) {
        return { status: resp.status, data: null };
      }
      return { status: resp.status, data: JSON.parse(text) as T };
    } catch (err) {
      if (err instanceof RunPodApiError) {
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      throw new RunPodApiError(`RunPod ${method} ${path} network/timeout error: ${message}`, {
        status: 0,
        body: message,
        isStockout: false,
        isRetryable: true,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async getPrepaidBalance(): Promise<number> {
    const res = await this.requestJson<Record<string, unknown>>('GET', '/billing/balance');
    if (!res.data || res.data.billingMode !== 'PREPAID' || typeof res.data.balanceAmount !== 'number'
        || !Number.isFinite(res.data.balanceAmount) || res.data.balanceAmount < 0) throw new Error('Unable to verify prepaid balance');
    return res.data.balanceAmount;
  }

  async createPod(req: CreatePodRequest): Promise<RunPodPod> {
    if (req.cloud !== 'SECURE') {
      throw new Error(`RunPod createPod requires Secure Cloud ('SECURE'), got '${req.cloud}'`);
    }
    if (req.ports && req.ports.length > 0) {
      throw new Error('RunPod createPod forbids open public ports (must be empty [])');
    }

    const payload: Record<string, unknown> = {
      name: req.name,
      ...(req.image !== undefined ? {args:'', globalNetworking:false} : {}),
      ...(req.image === undefined ? {templateId:req.templateId} : {}),
      gpu: {
        id: req.gpuTypeId,
        count: req.gpuCount ?? 1,
      },
      cloud: 'SECURE',
      dataCenterIds: [req.datacenterId],
      mounts: {
        network: [
          {
            volumeId: req.networkVolumeId,
            path: req.volumeMountPath ?? '/workspace',
          },
        ],
      },
      ports: [],
      env: req.env,
    };
    if (req.registryAuthId) {
      payload.registry = req.registryAuthId;
    }
    if (req.image !== undefined) payload.image = req.image;
    if (req.disk !== undefined) payload.disk = req.disk;

    this.logger?.info('runpod_create_pod_request', {
      name: req.name,
      templateId: req.templateId,
      gpuTypeId: req.gpuTypeId,
      datacenterId: req.datacenterId,
      cloud: 'SECURE',
    });

    const res = await this.requestJson<Record<string, unknown>>('POST', '/pods', payload);
    if (!res.data || typeof res.data.id !== 'string') {
      throw new RunPodApiError('RunPod POST /pods returned empty or malformed response', {
        status: res.status,
        isStockout: false,
        isRetryable: true, // A successful but malformed response can conceal an allocated pod.
      });
    }
    const pod = normalizeRunPodPod(res.data);
    this.logger?.info('runpod_create_pod_success', {
      podId: pod.id,
      name: pod.name,
      status: pod.status,
      gpuType: pod.gpuType,
    });
    return pod;
  }

  async getPod(podId: string): Promise<RunPodPod | null> {
    const res = await this.requestJson<Record<string, unknown>>(
      'GET',
      `/pods/${encodeURIComponent(podId)}`,
    );
    if (res.status === 404) return null;
    if (!res.data || typeof res.data.id !== 'string') {
      throw new RunPodApiError('Runpod pod response is malformed', { status: res.status });
    }
    return normalizeRunPodPod(res.data);
  }

  async listPods(): Promise<RunPodPod[]> {
    const pods: RunPodPod[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const res = await this.requestJson<unknown>('GET', `/pods${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
      const data = res.data as Record<string, unknown> | null;
      if (!data || !Array.isArray(data.pods) || !data.pagination || typeof data.pagination !== 'object') {
        throw new RunPodApiError('Runpod inventory response is malformed', { status: res.status });
      }
      for (const item of data.pods) {
        if (!item || typeof item !== 'object' || typeof item.id !== 'string' || typeof item.name !== 'string') {
          throw new RunPodApiError('Runpod inventory contains a malformed pod', { status: res.status });
        }
        pods.push(normalizeRunPodPod(item));
      }
      const page = data.pagination as Record<string, unknown>;
      if (typeof page.hasNextPage !== 'boolean') throw new RunPodApiError('Runpod inventory pagination is malformed', { status: res.status });
      if (!page.hasNextPage) break;
      if (typeof page.nextCursor !== 'string' || !page.nextCursor || seen.has(page.nextCursor)) {
        throw new RunPodApiError('Runpod inventory cursor is invalid', { status: res.status });
      }
      cursor = page.nextCursor;
      seen.add(cursor);
    } while (true);
    return pods;
  }

  async tagPod(podId: string, tags: Record<string, string>): Promise<void> {
    // v2 tags are managed by separate tag resources, not PATCH /pods/{id}.
    // Deterministic session names provide reconciliation until tag IDs are configured.
    void podId;
    void tags;
  }

  async terminatePod(podId: string): Promise<TerminatePodResult> {
    const res = await this.requestJson(
      'DELETE',
      `/pods/${encodeURIComponent(podId)}`,
    );
    if (res.status === 404) {
      return { terminated: true, alreadyGone: true };
    }
    this.logger?.info('runpod_terminate_pod_sent', { podId });
    return { terminated: true, alreadyGone: false };
  }
}

// ---------------------------------------------------------------------------
// Tailscale OAuth client: mints single-use ephemeral tagged studio auth keys
// ---------------------------------------------------------------------------

export interface TailscaleAuthKeyMinter {
  mintStudioAuthKey(opts?: { description?: string; expirySeconds?: number }): Promise<string>;
}

export interface TailscaleOAuthClientConfig {
  clientId: string;
  clientSecret: string;
  tailnet?: string;
  tags?: readonly string[];
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  apiBase?: string;
}

export class TailscaleOAuthClient implements TailscaleAuthKeyMinter {
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly tailnet: string;
  private readonly tags: readonly string[];
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly apiBase: string;

  constructor(cfg: TailscaleOAuthClientConfig) {
    if (!cfg.clientId.trim() || !cfg.clientSecret.trim()) {
      throw new Error('TailscaleOAuthClient requires clientId and clientSecret');
    }
    this.clientId = cfg.clientId.trim();
    this.clientSecret = cfg.clientSecret.trim();
    this.tailnet = cfg.tailnet ?? '-';
    this.tags = cfg.tags ?? ['tag:wfdj-studio'];
    this.timeoutMs = cfg.timeoutMs ?? 15_000;
    this.fetchImpl = cfg.fetchImpl ?? globalThis.fetch;
    this.apiBase = (cfg.apiBase ?? 'https://api.tailscale.com/api/v2').replace(/\/+$/, '');
  }

  async mintStudioAuthKey(
    opts: { description?: string; expirySeconds?: number } = {},
  ): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      // 1. Exchange OAuth client credentials for short-lived bearer token
      const tokenBody = new URLSearchParams({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        grant_type: 'client_credentials',
      });
      const tokenResp = await this.fetchImpl(`${this.apiBase}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: tokenBody.toString(),
        signal: controller.signal,
      });
      if (!tokenResp.ok) {
        const text = await tokenResp.text().catch(() => '');
        throw new Error(
          `Tailscale OAuth token exchange failed (${tokenResp.status}): ${text.slice(0, 200)}`,
        );
      }
      const tokenJson = (await tokenResp.json()) as { access_token?: string };
      if (!tokenJson.access_token) {
        throw new Error('Tailscale OAuth response missing access_token');
      }

      // 2. Mint single-use, ephemeral, preauthorized, tagged auth key
      const keyResp = await this.fetchImpl(
        `${this.apiBase}/tailnet/${encodeURIComponent(this.tailnet)}/keys`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokenJson.access_token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            capabilities: {
              devices: {
                create: {
                  reusable: false,
                  ephemeral: true,
                  preauthorized: true,
                  tags: [...this.tags],
                },
              },
            },
            expirySeconds: opts.expirySeconds ?? 3600,
            description: opts.description ?? 'wfdj-studio ephemeral session key',
          }),
          signal: controller.signal,
        },
      );
      if (!keyResp.ok) {
        const text = await keyResp.text().catch(() => '');
        throw new Error(
          `Tailscale key mint failed (${keyResp.status}): ${text.slice(0, 200)}`,
        );
      }
      const keyJson = (await keyResp.json()) as { key?: string };
      if (!keyJson.key) {
        throw new Error('Tailscale key mint response missing key');
      }
      return keyJson.key;
    } finally {
      clearTimeout(timer);
    }
  }
}

export class StubTailscaleOAuthClient implements TailscaleAuthKeyMinter {
  readonly minted: Array<{ key: string; description?: string }> = [];

  async mintStudioAuthKey(
    opts: { description?: string; expirySeconds?: number } = {},
  ): Promise<string> {
    const key = `tskey-auth-stub-${randomBytes(8).toString('hex')}`;
    this.minted.push({ key, description: opts.description });
    return key;
  }
}

// ---------------------------------------------------------------------------
// Deterministic offline StubRunPodClient for WFDJ_STUB=1 & unit tests
// ---------------------------------------------------------------------------

export interface StubRunPodOptions {
  /** Number of initial `createPod` calls that fail with HTTP 409 stock-out. */
  stockoutCount?: number;
  /** Specific GPU type IDs that always fail with HTTP 409 stock-out. */
  stockoutGpuTypes?: readonly string[];
  /** Simulated latency in ms for `createPod`. */
  createLatencyMs?: number;
  /** Number of `getPod` polls after `terminatePod` before the pod returns 404. */
  terminateDelayPolls?: number;
  /** Pod IDs that never disappear on `terminatePod` (tests 120 s timeout). */
  neverDisappearPodIds?: readonly string[];
  /** Default status for newly created pods (default `'CREATED'`). */
  initialPodStatus?: string;
  /** Clock provider for `createdAt` timestamps. */
  now?: () => Date;
  /** Hook invoked right before `createPod` persists a pod (for race tests). */
  onBeforeCreate?: (req: CreatePodRequest) => Promise<void> | void;
}

interface InternalStubPod {
  pod: RunPodPod;
  env: Record<string, string>;
  terminatingPollsRemaining: number | null;
}

export class StubRunPodClient implements RunPodClient {
  private readonly pods = new Map<string, InternalStubPod>();
  private readonly createCalls: CreatePodRequest[] = [];
  private readonly terminateCalls: string[] = [];
  private readonly stockoutGpuTypes: Set<string>;
  private readonly neverDisappearPodIds: Set<string>;
  private remainingStockouts: number;
  private readonly createLatencyMs: number;
  private terminateDelayPolls: number;
  private readonly initialPodStatus: string;
  private readonly now: () => Date;
  private readonly onBeforeCreate?: (req: CreatePodRequest) => Promise<void> | void;
  private idSeq = 1;

  constructor(opts: StubRunPodOptions = {}) {
    this.remainingStockouts = opts.stockoutCount ?? 0;
    this.stockoutGpuTypes = new Set(opts.stockoutGpuTypes ?? []);
    this.createLatencyMs = opts.createLatencyMs ?? 0;
    this.terminateDelayPolls = opts.terminateDelayPolls ?? 0;
    this.neverDisappearPodIds = new Set(opts.neverDisappearPodIds ?? []);
    this.initialPodStatus = opts.initialPodStatus ?? 'CREATED';
    this.now = opts.now ?? (() => new Date());
    this.onBeforeCreate = opts.onBeforeCreate;
  }

  /** Seed an existing pod (e.g., orphan pod, seed pod, or pre-created adoptable pod). */
  seedPod(pod: Partial<RunPodPod> & { id: string; name: string }): RunPodPod {
    const full: RunPodPod = {
      id: pod.id,
      name: pod.name,
      status: (pod.status ?? 'RUNNING').toUpperCase(),
      gpuType: pod.gpuType ?? 'NVIDIA RTX PRO 6000 Blackwell Server Edition',
      cloudType: pod.cloudType ?? 'SECURE',
      createdAt: pod.createdAt ?? this.now().toISOString(),
      tags: { ...(pod.tags ?? {}) },
      costPerHr: pod.costPerHr ?? 2.69,
    };
    this.pods.set(full.id, { pod: full, env: {}, terminatingPollsRemaining: null });
    return { ...full, tags: { ...full.tags } };
  }

  setPodStatus(podId: string, status: string): void {
    const rec = this.pods.get(podId);
    if (rec) {
      rec.pod.status = status.toUpperCase();
    }
  }

  setNeverDisappear(podId: string, enabled = true): void {
    if (enabled) this.neverDisappearPodIds.add(podId);
    else this.neverDisappearPodIds.delete(podId);
  }

  setTerminateDelayPolls(polls: number): void {
    this.terminateDelayPolls = polls;
  }

  removePod(podId: string): void {
    this.pods.delete(podId);
  }

  getCreateCalls(): readonly CreatePodRequest[] {
    return this.createCalls;
  }

  getTerminateCalls(): readonly string[] {
    return this.terminateCalls;
  }

  getCreatedEnv(podId: string): Record<string, string> | undefined {
    const rec = this.pods.get(podId);
    return rec ? { ...rec.env } : undefined;
  }

  async createPod(req: CreatePodRequest): Promise<RunPodPod> {
    if (req.cloud !== 'SECURE') {
      throw new Error(`RunPod createPod requires Secure Cloud ('SECURE'), got '${req.cloud}'`);
    }
    if (req.ports && req.ports.length > 0) {
      throw new Error('RunPod createPod forbids open public ports (must be empty [])');
    }

    this.createCalls.push({
      ...req,
      env: { ...req.env },
      tags: req.tags ? { ...req.tags } : undefined,
    });

    if (this.onBeforeCreate) {
      await this.onBeforeCreate(req);
    }

    if (this.createLatencyMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.createLatencyMs));
    }

    if (this.remainingStockouts > 0 || this.stockoutGpuTypes.has(req.gpuTypeId)) {
      if (this.remainingStockouts > 0) {
        this.remainingStockouts -= 1;
      }
      throw new RunPodApiError(
        `No capacity available for ${req.gpuTypeId} in ${req.datacenterId}`,
        { status: 409, body: 'insufficient capacity', isStockout: true },
      );
    }

    const id = `pod_stub_${String(this.idSeq++).padStart(4, '0')}`;
    const pod: RunPodPod = {
      id,
      name: req.name,
      status: this.initialPodStatus,
      gpuType: req.gpuTypeId,
      cloudType: 'SECURE',
      createdAt: this.now().toISOString(),
      tags: { ...(req.tags ?? {}) },
      ...(req.image !== undefined ? {image:req.image, disk:req.disk, gpuCount:req.gpuCount ?? 1,
        datacenterId:req.datacenterId, costPerHr:2.69, ports:[], safeCommandAndNetwork:true,
        networkMounts:[{volumeId:req.networkVolumeId,path:req.volumeMountPath ?? '/workspace'}]} : {}),
    };
    this.pods.set(id, {
      pod,
      env: { ...req.env },
      terminatingPollsRemaining: null,
    });
    return { ...pod, tags: { ...pod.tags } };
  }

  async getPod(podId: string): Promise<RunPodPod | null> {
    const rec = this.pods.get(podId);
    if (!rec) return null;

    if (rec.terminatingPollsRemaining !== null) {
      if (this.neverDisappearPodIds.has(podId)) {
        return { ...rec.pod, tags: { ...rec.pod.tags } };
      }
      if (rec.terminatingPollsRemaining <= 0) {
        this.pods.delete(podId);
        return null;
      }
      rec.terminatingPollsRemaining -= 1;
    }

    return { ...rec.pod, tags: { ...rec.pod.tags } };
  }

  async listPods(): Promise<RunPodPod[]> {
    const result: RunPodPod[] = [];
    for (const rec of this.pods.values()) {
      result.push({ ...rec.pod, tags: { ...rec.pod.tags } });
    }
    return result;
  }

  async tagPod(podId: string, tags: Record<string, string>): Promise<void> {
    const rec = this.pods.get(podId);
    if (!rec) {
      throw new RunPodApiError(`Pod ${podId} not found`, { status: 404, isNotFound: true });
    }
    rec.pod.tags = { ...rec.pod.tags, ...tags };
  }

  async terminatePod(podId: string): Promise<TerminatePodResult> {
    this.terminateCalls.push(podId);
    const rec = this.pods.get(podId);
    if (!rec) {
      return { terminated: true, alreadyGone: true };
    }
    if (this.neverDisappearPodIds.has(podId)) {
      rec.terminatingPollsRemaining = Number.POSITIVE_INFINITY;
      return { terminated: true, alreadyGone: false };
    }
    if (this.terminateDelayPolls > 0) {
      rec.terminatingPollsRemaining = this.terminateDelayPolls;
      return { terminated: true, alreadyGone: false };
    }
    this.pods.delete(podId);
    return { terminated: true, alreadyGone: false };
  }
}
