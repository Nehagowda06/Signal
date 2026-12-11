import pg from 'pg';

export type Pool = pg.Pool;

/** Bounded pool. onError required: idle-client errors must not crash the process nor be swallowed. */
export function createPool(opts: {
  connectionString: string;
  max: number;
  connectTimeoutMs: number;
  applicationName: string;
  onError: (err: Error) => void;
}): Pool {
  const pool = new pg.Pool({
    connectionString: opts.connectionString,
    max: opts.max,
    connectionTimeoutMillis: opts.connectTimeoutMs,
    application_name: opts.applicationName,
  });
  pool.on('error', opts.onError);
  return pool;
}
