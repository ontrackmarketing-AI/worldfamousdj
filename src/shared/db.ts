/**
 * Postgres / Neon pool management with idle-disconnect resilience,
 * explicit transactions, graceful shutdown, and WFDJ_STUB support.
 *
 * Rule: NEVER hold a Postgres transaction open across external HTTP calls.
 */

import { EventEmitter } from 'node:events';
import pg from 'pg';
import type { Logger } from './logger.js';

const { Pool } = pg;

/**
 * Minimal query interface satisfied by `pg.Pool`, `pg.PoolClient`, and test stubs.
 */
export interface Queryable {
  query<T extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<pg.QueryResult<T>>;
}

export interface DbPoolOptions {
  max?: number;
  idleTimeoutMillis?: number;
  connectionTimeoutMillis?: number;
  applicationName?: string;
  stub?: boolean;
}

export type StubQueryHandler = (
  text: string,
  values?: unknown[],
) => Promise<Partial<pg.QueryResult<pg.QueryResultRow>>> | Partial<pg.QueryResult<pg.QueryResultRow>>;

/**
 * Deterministic offline stub pool for `WFDJ_STUB=1` and unit tests (zero network I/O).
 */
export function createStubDbPool(handler?: StubQueryHandler): pg.Pool {
  const emitter = new EventEmitter();
  let ended = false;

  const execQuery = async <T extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<pg.QueryResult<T>> => {
    if (ended) {
      throw new Error('Cannot execute query on a closed stub DbPool');
    }
    if (handler) {
      const res = await handler(text, values);
      const rows = (res.rows ?? []) as T[];
      return {
        command: res.command ?? 'SELECT',
        rowCount: res.rowCount ?? rows.length,
        oid: res.oid ?? 0,
        fields: res.fields ?? [],
        rows,
      };
    }
    return {
      command: 'SELECT',
      rowCount: 0,
      oid: 0,
      fields: [],
      rows: [],
    };
  };

  const stubClient = {
    query: execQuery,
    release: () => undefined,
  } as unknown as pg.PoolClient;

  const stubPool = Object.assign(emitter, {
    query: execQuery,
    connect: async () => {
      if (ended) {
        throw new Error('Cannot connect on a closed stub DbPool');
      }
      return stubClient;
    },
    end: async () => {
      ended = true;
    },
    totalCount: 0,
    idleCount: 0,
    waitingCount: 0,
    ended: false,
  });

  Object.defineProperty(stubPool, 'ended', {
    get: () => ended,
  });

  return stubPool as unknown as pg.Pool;
}

/**
 * Creates a `pg.Pool` with `pool.on('error', ...)` attached so Neon idle
 * disconnects never terminate the process with an unhandled EventEmitter error.
 *
 * If `options.stub` is true or `connectionString` starts with `stub://`,
 * returns an offline `createStubDbPool()` instance.
 */
export function createDbPool(
  connectionString: string,
  logger: Logger,
  options: DbPoolOptions = {},
): pg.Pool {
  if (options.stub || connectionString.startsWith('stub://')) {
    const stub = createStubDbPool();
    stub.on('error', (err) => {
      logger.error('pg_pool_idle_error', { err });
    });
    return stub;
  }

  const pool = new Pool({
    connectionString,
    max: options.max ?? 10,
    idleTimeoutMillis: options.idleTimeoutMillis ?? 30_000,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 10_000,
    application_name: options.applicationName,
  });

  pool.on('error', (err) => {
    logger.error('pg_pool_idle_error', {
      err,
      totalCount: pool.totalCount,
      idleCount: pool.idleCount,
      waitingCount: pool.waitingCount,
    });
  });

  return pool;
}

/**
 * Runs `fn` inside a single Postgres transaction (`BEGIN` ... `COMMIT` / `ROLLBACK`).
 * Always releases the client back to the pool.
 */
export async function withTransaction<T>(
  pool: pg.Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback errors if the underlying connection already broke.
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Gracefully drains and closes a `pg.Pool`.
 */
export async function closePool(pool: pg.Pool, logger?: Logger): Promise<void> {
  try {
    await pool.end();
  } catch (err) {
    if (logger) {
      logger.warn('pg_pool_close_error', { err });
    }
  }
}
