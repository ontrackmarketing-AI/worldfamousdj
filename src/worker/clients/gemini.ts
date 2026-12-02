/**
 * Google Gemini API client for `gemini-embedding-2` (text & audio at 1,536 dims via MRL)
 * and `gemini-2.5-flash` structured screenshot OCR, plus deterministic offline
 * `StubGeminiClient` for `WFDJ_STUB=1` and unit tests (WFDJ-PRD.md §6.5, §9.4).
 */

import { execFile } from 'node:child_process';
import { createHash, createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { z } from 'zod';

const execFileAsync = promisify(execFile);

export const DEFAULT_EMBEDDING_MODEL = 'gemini-embedding-2';
export const DEFAULT_EMBEDDING_DIM = 1536;
export const DEFAULT_OCR_MODEL = 'gemini-2.5-flash';
export const GEMINI_QUERY_TASK_PREFIX = 'task: search result | query: ';

export const ocrStatsResultSchema = z.object({
  views: z.number().int().nonnegative().nullable().default(null),
  likes: z.number().int().nonnegative().nullable().default(null),
  comments: z.number().int().nonnegative().nullable().default(null),
  shares: z.number().int().nonnegative().nullable().default(null),
  saves: z.number().int().nonnegative().nullable().default(null),
  sound_videos: z.number().int().nonnegative().nullable().default(null),
  captured_at_text: z.string().nullable().default(null),
  confidence: z.number().min(0).max(1),
});

export type OcrStatsResult = z.infer<typeof ocrStatsResultSchema>;

export interface GeminiClient {
  embedText(text: string, taskPrefix?: string): Promise<number[]>;
  embedAudio(wavBuffer: Buffer): Promise<number[]>;
  ocrStatsScreenshot(imageBytes: Buffer, mimeType: string): Promise<OcrStatsResult>;
}

export interface HttpGeminiClientConfig {
  apiKey: string;
  embeddingModel?: string;
  outputDimensionality?: number;
  ocrModel?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

/** L2-normalizes a vector (returns a copy). */
export function normalizeVector(vec: readonly number[]): number[] {
  let sumSq = 0;
  for (const v of vec) {
    sumSq += v * v;
  }
  if (sumSq === 0) {
    return vec.map((_, idx) => (idx === 0 ? 1 : 0));
  }
  const invNorm = 1 / Math.sqrt(sumSq);
  return vec.map((v) => v * invNorm);
}

/**
 * Real Google Gemini API client calling `generativelanguage.googleapis.com/v1beta`.
 * Uses `x-goog-api-key` header (never query-string key) and `outputDimensionality: 1536`.
 */
export class HttpGeminiClient implements GeminiClient {
  private readonly apiKey: string;
  private readonly embeddingModel: string;
  private readonly outputDimensionality: number;
  private readonly ocrModel: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(cfg: HttpGeminiClientConfig) {
    if (!cfg.apiKey) {
      throw new Error('HttpGeminiClient requires GEMINI_API_KEY');
    }
    this.apiKey = cfg.apiKey;
    this.embeddingModel = cfg.embeddingModel ?? DEFAULT_EMBEDDING_MODEL;
    this.outputDimensionality = cfg.outputDimensionality ?? DEFAULT_EMBEDDING_DIM;
    this.ocrModel = cfg.ocrModel ?? DEFAULT_OCR_MODEL;
    this.baseUrl = (cfg.baseUrl ?? 'https://generativelanguage.googleapis.com/v1beta').replace(
      /\/+$/,
      '',
    );
    this.fetchImpl = cfg.fetchImpl ?? globalThis.fetch;
  }

  async embedText(text: string, taskPrefix?: string): Promise<number[]> {
    const prompt = taskPrefix ? `${taskPrefix}${text}` : text;
    const url = `${this.baseUrl}/models/${encodeURIComponent(this.embeddingModel)}:embedContent`;

    const resp = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': this.apiKey,
      },
      body: JSON.stringify({
        model: `models/${this.embeddingModel}`,
        content: {
          parts: [{ text: prompt }],
        },
        outputDimensionality: this.outputDimensionality,
      }),
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(
        `Gemini embedText failed with HTTP ${resp.status}: ${errText.slice(0, 300)}`,
      );
    }

    const json = (await resp.json()) as { embedding?: { values?: number[] } };
    const values = json.embedding?.values;
    if (!Array.isArray(values) || values.length !== this.outputDimensionality) {
      throw new Error(
        `Gemini embedText returned unexpected vector length: ${values?.length ?? 0} (expected ${this.outputDimensionality})`,
      );
    }
    return normalizeVector(values);
  }

  async embedAudio(wavBuffer: Buffer): Promise<number[]> {
    const url = `${this.baseUrl}/models/${encodeURIComponent(this.embeddingModel)}:embedContent`;

    const resp = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': this.apiKey,
      },
      body: JSON.stringify({
        model: `models/${this.embeddingModel}`,
        content: {
          parts: [
            {
              inline_data: {
                mime_type: 'audio/wav',
                data: wavBuffer.toString('base64'),
              },
            },
          ],
        },
        outputDimensionality: this.outputDimensionality,
      }),
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(
        `Gemini embedAudio failed with HTTP ${resp.status}: ${errText.slice(0, 300)}`,
      );
    }

    const json = (await resp.json()) as { embedding?: { values?: number[] } };
    const values = json.embedding?.values;
    if (!Array.isArray(values) || values.length !== this.outputDimensionality) {
      throw new Error(
        `Gemini embedAudio returned unexpected vector length: ${values?.length ?? 0} (expected ${this.outputDimensionality})`,
      );
    }
    return normalizeVector(values);
  }

  async ocrStatsScreenshot(imageBytes: Buffer, mimeType: string): Promise<OcrStatsResult> {
    const url = `${this.baseUrl}/models/${encodeURIComponent(this.ocrModel)}:generateContent`;

    const instruction =
      'Extract TikTok / Instagram / YouTube post or Official Sound analytics metrics from this screenshot. ' +
      'Convert abbreviated numbers (e.g. 12.4K -> 12400, 1.2M -> 1200000) to integers. ' +
      'Return ONLY JSON matching the schema: ' +
      '{"views": int|null, "likes": int|null, "comments": int|null, "shares": int|null, ' +
      '"saves": int|null, "sound_videos": int|null, "captured_at_text": string|null, "confidence": float 0..1}.';

    const resp = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': this.apiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: instruction },
              {
                inline_data: {
                  mime_type: mimeType,
                  data: imageBytes.toString('base64'),
                },
              },
            ],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0,
        },
      }),
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(
        `Gemini ocrStatsScreenshot failed with HTTP ${resp.status}: ${errText.slice(0, 300)}`,
      );
    }

    const json = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const rawText = json.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      throw new Error('Gemini ocrStatsScreenshot returned empty candidate content');
    }
    const parsedJson: unknown = JSON.parse(rawText);
    return ocrStatsResultSchema.parse(parsedJson);
  }
}

/**
 * Deterministic normalized 1536-d vector generator from arbitrary bytes/text.
 */
function deterministicNormalizedVector(seed: Buffer, dim = DEFAULT_EMBEDDING_DIM): number[] {
  const raw: number[] = new Array<number>(dim);
  let blockIndex = 0;
  let digest = createHash('sha256').update(seed).update(Buffer.from([0, 0, 0, 0])).digest();

  for (let i = 0; i < dim; i++) {
    const offset = (i % 8) * 4;
    if (i > 0 && offset === 0) {
      blockIndex++;
      const ctr = Buffer.alloc(4);
      ctr.writeUInt32BE(blockIndex, 0);
      digest = createHash('sha256').update(seed).update(ctr).digest();
    }
    const u32 = digest.readUInt32BE(offset);
    // Map [0, 2^32 - 1] -> [-1, 1]
    raw[i] = (u32 / 0xffffffff) * 2 - 1;
  }
  return normalizeVector(raw);
}

/**
 * Deterministic offline Gemini stub (`WFDJ_STUB=1` and tests).
 * Zero network I/O; always produces unit-L2-normalized 1536-d vectors.
 */
export class StubGeminiClient implements GeminiClient {
  private readonly dim: number;
  private readonly onCall?: (method: 'embedText' | 'embedAudio' | 'ocrStatsScreenshot') => void;

  constructor(options: {
    outputDimensionality?: number;
    onCall?: (method: 'embedText' | 'embedAudio' | 'ocrStatsScreenshot') => void;
  } = {}) {
    this.dim = options.outputDimensionality ?? DEFAULT_EMBEDDING_DIM;
    this.onCall = options.onCall;
  }

  async embedText(text: string, taskPrefix?: string): Promise<number[]> {
    this.onCall?.('embedText');
    const prompt = taskPrefix ? `${taskPrefix}${text}` : text;
    return deterministicNormalizedVector(Buffer.from(`text:${prompt}`, 'utf8'), this.dim);
  }

  async embedAudio(wavBuffer: Buffer): Promise<number[]> {
    this.onCall?.('embedAudio');
    const prefix = Buffer.from('audio:', 'utf8');
    return deterministicNormalizedVector(Buffer.concat([prefix, wavBuffer]), this.dim);
  }

  async ocrStatsScreenshot(_imageBytes: Buffer, _mimeType: string): Promise<OcrStatsResult> {
    this.onCall?.('ocrStatsScreenshot');
    return {
      views: 15_400,
      likes: 1_240,
      comments: 42,
      shares: 185,
      saves: 310,
      sound_videos: null,
      captured_at_text: 'stub',
      confidence: 0.96,
    };
  }
}

export interface VertexServiceAccountKey {
  type?: 'service_account';
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export interface VertexAuthorizedUserKey {
  type: 'authorized_user';
  client_id: string;
  client_secret: string;
  refresh_token: string;
  quota_project_id?: string;
  token_uri?: string;
}

export type VertexCredentials = VertexServiceAccountKey | VertexAuthorizedUserKey;

export interface VertexGeminiClientConfig {
  projectId: string;
  location?: string;
  embeddingModel?: string;
  outputDimensionality?: number;
  ocrModel?: string;
  serviceAccountJsonB64?: string;
  credentialsPath?: string;
  getAccessToken?: () => Promise<{ token: string; expiresAtMs: number }>;
  fetchImpl?: typeof fetch;
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

/**
 * Signs a Google OAuth2 service-account JWT (RS256) using Node's built-in crypto.
 */
export function signServiceAccountJwt(
  sa: VertexServiceAccountKey,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  const tokenUri = sa.token_uri ?? 'https://oauth2.googleapis.com/token';
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claimSet = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/cloud-platform',
      aud: tokenUri,
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );
  const signingInput = `${header}.${claimSet}`;
  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = base64UrlEncode(signer.sign(sa.private_key));
  return `${signingInput}.${signature}`;
}

/**
 * Google Cloud Vertex AI client for `gemini-embedding-2` (text & audio at 1,536 dims via MRL)
 * and `gemini-2.5-flash` structured screenshot OCR.
 *
 * Authentication priority:
 * 1. Custom `getAccessToken` provider (tests)
 * 2. Service account JSON (`VERTEX_SA_JSON_B64` or `GOOGLE_APPLICATION_CREDENTIALS` file)
 * 3. Google Cloud CLI (`gcloud auth application-default print-access-token` -> `gcloud auth print-access-token`)
 */
export class VertexGeminiClient implements GeminiClient {
  private readonly projectId: string;
  private readonly location: string;
  private readonly embeddingModel: string;
  private readonly outputDimensionality: number;
  private readonly ocrModel: string;
  private readonly credentials: VertexCredentials | null;
  private readonly customTokenProvider?: () => Promise<{ token: string; expiresAtMs: number }>;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private cachedToken: { token: string; expiresAtMs: number } | null = null;

  constructor(cfg: VertexGeminiClientConfig) {
    if (!cfg.projectId?.trim()) {
      throw new Error('VertexGeminiClient requires VERTEX_PROJECT_ID');
    }
    this.projectId = cfg.projectId.trim();
    this.location = (cfg.location ?? 'global').trim();
    this.embeddingModel = cfg.embeddingModel ?? DEFAULT_EMBEDDING_MODEL;
    this.outputDimensionality = cfg.outputDimensionality ?? DEFAULT_EMBEDDING_DIM;
    this.ocrModel = cfg.ocrModel ?? DEFAULT_OCR_MODEL;
    this.customTokenProvider = cfg.getAccessToken;
    this.fetchImpl = cfg.fetchImpl ?? globalThis.fetch;

    const host =
      this.location === 'global'
        ? 'https://aiplatform.googleapis.com'
        : `https://${this.location}-aiplatform.googleapis.com`;
    this.baseUrl = `${host}/v1/projects/${encodeURIComponent(this.projectId)}/locations/${encodeURIComponent(this.location)}/publishers/google`;

    this.credentials = this.loadCredentials(cfg.serviceAccountJsonB64, cfg.credentialsPath);
  }

  private loadCredentials(
    jsonB64?: string,
    credentialsPath?: string,
  ): VertexCredentials | null {
    let raw: string | null = null;
    if (jsonB64?.trim()) {
      raw = Buffer.from(jsonB64.trim(), 'base64').toString('utf8');
    } else if (credentialsPath?.trim()) {
      raw = readFileSync(credentialsPath.trim(), 'utf8');
    }
    if (!raw) return null;

    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.type === 'authorized_user') {
      if (
        typeof parsed.client_id !== 'string' ||
        typeof parsed.client_secret !== 'string' ||
        typeof parsed.refresh_token !== 'string'
      ) {
        throw new Error(
          'Vertex AI authorized_user JSON missing client_id, client_secret, or refresh_token',
        );
      }
      return {
        type: 'authorized_user',
        client_id: parsed.client_id,
        client_secret: parsed.client_secret,
        refresh_token: parsed.refresh_token,
        quota_project_id:
          typeof parsed.quota_project_id === 'string' ? parsed.quota_project_id : undefined,
        token_uri: typeof parsed.token_uri === 'string' ? parsed.token_uri : undefined,
      };
    }

    if (typeof parsed.client_email !== 'string' || typeof parsed.private_key !== 'string') {
      throw new Error('Vertex AI credentials JSON missing client_email or private_key');
    }
    return {
      type: 'service_account',
      client_email: parsed.client_email,
      private_key: parsed.private_key,
      token_uri: typeof parsed.token_uri === 'string' ? parsed.token_uri : undefined,
    };
  }

  async getAccessToken(): Promise<string> {
    const now = Date.now();
    if (this.cachedToken && now < this.cachedToken.expiresAtMs - 300_000) {
      return this.cachedToken.token;
    }

    if (this.customTokenProvider) {
      this.cachedToken = await this.customTokenProvider();
      return this.cachedToken.token;
    }

    if (this.credentials) {
      const tokenUri = this.credentials.token_uri ?? 'https://oauth2.googleapis.com/token';
      const body =
        this.credentials.type === 'authorized_user'
          ? new URLSearchParams({
              grant_type: 'refresh_token',
              client_id: this.credentials.client_id,
              client_secret: this.credentials.client_secret,
              refresh_token: this.credentials.refresh_token,
            })
          : new URLSearchParams({
              grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
              assertion: signServiceAccountJwt(this.credentials, Math.floor(now / 1000)),
            });
      const resp = await this.fetchImpl(tokenUri, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        throw new Error(
          `Vertex AI OAuth token exchange failed (${resp.status}): ${errText.slice(0, 300)}`,
        );
      }
      const json = (await resp.json()) as { access_token?: string; expires_in?: number };
      if (!json.access_token) {
        throw new Error('Vertex AI OAuth token response missing access_token');
      }
      this.cachedToken = {
        token: json.access_token,
        expiresAtMs: now + (json.expires_in ?? 3600) * 1000,
      };
      return this.cachedToken.token;
    }

    // Fallback: Google Cloud CLI / ADC (for local development & gcloud-authed hosts)
    const runGcloud = async (args: string[]): Promise<string> => {
      if (process.platform === 'win32') {
        const { stdout } = await execFileAsync('cmd.exe', ['/d', '/s', '/c', 'gcloud', ...args]);
        return stdout.trim();
      }
      const { stdout } = await execFileAsync('gcloud', args);
      return stdout.trim();
    };
    let token = '';
    try {
      token = await runGcloud(['auth', 'application-default', 'print-access-token']);
    } catch {
      token = await runGcloud(['auth', 'print-access-token']);
    }
    if (!token) {
      throw new Error('gcloud failed to return a non-empty access token for Vertex AI');
    }
    this.cachedToken = {
      token,
      expiresAtMs: now + 45 * 60 * 1000,
    };
    return token;
  }

  async embedText(text: string, taskPrefix?: string): Promise<number[]> {
    const token = await this.getAccessToken();
    const prompt = taskPrefix ? `${taskPrefix}${text}` : text;
    const url = `${this.baseUrl}/models/${encodeURIComponent(this.embeddingModel)}:embedContent`;

    const resp = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        content: {
          parts: [{ text: prompt }],
        },
        outputDimensionality: this.outputDimensionality,
      }),
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(
        `Vertex AI embedText failed with HTTP ${resp.status}: ${errText.slice(0, 300)}`,
      );
    }

    const json = (await resp.json()) as { embedding?: { values?: number[] } };
    const values = json.embedding?.values;
    if (!Array.isArray(values) || values.length !== this.outputDimensionality) {
      throw new Error(
        `Vertex AI embedText returned unexpected vector length: ${values?.length ?? 0} (expected ${this.outputDimensionality})`,
      );
    }
    return normalizeVector(values);
  }

  async embedAudio(wavBuffer: Buffer): Promise<number[]> {
    const token = await this.getAccessToken();
    const url = `${this.baseUrl}/models/${encodeURIComponent(this.embeddingModel)}:embedContent`;

    const resp = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        content: {
          parts: [
            {
              inlineData: {
                mimeType: 'audio/wav',
                data: wavBuffer.toString('base64'),
              },
            },
          ],
        },
        outputDimensionality: this.outputDimensionality,
      }),
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(
        `Vertex AI embedAudio failed with HTTP ${resp.status}: ${errText.slice(0, 300)}`,
      );
    }

    const json = (await resp.json()) as { embedding?: { values?: number[] } };
    const values = json.embedding?.values;
    if (!Array.isArray(values) || values.length !== this.outputDimensionality) {
      throw new Error(
        `Vertex AI embedAudio returned unexpected vector length: ${values?.length ?? 0} (expected ${this.outputDimensionality})`,
      );
    }
    return normalizeVector(values);
  }

  async ocrStatsScreenshot(imageBytes: Buffer, mimeType: string): Promise<OcrStatsResult> {
    const token = await this.getAccessToken();
    const url = `${this.baseUrl}/models/${encodeURIComponent(this.ocrModel)}:generateContent`;

    const instruction =
      'Extract TikTok / Instagram / YouTube post or Official Sound analytics metrics from this screenshot. ' +
      'Convert abbreviated numbers (e.g. 12.4K -> 12400, 1.2M -> 1200000) to integers. ' +
      'Return ONLY JSON matching the schema: ' +
      '{"views": int|null, "likes": int|null, "comments": int|null, "shares": int|null, ' +
      '"saves": int|null, "sound_videos": int|null, "captured_at_text": string|null, "confidence": float 0..1}.';

    const resp = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              { text: instruction },
              {
                inlineData: {
                  mimeType,
                  data: imageBytes.toString('base64'),
                },
              },
            ],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0,
        },
      }),
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(
        `Vertex AI ocrStatsScreenshot failed with HTTP ${resp.status}: ${errText.slice(0, 300)}`,
      );
    }

    const json = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const rawText = json.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      throw new Error('Vertex AI ocrStatsScreenshot returned empty candidate content');
    }
    const parsedJson: unknown = JSON.parse(rawText);
    return ocrStatsResultSchema.parse(parsedJson);
  }
}

export interface CreateGeminiClientConfig {
  WFDJ_STUB?: boolean;
  VERTEX_PROJECT_ID?: string;
  VERTEX_LOCATION?: string;
  VERTEX_SA_JSON_B64?: string;
  GOOGLE_APPLICATION_CREDENTIALS?: string;
  GEMINI_API_KEY?: string;
  GOOGLE_EMBEDDING_MODEL?: string;
  GOOGLE_EMBEDDING_DIM?: number;
  GEMINI_OCR_MODEL?: string;
}

export function createGeminiClient(cfg: CreateGeminiClientConfig): GeminiClient {
  if (cfg.WFDJ_STUB) {
    return new StubGeminiClient({
      outputDimensionality: cfg.GOOGLE_EMBEDDING_DIM ?? DEFAULT_EMBEDDING_DIM,
    });
  }
  if (cfg.VERTEX_PROJECT_ID) {
    return new VertexGeminiClient({
      projectId: cfg.VERTEX_PROJECT_ID,
      location: cfg.VERTEX_LOCATION ?? 'global',
      serviceAccountJsonB64: cfg.VERTEX_SA_JSON_B64,
      credentialsPath: cfg.GOOGLE_APPLICATION_CREDENTIALS,
      embeddingModel: cfg.GOOGLE_EMBEDDING_MODEL ?? DEFAULT_EMBEDDING_MODEL,
      outputDimensionality: cfg.GOOGLE_EMBEDDING_DIM ?? DEFAULT_EMBEDDING_DIM,
      ocrModel: cfg.GEMINI_OCR_MODEL ?? DEFAULT_OCR_MODEL,
    });
  }
  if (!cfg.GEMINI_API_KEY) {
    throw new Error(
      'Either VERTEX_PROJECT_ID (Vertex AI) or GEMINI_API_KEY is required when WFDJ_STUB is not enabled',
    );
  }
  return new HttpGeminiClient({
    apiKey: cfg.GEMINI_API_KEY,
    embeddingModel: cfg.GOOGLE_EMBEDDING_MODEL ?? DEFAULT_EMBEDDING_MODEL,
    outputDimensionality: cfg.GOOGLE_EMBEDDING_DIM ?? DEFAULT_EMBEDDING_DIM,
    ocrModel: cfg.GEMINI_OCR_MODEL ?? DEFAULT_OCR_MODEL,
  });
}
