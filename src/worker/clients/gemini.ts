/**
 * Google Gemini API client for `gemini-embedding-2` (text & audio at 1,536 dims via MRL)
 * and `gemini-2.5-flash` structured screenshot OCR, plus deterministic offline
 * `StubGeminiClient` for `WFDJ_STUB=1` and unit tests (WFDJ-PRD.md §6.5, §9.4).
 */

import { createHash } from 'node:crypto';
import { z } from 'zod';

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

export interface CreateGeminiClientConfig {
  WFDJ_STUB?: boolean;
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
  if (!cfg.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is required when WFDJ_STUB is not enabled');
  }
  return new HttpGeminiClient({
    apiKey: cfg.GEMINI_API_KEY,
    embeddingModel: cfg.GOOGLE_EMBEDDING_MODEL ?? DEFAULT_EMBEDDING_MODEL,
    outputDimensionality: cfg.GOOGLE_EMBEDDING_DIM ?? DEFAULT_EMBEDDING_DIM,
    ocrModel: cfg.GEMINI_OCR_MODEL ?? DEFAULT_OCR_MODEL,
  });
}
