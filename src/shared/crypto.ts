/**
 * Cryptographic utilities:
 * - AES-256-GCM token vault (WFDJ-PRD.md §4.3 & §12.4 dual-key rotation)
 * - Deterministic SHA-256 hashing & experiment randomization (§11.3)
 * - Random session tokens (`VLLM_API_KEY`)
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';

const VERSION_BYTE = 0x01;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const MIN_CIPHERTEXT_LEN = 1 + IV_BYTES + TAG_BYTES;

function decodeAes256Key(keyBase64: string, label: string): Buffer {
  if (!keyBase64 || typeof keyBase64 !== 'string') {
    throw new Error(`${label} is required and must be a base64-encoded 32-byte key`);
  }
  const key = Buffer.from(keyBase64, 'base64');
  if (key.length !== KEY_BYTES) {
    throw new Error(
      `${label} must decode to exactly ${KEY_BYTES} bytes (got ${key.length})`,
    );
  }
  return key;
}

/**
 * Encrypts an OAuth token with AES-256-GCM.
 * Binary wire format: `0x01 || 12B random IV || ciphertext || 16B GCM auth tag`.
 * AAD is set to UTF-8 bytes of `provider` (e.g. 'soundcloud', 'tiktok').
 */
export function encryptToken(
  plaintext: string,
  provider: string,
  keyBase64: string,
): Buffer {
  if (!provider) {
    throw new Error('provider AAD must be a non-empty string');
  }
  const key = decodeAes256Key(keyBase64, 'WFDJ_TOKEN_ENC_KEY');
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(provider, 'utf8'));

  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return Buffer.concat([Buffer.from([VERSION_BYTE]), iv, encrypted, tag]);
}

function decryptWithKey(buf: Buffer, provider: string, key: Buffer): string {
  const iv = buf.subarray(1, 1 + IV_BYTES);
  const tag = buf.subarray(buf.length - TAG_BYTES);
  const ciphertext = buf.subarray(1 + IV_BYTES, buf.length - TAG_BYTES);

  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(provider, 'utf8'));
  decipher.setAuthTag(tag);

  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plain.toString('utf8');
}

/**
 * Decrypts a token encrypted by `encryptToken`.
 * Supports dual-key rotation (§12.4): if `keyBase64` fails GCM authentication and
 * `prevKeyBase64` is supplied, retries once with `prevKeyBase64`.
 */
export function decryptToken(
  buf: Buffer,
  provider: string,
  keyBase64: string,
  prevKeyBase64?: string,
): string {
  if (!provider) {
    throw new Error('provider AAD must be a non-empty string');
  }
  if (!Buffer.isBuffer(buf) || buf.length < MIN_CIPHERTEXT_LEN) {
    throw new Error(
      `Invalid encrypted token buffer: expected at least ${MIN_CIPHERTEXT_LEN} bytes`,
    );
  }
  if (buf[0] !== VERSION_BYTE) {
    throw new Error(
      `Unsupported encrypted token version byte: 0x${buf[0]!.toString(16).padStart(2, '0')}`,
    );
  }

  const primaryKey = decodeAes256Key(keyBase64, 'WFDJ_TOKEN_ENC_KEY');
  try {
    return decryptWithKey(buf, provider, primaryKey);
  } catch (primaryErr) {
    if (!prevKeyBase64) {
      throw new Error(
        `Token decryption failed for provider '${provider}': ${primaryErr instanceof Error ? primaryErr.message : String(primaryErr)}`,
      );
    }
    const prevKey = decodeAes256Key(prevKeyBase64, 'WFDJ_TOKEN_ENC_KEY_PREV');
    try {
      return decryptWithKey(buf, provider, prevKey);
    } catch (prevErr) {
      throw new Error(
        `Token decryption failed with both current and previous keys for provider '${provider}': ${prevErr instanceof Error ? prevErr.message : String(prevErr)}`,
      );
    }
  }
}

/**
 * Returns lowercase hex SHA-256 digest of a Buffer, Uint8Array, or UTF-8 string.
 */
export function sha256Hex(data: Buffer | Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Deterministic experiment randomization per WFDJ-PRD.md §11.3:
 * `u = uint32_be(sha256(input)[byteOffset : byteOffset+4]) / 2^32` in `[0, 1)`.
 * Pass `byteOffset = 4` for tie-breaking using the next 4 bytes of the digest.
 */
export function sha256Uint32Fraction(input: string, byteOffset = 0): number {
  if (!Number.isInteger(byteOffset) || byteOffset < 0 || byteOffset > 28) {
    throw new Error(`byteOffset must be an integer in [0, 28], got ${byteOffset}`);
  }
  const digest = createHash('sha256').update(input, 'utf8').digest();
  const u32 = digest.readUInt32BE(byteOffset);
  return u32 / 0x100000000;
}

/**
 * Generates a cryptographically strong random lowercase hex token
 * (default 32 random bytes = 64 hex chars), e.g., for per-session `VLLM_API_KEY`.
 */
export function randomHexToken(byteLength = 32): string {
  if (!Number.isInteger(byteLength) || byteLength < 1) {
    throw new Error(`byteLength must be a positive integer, got ${byteLength}`);
  }
  return randomBytes(byteLength).toString('hex');
}
