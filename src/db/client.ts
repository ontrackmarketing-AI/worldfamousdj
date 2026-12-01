import pg from 'pg';
import { config } from '../config.js';

const { Pool } = pg;

let pool: pg.Pool | null = null;

/** Lazy Neon/Postgres pool. Throws if DATABASE_URL missing. */
export function getPool(): pg.Pool {
  if (!config.DATABASE_URL) {
    throw new Error('DATABASE_URL is not set — copy .env.example to .env');
  }
  if (!pool) {
    pool = new Pool({ connectionString: config.DATABASE_URL, max: 5 });
  }
  return pool;
}

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<pg.QueryResult<T>> {
  return getPool().query<T>(text, params);
}
