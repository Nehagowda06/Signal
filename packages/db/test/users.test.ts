import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendAudit, ensureUser, getUser, withUserTx } from '../src';
import { createTestDatabase, type TestDatabase } from '../src/testing';

let db: TestDatabase;
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db.drop();
});

const count = async (sql: string): Promise<number> => Number((await db.admin.query<{ n: string }>(sql)).rows[0]?.n);

describe('ensureUser', () => {
  it('first login inserts user + exactly one audit row; repeat is no-op', async () => {
    const api = db.poolAs('api');
    const id = randomUUID();
    const a = await ensureUser(api, { userId: id, email: 'a@example.com', requestId: 'req-1' });
    await ensureUser(api, { userId: id, email: 'a@example.com' });
    expect(a).toMatchObject({ id, email: 'a@example.com' });
    expect(await count(`SELECT count(*) n FROM audit_log WHERE actor_user_id = '${id}' AND action = 'user.first_seen'`)).toBe(1);
    expect(await count(`SELECT count(*) n FROM users WHERE id = '${id}'`)).toBe(1);
  });

  it('email change updates row, no second first_seen', async () => {
    const api = db.poolAs('api');
    const id = randomUUID();
    await ensureUser(api, { userId: id, email: 'old@example.com' });
    const u = await ensureUser(api, { userId: id, email: 'new@example.com' });
    expect(u.email).toBe('new@example.com');
    expect(await count(`SELECT count(*) n FROM audit_log WHERE actor_user_id = '${id}'`)).toBe(1);
  });

  it('50 concurrent first logins → 1 user, 1 audit row, no errors', async () => {
    const api = db.poolAs('api');
    const id = randomUUID();
    const results = await Promise.all(Array.from({ length: 50 }, () => ensureUser(api, { userId: id, email: 'c@example.com' })));
    expect(new Set(results.map((r) => r.id))).toEqual(new Set([id]));
    expect(await count(`SELECT count(*) n FROM users WHERE id = '${id}'`)).toBe(1);
    expect(await count(`SELECT count(*) n FROM audit_log WHERE actor_user_id = '${id}'`)).toBe(1);
  });

  it('rejects non-uuid user id before touching DB', async () => {
    await expect(ensureUser(db.poolAs('api'), { userId: "x'; DROP TABLE users;--", email: null })).rejects.toThrow(/invalid user id/);
  });
});

describe('tenant isolation (RLS, api role)', () => {
  it('user A cannot read or update user B; unset ctx sees nothing', async () => {
    const api = db.poolAs('api');
    const [a, b] = [randomUUID(), randomUUID()];
    await ensureUser(api, { userId: a, email: 'a@example.com' });
    await ensureUser(api, { userId: b, email: 'b@example.com' });

    expect(await withUserTx(api, a, (tx) => getUser(tx, b))).toBeNull();
    expect((await withUserTx(api, a, (tx) => getUser(tx, a)))?.email).toBe('a@example.com');

    // Raw bypass attempt, below the repo layer: still RLS-blocked.
    const raw = await api.query('SELECT id FROM users'); // no app.user_id set at all
    expect(raw.rowCount).toBe(0);
    const upd = await withUserTx(api, a, (tx) => tx_query(tx, `UPDATE users SET email = 'x@evil.test' WHERE id = '${b}'`));
    expect(upd).toBe(0);
    expect((await db.admin.query<{ email: string }>(`SELECT email FROM users WHERE id = '${b}'`)).rows[0]?.email).toBe('b@example.com');
  });

  it('cannot insert a row for another user', async () => {
    const api = db.poolAs('api');
    const [a, b] = [randomUUID(), randomUUID()];
    await expect(
      withUserTx(api, a, (tx) => tx_query(tx, `INSERT INTO users (id) VALUES ('${b}')`)),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

// Test-only raw access to the tx client to simulate a buggy repo.
import { clientOf } from '../src/tx';
import type { UserTx } from '../src';
async function tx_query(tx: UserTx, sql: string): Promise<number> {
  return (await clientOf(tx).query(sql)).rowCount ?? 0;
}

describe('audit_log is append-only', () => {
  it('api: insert as self only; reads own rows only; no update/delete; owner blocked by trigger', async () => {
    const api = db.poolAs('api');
    const [a, b] = [randomUUID(), randomUUID()];
    await ensureUser(api, { userId: a, email: null });
    await expect(withUserTx(api, a, (tx) => tx_query(tx, `INSERT INTO audit_log (actor_user_id, action) VALUES ('${b}', 'user.first_seen')`))).rejects.toMatchObject({ code: '42501' });
    await expect(withUserTx(api, a, (tx) => appendAudit(tx, { action: 'user.first_seen' }))).resolves.toBeUndefined();
    // SELECT is granted for own audit read (migration audit_read): without a user ctx RLS yields nothing.
    expect((await api.query('SELECT * FROM audit_log')).rows).toEqual([]);
    await ensureUser(api, { userId: b, email: null }); // someone else's row exists
    const seen = await withUserTx(api, a, async (tx) => (await clientOf(tx).query<{ actor_user_id: string }>('SELECT DISTINCT actor_user_id FROM audit_log')).rows);
    expect(seen).toEqual([{ actor_user_id: a }]); // RLS alone (no WHERE) never shows another user's rows
    await expect(api.query('UPDATE audit_log SET action = $1', ['x.y'])).rejects.toMatchObject({ code: '42501' });
    await expect(api.query('DELETE FROM audit_log')).rejects.toMatchObject({ code: '42501' });
    // superuser too (trigger)
    await expect(db.admin.query("UPDATE audit_log SET action = 'x.y'")).rejects.toThrow(/append-only/);
    await expect(db.admin.query('DELETE FROM audit_log')).rejects.toThrow(/append-only/);
    await expect(db.admin.query('TRUNCATE audit_log')).rejects.toThrow(/append-only/);
  });

  it('CHECK rejects malformed action', async () => {
    await expect(db.admin.query("INSERT INTO audit_log (actor_user_id, action) VALUES (gen_random_uuid(), 'BAD ACTION')")).rejects.toMatchObject({ code: '23514' });
  });
});
