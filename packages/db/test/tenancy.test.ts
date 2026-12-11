import { randomUUID } from 'node:crypto';
import { generateApiKey, hashApiKey } from '@signal/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assertProjectAccess, authenticateApiKey, createApiKey, createProject, deleteProject, ensureUser, listApiKeys, listProjects, revokeApiKey, withUserTx,
  type Pool, type ProjectRecord, type UserTx,
} from '../src';
import { clientOf } from '../src/tx';
import { createTestDatabase, type TestDatabase } from '../src/testing';

let db: TestDatabase;
let api: Pool;
beforeAll(async () => {
  db = await createTestDatabase();
  api = db.poolAs('api');
});
afterAll(async () => {
  await db.drop();
});

const MAX = 3;
async function newUser(): Promise<string> {
  const id = randomUUID();
  await ensureUser(api, { userId: id, email: null });
  return id;
}
const mkProject = (u: string, name = 'p'): Promise<ProjectRecord> => withUserTx(api, u, (tx) => createProject(tx, { name, workflow: 'supabase', maxProjects: MAX }));
async function mkKey(u: string, p: ProjectRecord, env: 'test' | 'live' = 'test'): Promise<string> {
  const k = generateApiKey(env);
  await withUserTx(api, u, async (tx) => createApiKey(tx, { projectId: p.id, env, label: 'k', prefix: k.prefix, hash: await hashApiKey(k.raw) }));
  return k.raw;
}
const q = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await db.admin.query<T>(sql, params)).rows;
const inTx = <T>(u: string, fn: (tx: UserTx) => Promise<T>): Promise<T> => withUserTx(api, u, fn);

describe('projects', () => {
  it('creates project + exactly test & live atomically; listed; owner only', async () => {
    const [a, b] = [await newUser(), await newUser()];
    const p = await mkProject(a, 'Alpha');
    expect(p.environments.map((e) => e.kind).sort()).toEqual(['live', 'test']);
    expect((await inTx(a, (tx) => listProjects(tx, 50))).map((x) => x.id)).toEqual([p.id]);
    expect(await inTx(b, (tx) => listProjects(tx, 50))).toEqual([]);
  });

  it('assertProjectAccess: not owned / unknown / deleted → same not_found', async () => {
    const [a, b] = [await newUser(), await newUser()];
    const p = await mkProject(a);
    await expect(inTx(b, (tx) => assertProjectAccess(tx, p.id))).rejects.toMatchObject({ code: 'not_found' });
    await expect(inTx(a, (tx) => assertProjectAccess(tx, randomUUID()))).rejects.toMatchObject({ code: 'not_found' });
    await inTx(a, (tx) => deleteProject(tx, p.id));
    await expect(inTx(a, (tx) => assertProjectAccess(tx, p.id))).rejects.toMatchObject({ code: 'not_found' });
  });

  it('quota holds under 15 concurrent creates (limit 3)', async () => {
    const u = await newUser();
    const res = await Promise.allSettled(Array.from({ length: 15 }, () => mkProject(u)));
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(MAX);
    for (const r of res) if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 'limit_reached' });
    expect((await q<{ n: string }>('SELECT count(*) n FROM projects WHERE owner_id = $1', [u]))[0]?.n).toBe(String(MAX));
  });

  it('delete: hidden, keys revoked at once, audited, second delete not_found', async () => {
    const u = await newUser();
    const p = await mkProject(u);
    const raw = await mkKey(u, p);
    expect(await authenticateApiKey(api, raw)).not.toBeNull();
    await inTx(u, (tx) => deleteProject(tx, p.id, 'req-del'));
    expect(await authenticateApiKey(api, raw)).toBeNull();
    expect(await q('SELECT 1 FROM api_keys WHERE project_id = $1 AND revoked_at IS NULL', [p.id])).toHaveLength(0);
    expect(await q("SELECT 1 FROM audit_log WHERE project_id = $1 AND action = 'project.delete' AND actor_user_id = $2", [p.id, u])).toHaveLength(1);
    await expect(inTx(u, (tx) => deleteProject(tx, p.id))).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('RLS blocks cross-tenant even if repo layer is bypassed (raw SQL as role api)', () => {
  it('user A cannot see/modify/insert into B', async () => {
    const [a, b] = [await newUser(), await newUser()];
    const pb = await mkProject(b);
    await mkKey(b, pb);
    const envB = pb.environments[0]?.id ?? '';
    const raw = (tx: UserTx, sql: string, p: unknown[] = []): Promise<number | null> => clientOf(tx).query(sql, p).then((r) => r.rowCount);

    await inTx(a, async (tx) => {
      expect(await raw(tx, 'SELECT 1 FROM projects WHERE id = $1', [pb.id])).toBe(0);
      expect(await raw(tx, 'SELECT 1 FROM environments WHERE project_id = $1', [pb.id])).toBe(0);
      expect(await raw(tx, 'SELECT 1 FROM api_keys WHERE project_id = $1', [pb.id])).toBe(0);
      expect(await raw(tx, "UPDATE projects SET name = 'pwn' WHERE id = $1", [pb.id])).toBe(0);
      expect(await raw(tx, 'UPDATE api_keys SET revoked_at = now() WHERE project_id = $1', [pb.id])).toBe(0);
    });
    await expect(inTx(a, (tx) => raw(tx, "INSERT INTO projects (owner_id, name, workflow) VALUES ($1, 'x', 'custom')", [b]))).rejects.toMatchObject({ code: '42501' });
    await expect(inTx(a, (tx) => raw(tx, "INSERT INTO environments (project_id, kind) VALUES ($1, 'test')", [pb.id]))).rejects.toMatchObject({ code: '42501' });
    await expect(
      inTx(a, (tx) => raw(tx, 'INSERT INTO api_keys (project_id, environment_id, slot, label, prefix, key_hash, created_by) VALUES ($1,$2,1,$3,$4,$5,$6)', [pb.id, envB, 'l', 'sig_test_xxxx', Buffer.alloc(32, 1), a])),
    ).rejects.toMatchObject({ code: '42501' });
    expect((await q<{ name: string }>('SELECT name FROM projects WHERE id = $1', [pb.id]))[0]?.name).toBe('p');
  });

  it('no ctx at all → nothing visible; composite FK blocks project/env mixing', async () => {
    const [a, b] = [await newUser(), await newUser()];
    const [pa, pb] = [await mkProject(a), await mkProject(b)];
    for (const t of ['projects', 'environments', 'api_keys']) expect((await api.query(`SELECT 1 FROM ${t}`)).rowCount).toBe(0);
    await expect(
      db.admin.query('INSERT INTO api_keys (project_id, environment_id, slot, label, prefix, key_hash, created_by) VALUES ($1,$2,1,$3,$4,$5,$6)', [pa.id, pb.environments[0]?.id, 'l', 'sig_test_xxxx', Buffer.alloc(32, 2), a]),
    ).rejects.toMatchObject({ code: '23503' });
  });
});

describe('api keys', () => {
  it('create shows secret once; list exposes no secret/hash; audit rows', async () => {
    const u = await newUser();
    const p = await mkProject(u);
    const raw = await mkKey(u, p, 'live');
    const list = await inTx(u, (tx) => listApiKeys(tx, p.id, 'live'));
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(raw.slice(13));
    expect(Object.keys(list[0] ?? {}).sort()).toEqual(['createdAt', 'id', 'label', 'lastUsedAt', 'prefix', 'revokedAt']);
    expect(await inTx(u, (tx) => listApiKeys(tx, p.id, 'test'))).toEqual([]);
    expect((await q('SELECT 1 FROM audit_log WHERE project_id = $1 AND action = $2', [p.id, 'api_key.create']))).toHaveLength(1);
    // only the hash is stored
    expect(JSON.stringify(await q('SELECT * FROM api_keys WHERE project_id = $1', [p.id]))).not.toContain(raw.slice(13));
  });

  it('≤2 active per env: 10 concurrent creates → exactly 2; revoke frees a slot', async () => {
    const u = await newUser();
    const p = await mkProject(u);
    const res = await Promise.allSettled(Array.from({ length: 10 }, () => mkKey(u, p)));
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    for (const r of res) if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 'limit_reached' });
    const keys = await inTx(u, (tx) => listApiKeys(tx, p.id, 'test'));
    await inTx(u, (tx) => revokeApiKey(tx, p.id, keys[0]?.id ?? ''));
    await expect(mkKey(u, p)).resolves.toBeTypeOf('string');
    await expect(mkKey(u, p)).rejects.toMatchObject({ code: 'limit_reached' });
    // other env unaffected
    await expect(mkKey(u, p, 'live')).resolves.toBeTypeOf('string');
  });

  it('DB itself refuses a 3rd active key even if app lock is bypassed', async () => {
    const u = await newUser();
    const p = await mkProject(u);
    await mkKey(u, p);
    await mkKey(u, p);
    const envId = p.environments.find((e) => e.kind === 'test')?.id;
    await expect(
      db.admin.query('INSERT INTO api_keys (project_id, environment_id, slot, label, prefix, key_hash, created_by) VALUES ($1,$2,1,$3,$4,$5,$6)', [p.id, envId, 'l', 'sig_test_xxxx', Buffer.alloc(32, 3), u]),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('revoke: instant, idempotent, other project/user → not_found', async () => {
    const [a, b] = [await newUser(), await newUser()];
    const [pa, pb] = [await mkProject(a), await mkProject(b)];
    const raw = await mkKey(a, pa);
    const id = (await inTx(a, (tx) => listApiKeys(tx, pa.id, 'test')))[0]?.id ?? '';
    expect(await authenticateApiKey(api, raw)).toMatchObject({ projectId: pa.id, env: 'test' });
    await expect(inTx(b, (tx) => revokeApiKey(tx, pa.id, id))).rejects.toMatchObject({ code: 'not_found' });
    await expect(inTx(b, (tx) => revokeApiKey(tx, pb.id, id))).rejects.toMatchObject({ code: 'not_found' });
    expect(await authenticateApiKey(api, raw)).not.toBeNull();
    await inTx(a, (tx) => revokeApiKey(tx, pa.id, id, 'r1'));
    expect(await authenticateApiKey(api, raw)).toBeNull();
    await inTx(a, (tx) => revokeApiKey(tx, pa.id, id));
    expect(await q("SELECT 1 FROM audit_log WHERE target_id = $1 AND action = 'api_key.revoke'", [id])).toHaveLength(1);
  });
});

describe('authenticateApiKey (ingest identity)', () => {
  it('valid key → project+env from key row; unknown/malformed/revoked all null', async () => {
    const u = await newUser();
    const p = await mkProject(u);
    const [rawTest, rawLive] = [await mkKey(u, p, 'test'), await mkKey(u, p, 'live')];
    expect(await authenticateApiKey(api, rawTest)).toMatchObject({ projectId: p.id, env: 'test', environmentId: p.environments.find((e) => e.kind === 'test')?.id });
    expect(await authenticateApiKey(api, rawLive)).toMatchObject({ projectId: p.id, env: 'live' });
    expect(await authenticateApiKey(api, generateApiKey('test').raw)).toBeNull();
    for (const bad of ['', 'garbage', rawTest.slice(0, -1), `${rawTest}x`, rawTest.toUpperCase(), "sig_test_' OR 1=1 --"]) expect(await authenticateApiKey(api, bad)).toBeNull();
  });

  it('key string env must match its environment (defense in depth)', async () => {
    const u = await newUser();
    const p = await mkProject(u);
    const forged = generateApiKey('live'); // claims live …
    const testEnv = p.environments.find((e) => e.kind === 'test')?.id;
    await db.admin.query(
      'INSERT INTO api_keys (project_id, environment_id, slot, label, prefix, key_hash, created_by) VALUES ($1,$2,1,$3,$4,$5,$6)',
      [p.id, testEnv, 'forged', forged.prefix, Buffer.from(await hashApiKey(forged.raw)), u],
    ); // … but stored on the test env
    expect(await authenticateApiKey(api, forged.raw)).toBeNull();
  });

  it('last_used throttled to ≤1 write/min', async () => {
    const u = await newUser();
    const p = await mkProject(u);
    const raw = await mkKey(u, p);
    await authenticateApiKey(api, raw);
    const first = (await q<{ t: Date }>('SELECT last_used_at t FROM api_keys WHERE project_id = $1', [p.id]))[0]?.t;
    expect(first).toBeInstanceOf(Date);
    await authenticateApiKey(api, raw);
    expect((await q<{ t: Date }>('SELECT last_used_at t FROM api_keys WHERE project_id = $1', [p.id]))[0]?.t).toEqual(first);
    await db.admin.query("UPDATE api_keys SET last_used_at = now() - interval '2 minutes' WHERE project_id = $1", [p.id]);
    await authenticateApiKey(api, raw);
    const after = (await q<{ t: Date }>('SELECT last_used_at t FROM api_keys WHERE project_id = $1', [p.id]))[0]?.t;
    expect(after && first && after.getTime() >= first.getTime()).toBe(true);
  });

  it('key ctx sees only its own key row', async () => {
    const u = await newUser();
    const p = await mkProject(u);
    const [r1] = [await mkKey(u, p, 'test'), await mkKey(u, p, 'live')];
    const hex = Buffer.from(await hashApiKey(r1)).toString('hex');
    const c = await api.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.key_hash', $1, true)", [hex]);
      expect((await c.query('SELECT 1 FROM api_keys')).rowCount).toBe(1);
      expect((await c.query('SELECT 1 FROM projects')).rowCount).toBe(0);
      await c.query('ROLLBACK');
    } finally {
      c.release();
    }
  });
});
