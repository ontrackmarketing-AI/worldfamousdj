/**
 * Structured JSON logger with automatic recursive secret-key redaction
 * and RunPod `env` array stripping (WFDJ-PRD.md §12.1).
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_RANK: Readonly<Record<LogLevel, number>> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

/**
 * Matches any key containing sensitive credential terms (case-insensitive).
 */
export const SECRET_KEY_PATTERN =
  /token|secret|key|password|auth|credential|cookie|database_url/i;

const URL_CREDENTIAL_PATTERN = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^:\s/]+:)([^@\s/]+)(@)/g;

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  child(bindings: Record<string, unknown>): Logger;
}

export interface LoggerOptions {
  level?: LogLevel;
  stream?: (line: string) => void;
  redactValues?: readonly string[];
  bindings?: Record<string, unknown>;
}

function scrubString(input: string, redactValues: readonly string[]): string {
  let out = input.replace(URL_CREDENTIAL_PATTERN, '$1[REDACTED]$3');
  for (const secret of redactValues) {
    if (secret && secret.length >= 4 && out.includes(secret)) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

function redactRecursive(
  value: unknown,
  redactValues: readonly string[],
  seen: WeakSet<object>,
): unknown {
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') {
    return scrubString(value, redactValues);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Buffer.isBuffer(value)) {
    return `[Buffer:${value.length}B]`;
  }
  if (value instanceof Error) {
    const errObj: Record<string, unknown> = {
      name: value.name,
      message: scrubString(value.message, redactValues),
    };
    if (value.stack) {
      errObj.stack = scrubString(value.stack, redactValues);
    }
    const extra = value as unknown as Record<string, unknown>;
    if ('code' in extra && extra.code !== undefined) {
      errObj.code = extra.code;
    }
    return errObj;
  }
  if (typeof value !== 'object') {
    return String(value);
  }

  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactRecursive(item, redactValues, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    // Strip RunPod `env` arrays (or env maps) so pod secrets never reach journald.
    if (k === 'env' && (Array.isArray(v) || (typeof v === 'object' && v !== null))) {
      out[k] = '[STRIPPED_ENV]';
      continue;
    }
    if (SECRET_KEY_PATTERN.test(k)) {
      out[k] = '[REDACTED]';
      continue;
    }
    out[k] = redactRecursive(v, redactValues, seen);
  }
  return out;
}

/**
 * Recursively redact sensitive keys, RunPod `env` arrays, URL passwords,
 * and explicit secret values from any log payload.
 */
export function redactObject<T>(
  value: T,
  redactValues: readonly string[] = [],
): unknown {
  return redactRecursive(value, redactValues, new WeakSet<object>());
}

export function createLogger(service: string, options: LoggerOptions = {}): Logger {
  const minLevel: LogLevel = options.level ?? 'info';
  const minRank = LEVEL_RANK[minLevel];
  const writeLine =
    options.stream ??
    ((line: string) => {
      process.stdout.write(`${line}\n`);
    });
  const redactValues = options.redactValues ?? [];
  const baseBindings = options.bindings ?? {};

  function emit(level: LogLevel, msg: string, fields?: Record<string, unknown>): void {
    if (LEVEL_RANK[level] < minRank) return;

    const merged: Record<string, unknown> = {
      ts: new Date().toISOString(),
      level,
      service,
      msg: scrubString(msg, redactValues),
      ...baseBindings,
      ...(fields ?? {}),
    };
    const safe = redactRecursive(merged, redactValues, new WeakSet<object>());
    writeLine(JSON.stringify(safe));
  }

  return {
    debug: (msg, fields) => emit('debug', msg, fields),
    info: (msg, fields) => emit('info', msg, fields),
    warn: (msg, fields) => emit('warn', msg, fields),
    error: (msg, fields) => emit('error', msg, fields),
    child: (bindings) =>
      createLogger(service, {
        level: minLevel,
        stream: writeLine,
        redactValues,
        bindings: { ...baseBindings, ...bindings },
      }),
  };
}
