import { afterEach, describe, expect, it } from 'vitest';
import { expectedMigrationNames } from '../src/migrate';

// Pure: no database. The build script (scripts/vercel-bundle.mjs) sets this constant when it bundles the code.
const KEY = '__SIGNAL_MIGRATION_NAMES__';
const g = globalThis as Record<string, unknown>;

describe('expectedMigrationNames', () => {
  afterEach(() => { Reflect.deleteProperty(g, KEY); });

  it('reads the migrations folder when nothing is embedded', () => {
    const names = expectedMigrationNames();
    expect(names.length).toBeGreaterThan(0);
    expect(names).toEqual([...names].sort());
    expect(names.every((n) => !n.endsWith('.sql'))).toBe(true);
  });

  it('uses the list embedded at build time, without touching the disk', () => {
    g[KEY] = ['1_a', '2_b'];
    expect(expectedMigrationNames()).toEqual(['1_a', '2_b']);
  });
});
