import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));
export const MIGRATIONS_TABLE = 'pgmigrations';

/** Set at build time when the code is bundled into one file (scripts/vercel-bundle.mjs): the folder is not there then. */
declare const __SIGNAL_MIGRATION_NAMES__: string[] | undefined;

/** Names (no extension) of all migrations that define head, in order. */
export function expectedMigrationNames(): string[] {
  if (typeof __SIGNAL_MIGRATION_NAMES__ !== 'undefined') return __SIGNAL_MIGRATION_NAMES__;
  return readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).map((f) => f.slice(0, -4)).sort();
}

/** Up only. Idempotent: applied migrations skipped; advisory lock (wait) serializes concurrent runners. count = max migrations to apply. */
export async function runMigrations(databaseUrl: string, opts: { count?: number; log?: (msg: string) => void } = {}): Promise<void> {
  await runner({
    databaseUrl,
    dir: MIGRATIONS_DIR,
    migrationsTable: MIGRATIONS_TABLE,
    direction: 'up',
    advisoryLockMode: 'wait',
    log: opts.log ?? (() => undefined),
    ...(opts.count === undefined ? {} : { count: opts.count }),
  });
}
