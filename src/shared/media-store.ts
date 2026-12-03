/**
 * MediaStore abstraction + Cloudflare R2 S3-compatible driver (pure Node SigV4,
 * zero external AWS SDK dependencies) + deterministic MemoryMediaStore stub.
 *
 * URI format: `r2://{bucket}/{key}` across `wfdj-media` and `wfdj-private`
 * (WFDJ-PRD.md §6.8, Amendment #1).
 */

import { createHmac } from 'node:crypto';
import { sha256Hex } from './crypto.js';

export interface MediaUriParts {
  driver: 'r2';
  bucket: string;
  key: string;
}

export interface MediaPutOptions {
  contentType?: string;
  metadata?: Record<string, string>;
}

export interface MediaPutResult {
  uri: string;
  size: number;
  sha256: string;
  etag?: string;
}

export interface MediaHeadResult {
  exists: boolean;
  size?: number;
  contentType?: string;
  etag?: string;
  lastModified?: Date;
  metadata?: Record<string, string>;
}

export interface MediaListEntry {
  key: string;
  uri: string;
  size: number;
  etag?: string;
  lastModified?: Date;
}

export interface PresignOptions {
  /** Lifetime in seconds (default 900 = 15 min, max 604800 = 7 days). */
  expiresInSec?: number;
  /** Optional Content-Type bound into signed headers for `presignPut`. */
  contentType?: string;
}

export interface MediaStore {
  put(
    uri: string,
    body: Buffer | Uint8Array | string,
    options?: MediaPutOptions,
  ): Promise<MediaPutResult>;
  get(uri: string): Promise<Buffer>;
  getBounded(uri: string, maxBytes: number): Promise<Buffer>;
  head(uri: string): Promise<MediaHeadResult>;
  delete(uri: string): Promise<void>;
  list(bucketOrUriPrefix: string, prefix?: string): Promise<MediaListEntry[]>;
  presignPut(uri: string, options?: PresignOptions): Promise<string>;
  presignGet(uri: string, options?: PresignOptions): Promise<string>;
  parseUri(uri: string): MediaUriParts;
  formatUri(bucket: string, key: string): string;
}

const BUCKET_NAME_PATTERN = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

export function parseMediaUri(uri: string): MediaUriParts {
  if (!uri.startsWith('r2://')) {
    throw new Error(`Unsupported media URI '${uri}': expected 'r2://{bucket}/{key}'`);
  }
  const rest = uri.slice('r2://'.length);
  const slashIdx = rest.indexOf('/');
  if (slashIdx <= 0 || slashIdx === rest.length - 1) {
    throw new Error(`Invalid media URI '${uri}': bucket and non-empty key are required`);
  }
  const bucket = rest.slice(0, slashIdx);
  const key = rest.slice(slashIdx + 1);
  if (!BUCKET_NAME_PATTERN.test(bucket)) {
    throw new Error(`Invalid R2 bucket name '${bucket}' in URI '${uri}'`);
  }
  if (key.startsWith('/') || key.split('/').includes('..')) {
    throw new Error(`Unsafe R2 object key '${key}' in URI '${uri}'`);
  }
  return { driver: 'r2', bucket, key };
}

export function formatMediaUri(bucket: string, key: string): string {
  const cleanKey = key.replace(/^\/+/, '');
  const uri = `r2://${bucket}/${cleanKey}`;
  parseMediaUri(uri);
  return uri;
}

function parseListTarget(
  bucketOrUriPrefix: string,
  prefix?: string,
): { bucket: string; prefix: string } {
  if (bucketOrUriPrefix.startsWith('r2://')) {
    const rest = bucketOrUriPrefix.slice('r2://'.length);
    const slashIdx = rest.indexOf('/');
    if (slashIdx === -1) {
      return { bucket: rest, prefix: prefix ?? '' };
    }
    const bucket = rest.slice(0, slashIdx);
    const uriPrefix = rest.slice(slashIdx + 1);
    return { bucket, prefix: prefix ? `${uriPrefix}${prefix}` : uriPrefix };
  }
  return { bucket: bucketOrUriPrefix, prefix: prefix ?? '' };
}

// --- AWS Signature Version 4 helpers (pure node:crypto) ---

export function encodeRfc3986(input: string): string {
  return encodeURIComponent(input).replace(/[!'()*]/g, (c) =>
    `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodeS3Path(rawPath: string): string {
  return rawPath
    .split('/')
    .map((segment) => encodeRfc3986(segment))
    .join('/');
}

function formatAmzTimestamps(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString(); // YYYY-MM-DDTHH:MM:SS.sssZ
  const dateStamp = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}`;
  const amzDate = `${dateStamp}T${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
  return { amzDate, dateStamp };
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function deriveSigningKey(
  secretAccessKey: string,
  dateStamp: string,
  region: string,
  service = 's3',
): Buffer {
  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  return hmacSha256(kService, 'aws4_request');
}

function buildCanonicalQueryString(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)] as const)
    .sort((a, b) => (a[0] !== b[0] ? a[0].localeCompare(b[0]) : a[1].localeCompare(b[1])))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
}

export interface SigV4HeaderSignInput {
  method: string;
  endpointUrl: URL;
  path: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  payloadHash: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  now: Date;
}

export function createSigV4Headers(
  input: SigV4HeaderSignInput,
): { url: string; headers: Record<string, string> } {
  const { amzDate, dateStamp } = formatAmzTimestamps(input.now);
  const canonicalUri = encodeS3Path(input.path.startsWith('/') ? input.path : `/${input.path}`);
  const canonicalQuery = buildCanonicalQueryString(input.query ?? {});

  const normalizedHeaders: Record<string, string> = {
    host: input.endpointUrl.host,
    'x-amz-content-sha256': input.payloadHash,
    'x-amz-date': amzDate,
  };
  for (const [k, v] of Object.entries(input.headers ?? {})) {
    const lower = k.toLowerCase();
    normalizedHeaders[lower] = v.trim().replace(/\s+/g, ' ');
  }

  const sortedHeaderKeys = Object.keys(normalizedHeaders).sort();
  const canonicalHeaders = sortedHeaderKeys
    .map((k) => `${k}:${normalizedHeaders[k]}\n`)
    .join('');
  const signedHeaders = sortedHeaderKeys.join(';');

  const canonicalRequest = [
    input.method.toUpperCase(),
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${input.region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = deriveSigningKey(input.secretAccessKey, dateStamp, input.region, 's3');
  const signature = hmacSha256(signingKey, stringToSign).toString('hex');

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const outHeaders: Record<string, string> = {
    ...normalizedHeaders,
    authorization,
  };
  // Let fetch set host from the URL while keeping it in the signature
  delete outHeaders.host;

  const base = input.endpointUrl.origin;
  const url = canonicalQuery
    ? `${base}${canonicalUri}?${canonicalQuery}`
    : `${base}${canonicalUri}`;

  return { url, headers: outHeaders };
}

export interface SigV4PresignInput {
  method: 'GET' | 'PUT';
  endpointUrl: URL;
  path: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  expiresInSec: number;
  contentType?: string;
  now: Date;
}

export function createSigV4PresignedUrl(input: SigV4PresignInput): string {
  const expires = Math.max(1, Math.min(604_800, Math.floor(input.expiresInSec)));
  const { amzDate, dateStamp } = formatAmzTimestamps(input.now);
  const canonicalUri = encodeS3Path(input.path.startsWith('/') ? input.path : `/${input.path}`);
  const credentialScope = `${dateStamp}/${input.region}/s3/aws4_request`;

  const headersToSign: Record<string, string> = {
    host: input.endpointUrl.host,
  };
  if (input.contentType) {
    headersToSign['content-type'] = input.contentType.trim();
  }
  const sortedHeaderKeys = Object.keys(headersToSign).sort();
  const signedHeaders = sortedHeaderKeys.join(';');
  const canonicalHeaders = sortedHeaderKeys
    .map((k) => `${k}:${headersToSign[k]}\n`)
    .join('');

  const queryParams: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${input.accessKeyId}/${credentialScope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expires),
    'X-Amz-SignedHeaders': signedHeaders,
  };

  const canonicalQuery = buildCanonicalQueryString(queryParams);
  const canonicalRequest = [
    input.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = deriveSigningKey(input.secretAccessKey, dateStamp, input.region, 's3');
  const signature = hmacSha256(signingKey, stringToSign).toString('hex');

  return `${input.endpointUrl.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

function unescapeXml(str: string): string {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractXmlTag(xml: string, tag: string): string | undefined {
  const re = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`);
  const m = re.exec(xml);
  return m ? unescapeXml(m[1]!) : undefined;
}

export function parseListObjectsV2Xml(
  bucket: string,
  xml: string,
): { entries: MediaListEntry[]; isTruncated: boolean; nextContinuationToken?: string } {
  const entries: MediaListEntry[] = [];
  const blockRe = /<Contents>([\s\S]*?)<\/Contents>/g;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(xml)) !== null) {
    const block = match[1]!;
    const key = extractXmlTag(block, 'Key');
    if (!key) continue;
    const sizeStr = extractXmlTag(block, 'Size') ?? '0';
    const etagRaw = extractXmlTag(block, 'ETag');
    const lastModStr = extractXmlTag(block, 'LastModified');
    entries.push({
      key,
      uri: `r2://${bucket}/${key}`,
      size: Number(sizeStr) || 0,
      etag: etagRaw ? etagRaw.replace(/^"|"$/g, '') : undefined,
      lastModified: lastModStr ? new Date(lastModStr) : undefined,
    });
  }
  const isTruncated = extractXmlTag(xml, 'IsTruncated') === 'true';
  const nextContinuationToken = extractXmlTag(xml, 'NextContinuationToken');
  return { entries, isTruncated, nextContinuationToken };
}

export interface R2MediaStoreConfig {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  endpoint?: string;
  region?: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

/**
 * Production Cloudflare R2 MediaStore using pure Node AWS SigV4 over `fetch`.
 */
export class R2MediaStore implements MediaStore {
  private readonly endpointUrl: URL;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly region: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;

  constructor(cfg: R2MediaStoreConfig) {
    if (!cfg.accountId && !cfg.endpoint) {
      throw new Error('R2MediaStore requires accountId or endpoint');
    }
    this.endpointUrl = new URL(
      cfg.endpoint ?? `https://${cfg.accountId}.r2.cloudflarestorage.com`,
    );
    this.accessKeyId = cfg.accessKeyId;
    this.secretAccessKey = cfg.secretAccessKey;
    this.region = cfg.region ?? 'auto';
    this.fetchImpl = cfg.fetchImpl ?? globalThis.fetch;
    this.now = cfg.now ?? (() => new Date());
  }

  parseUri(uri: string): MediaUriParts {
    return parseMediaUri(uri);
  }

  formatUri(bucket: string, key: string): string {
    return formatMediaUri(bucket, key);
  }

  async put(
    uri: string,
    body: Buffer | Uint8Array | string,
    options: MediaPutOptions = {},
  ): Promise<MediaPutResult> {
    const { bucket, key } = parseMediaUri(uri);
    const buf = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body);
    const payloadHash = sha256Hex(buf);

    const reqHeaders: Record<string, string> = {};
    if (options.contentType) {
      reqHeaders['content-type'] = options.contentType;
    }
    for (const [mk, mv] of Object.entries(options.metadata ?? {})) {
      reqHeaders[`x-amz-meta-${mk.toLowerCase()}`] = mv;
    }

    const signed = createSigV4Headers({
      method: 'PUT',
      endpointUrl: this.endpointUrl,
      path: `/${bucket}/${key}`,
      headers: reqHeaders,
      payloadHash,
      accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey,
      region: this.region,
      now: this.now(),
    });

    const resp = await this.fetchImpl(signed.url, {
      method: 'PUT',
      headers: signed.headers,
      body: buf,
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(
        `R2 PUT ${uri} failed with HTTP ${resp.status}: ${errText.slice(0, 300)}`,
      );
    }

    const etag = resp.headers.get('etag')?.replace(/^"|"$/g, '') ?? undefined;
    return {
      uri,
      size: buf.length,
      sha256: payloadHash,
      etag,
    };
  }

  async get(uri: string): Promise<Buffer> {
    const { bucket, key } = parseMediaUri(uri);
    const signed = createSigV4Headers({
      method: 'GET',
      endpointUrl: this.endpointUrl,
      path: `/${bucket}/${key}`,
      payloadHash: sha256Hex(''),
      accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey,
      region: this.region,
      now: this.now(),
    });

    const resp = await this.fetchImpl(signed.url, {
      method: 'GET',
      headers: signed.headers,
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(
        `R2 GET ${uri} failed with HTTP ${resp.status}: ${errText.slice(0, 300)}`,
      );
    }
    const ab = await resp.arrayBuffer();
    return Buffer.from(ab);
  }

  async getBounded(uri: string, maxBytes: number): Promise<Buffer> {
    const { bucket, key } = parseMediaUri(uri);
    const signed = createSigV4Headers({
      method: 'GET',
      endpointUrl: this.endpointUrl,
      path: `/${bucket}/${key}`,
      payloadHash: sha256Hex(''),
      accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey,
      region: this.region,
      now: this.now(),
    });

    const resp = await this.fetchImpl(signed.url, {
      method: 'GET',
      headers: signed.headers,
    });
    if (!resp.ok) {
      throw new Error(`R2 bounded GET failed with HTTP ${resp.status}`);
    }
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new Error('Invalid media size limit');
    const advertised = Number(resp.headers.get('content-length'));
    if (Number.isFinite(advertised) && advertised > maxBytes) { await resp.body?.cancel(); throw new Error('Media exceeds size limit'); }
    if (!resp.body) throw new Error('R2 GET response has no body');
    const reader = resp.body.getReader();
    const chunks: Buffer[] = []; let total = 0;
    try {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) { await reader.cancel(); throw new Error('Media exceeds size limit'); }
        chunks.push(Buffer.from(value));
      }
    } finally { reader.releaseLock(); }
    return Buffer.concat(chunks, total);
  }

  async head(uri: string): Promise<MediaHeadResult> {
    const { bucket, key } = parseMediaUri(uri);
    const signed = createSigV4Headers({
      method: 'HEAD',
      endpointUrl: this.endpointUrl,
      path: `/${bucket}/${key}`,
      payloadHash: sha256Hex(''),
      accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey,
      region: this.region,
      now: this.now(),
    });

    const resp = await this.fetchImpl(signed.url, {
      method: 'HEAD',
      headers: signed.headers,
    });
    if (resp.status === 404) {
      return { exists: false };
    }
    if (!resp.ok) {
      throw new Error(`R2 HEAD ${uri} failed with HTTP ${resp.status}`);
    }

    const metadata: Record<string, string> = {};
    resp.headers.forEach((value, headerKey) => {
      if (headerKey.toLowerCase().startsWith('x-amz-meta-')) {
        metadata[headerKey.toLowerCase().slice('x-amz-meta-'.length)] = value;
      }
    });

    const lenHeader = resp.headers.get('content-length');
    const lastModHeader = resp.headers.get('last-modified');
    return {
      exists: true,
      size: lenHeader !== null ? Number(lenHeader) : undefined,
      contentType: resp.headers.get('content-type') ?? undefined,
      etag: resp.headers.get('etag')?.replace(/^"|"$/g, '') ?? undefined,
      lastModified: lastModHeader ? new Date(lastModHeader) : undefined,
      metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
    };
  }

  async delete(uri: string): Promise<void> {
    const { bucket, key } = parseMediaUri(uri);
    const signed = createSigV4Headers({
      method: 'DELETE',
      endpointUrl: this.endpointUrl,
      path: `/${bucket}/${key}`,
      payloadHash: sha256Hex(''),
      accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey,
      region: this.region,
      now: this.now(),
    });

    const resp = await this.fetchImpl(signed.url, {
      method: 'DELETE',
      headers: signed.headers,
    });
    if (resp.status === 404 || resp.ok) {
      return;
    }
    const errText = await resp.text().catch(() => '');
    throw new Error(
      `R2 DELETE ${uri} failed with HTTP ${resp.status}: ${errText.slice(0, 300)}`,
    );
  }

  async list(bucketOrUriPrefix: string, prefix?: string): Promise<MediaListEntry[]> {
    const target = parseListTarget(bucketOrUriPrefix, prefix);
    const all: MediaListEntry[] = [];
    let continuationToken: string | undefined;

    for (;;) {
      const query: Record<string, string> = { 'list-type': '2' };
      if (target.prefix) query.prefix = target.prefix;
      if (continuationToken) query['continuation-token'] = continuationToken;

      const signed = createSigV4Headers({
        method: 'GET',
        endpointUrl: this.endpointUrl,
        path: `/${target.bucket}`,
        query,
        payloadHash: sha256Hex(''),
        accessKeyId: this.accessKeyId,
        secretAccessKey: this.secretAccessKey,
        region: this.region,
        now: this.now(),
      });

      const resp = await this.fetchImpl(signed.url, {
        method: 'GET',
        headers: signed.headers,
      });
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        throw new Error(
          `R2 LIST ${target.bucket}/${target.prefix} failed with HTTP ${resp.status}: ${errText.slice(0, 300)}`,
        );
      }

      const xml = await resp.text();
      const page = parseListObjectsV2Xml(target.bucket, xml);
      all.push(...page.entries);

      if (!page.isTruncated || !page.nextContinuationToken) {
        break;
      }
      continuationToken = page.nextContinuationToken;
    }

    return all;
  }

  async presignPut(uri: string, options: PresignOptions = {}): Promise<string> {
    const { bucket, key } = parseMediaUri(uri);
    return createSigV4PresignedUrl({
      method: 'PUT',
      endpointUrl: this.endpointUrl,
      path: `/${bucket}/${key}`,
      accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey,
      region: this.region,
      expiresInSec: options.expiresInSec ?? 900,
      contentType: options.contentType,
      now: this.now(),
    });
  }

  async presignGet(uri: string, options: PresignOptions = {}): Promise<string> {
    const { bucket, key } = parseMediaUri(uri);
    return createSigV4PresignedUrl({
      method: 'GET',
      endpointUrl: this.endpointUrl,
      path: `/${bucket}/${key}`,
      accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey,
      region: this.region,
      expiresInSec: options.expiresInSec ?? 900,
      now: this.now(),
    });
  }
}

interface StoredObject {
  body: Buffer;
  contentType?: string;
  metadata?: Record<string, string>;
  sha256: string;
  etag: string;
  lastModified: Date;
}

/**
 * Deterministic in-memory MediaStore stub for `WFDJ_STUB=1` and unit tests.
 */
export class MemoryMediaStore implements MediaStore {
  private readonly store = new Map<string, StoredObject>();
  private readonly baseUrl: string;

  constructor(baseUrl = 'https://r2-stub.local') {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  parseUri(uri: string): MediaUriParts {
    return parseMediaUri(uri);
  }

  formatUri(bucket: string, key: string): string {
    return formatMediaUri(bucket, key);
  }

  async put(
    uri: string,
    body: Buffer | Uint8Array | string,
    options: MediaPutOptions = {},
  ): Promise<MediaPutResult> {
    parseMediaUri(uri);
    const buf = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body);
    const digest = sha256Hex(buf);
    const etag = digest.slice(0, 32);
    this.store.set(uri, {
      body: buf,
      contentType: options.contentType,
      metadata: options.metadata ? { ...options.metadata } : undefined,
      sha256: digest,
      etag,
      lastModified: new Date(),
    });
    return {
      uri,
      size: buf.length,
      sha256: digest,
      etag,
    };
  }

  async get(uri: string): Promise<Buffer> {
    parseMediaUri(uri);
    const obj = this.store.get(uri);
    if (!obj) {
      throw new Error(`MemoryMediaStore: object not found: ${uri}`);
    }
    return Buffer.from(obj.body);
  }

  async getBounded(uri: string, maxBytes: number): Promise<Buffer> {
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new Error('Invalid media size limit');
    const obj = this.store.get(uri);
    if (!obj) throw new Error('MemoryMediaStore: object not found');
    if (obj.body.length > maxBytes) throw new Error('Media exceeds size limit');
    return Buffer.from(obj.body);
  }

  async head(uri: string): Promise<MediaHeadResult> {
    parseMediaUri(uri);
    const obj = this.store.get(uri);
    if (!obj) {
      return { exists: false };
    }
    return {
      exists: true,
      size: obj.body.length,
      contentType: obj.contentType,
      etag: obj.etag,
      lastModified: obj.lastModified,
      metadata: obj.metadata ? { ...obj.metadata } : undefined,
    };
  }

  async delete(uri: string): Promise<void> {
    parseMediaUri(uri);
    this.store.delete(uri);
  }

  async list(bucketOrUriPrefix: string, prefix?: string): Promise<MediaListEntry[]> {
    const target = parseListTarget(bucketOrUriPrefix, prefix);
    const fullPrefix = `r2://${target.bucket}/${target.prefix}`;
    const entries: MediaListEntry[] = [];
    for (const [uri, obj] of this.store.entries()) {
      if (uri.startsWith(fullPrefix)) {
        const key = uri.slice(`r2://${target.bucket}/`.length);
        entries.push({
          key,
          uri,
          size: obj.body.length,
          etag: obj.etag,
          lastModified: obj.lastModified,
        });
      }
    }
    return entries.sort((a, b) => a.key.localeCompare(b.key));
  }

  async presignPut(uri: string, options: PresignOptions = {}): Promise<string> {
    const { bucket, key } = parseMediaUri(uri);
    const expires = options.expiresInSec ?? 900;
    const sig = sha256Hex(`PUT:${bucket}/${key}:${expires}:${options.contentType ?? ''}`).slice(0, 32);
    return `${this.baseUrl}/${bucket}/${encodeS3Path(key)}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=${expires}&X-Amz-Signature=${sig}&wfdj_method=PUT`;
  }

  async presignGet(uri: string, options: PresignOptions = {}): Promise<string> {
    const { bucket, key } = parseMediaUri(uri);
    const expires = options.expiresInSec ?? 900;
    const sig = sha256Hex(`GET:${bucket}/${key}:${expires}`).slice(0, 32);
    return `${this.baseUrl}/${bucket}/${encodeS3Path(key)}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=${expires}&X-Amz-Signature=${sig}&wfdj_method=GET`;
  }

  /** Test helper to clear all objects. */
  clear(): void {
    this.store.clear();
  }
}

export interface CreateMediaStoreConfig {
  WFDJ_STUB?: boolean;
  R2_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
}

export function createMediaStore(cfg: CreateMediaStoreConfig): MediaStore {
  if (cfg.WFDJ_STUB) {
    return new MemoryMediaStore();
  }
  if (!cfg.R2_ACCOUNT_ID || !cfg.R2_ACCESS_KEY_ID || !cfg.R2_SECRET_ACCESS_KEY) {
    throw new Error(
      'R2 credentials (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY) are required when WFDJ_STUB is not enabled',
    );
  }
  return new R2MediaStore({
    accountId: cfg.R2_ACCOUNT_ID,
    accessKeyId: cfg.R2_ACCESS_KEY_ID,
    secretAccessKey: cfg.R2_SECRET_ACCESS_KEY,
  });
}
