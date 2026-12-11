import { expectedMigrationNames, MIGRATIONS_TABLE } from './migrate';
import type { Pool } from './pool';

export type Readiness = { ok: true } | { ok: false; reason: 'db_unreachable' | 'migrations_behind'; error?: unknown };

/** /readyz: DB answers + every migration of this build applied. Errors returned (caller logs), not swallowed. */
export async function checkReady(pool: Pool): Promise<Readiness> {
  try {
    const res = await pool.query<{ name: string }>(`SELECT name FROM ${MIGRATIONS_TABLE}`);
    const applied = new Set(res.rows.map((r) => r.name));
    return expectedMigrationNames().every((n) => applied.has(n)) ? { ok: true } : { ok: false, reason: 'migrations_behind' };
  } catch (error) {
    // Missing table (42P01) = never migrated.
    const code = (error as { code?: unknown }).code;
    return { ok: false, reason: code === '42P01' ? 'migrations_behind' : 'db_unreachable', error };
  }
}
