import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PermanentError, TransientError } from '@signal/shared';
import {
  backoffDelayMs, claimJobs, completeJob, errorSummary, extendLease, failJob, listDeadJobs, reclaimExpired, releaseJob, replayJob,
  type ClaimedJob, type Pool,
} from '../src';
import { createTestDatabase, createTestTenant, type TestDatabase } from '../src/testing';

let db: TestDatabase;
let worker: Pool;
let api: Pool;
let projectId: string;
beforeAll(async () => {
  db = await createTestDatabase();
  worker = db.poolAs('worker_core');
  api = db.poolAs('api');
  projectId = (await createTestTenant(api)).projectId;
});
afterAll(async () => {
  await db.drop();
});

const T0 = new Date('2026-12-10T12:00:00.000Z');
const at = (ms: number): Date => new Date(T0.getTime() + ms);
const BACKOFF = { baseMs: 1000, capMs: 60_000, random: () => 0.5 };
const q = async <R extends Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<R[]> => (await db.admin.query<R>(sql, p)).rows;

let seq = 0;
async function enqueue(o: { queue?: string; runAfter?: Date; maxAttempts?: number; dedupe?: string } = {}): Promise<string> {
  const r = await q<{ id: string }>(
    `INSERT INTO jobs (project_id, queue, payload, dedupe_key, run_after, created_at, max_attempts)
     VALUES ($1, $2, '{}', $3, $4, $4, $5) RETURNING id`,
    [projectId, o.queue ?? 'testq', o.dedupe ?? `k${String(++seq)}-${randomUUID()}`, (o.runAfter ?? T0).toISOString(), o.maxAttempts ?? 5],
  );
  return r[0]?.id ?? '';
}
const row = async (id: string) => (await q<{ status: string; attempts: number; run_after: Date; dead_at: Date | null; last_error: string | null; lease_id: string | null; leased_until: Date | null }>('SELECT * FROM jobs WHERE id = $1', [id]))[0];
const claim = (queue: string, limit: number, now: Date, leaseMs = 30_000) => claimJobs(worker, { queue, limit, leaseMs, workerId: 'w1', now });

describe('claim', () => {
  it('parallel claimers: every job claimed exactly once (SKIP LOCKED)', async () => {
    const queue = 'par';
    const ids = await Promise.all(Array.from({ length: 40 }, () => enqueue({ queue })));
    const batches = await Promise.all(Array.from({ length: 8 }, () => claim(queue, 10, T0)));
    const got = batches.flat().map((j) => j.id);
    expect(got).toHaveLength(40);
    expect(new Set(got).size).toBe(40);
    expect([...got].sort()).toEqual([...ids].sort());
    expect(new Set(batches.flat().map((j) => j.leaseId)).size).toBe(40);
    expect(batches.flat().every((j) => j.attempts === 1)).toBe(true);
  });

  it('respects run_after (boundary inclusive) and queue', async () => {
    const queue = 'ra';
    const later = await enqueue({ queue, runAfter: at(1000) });
    const other = await enqueue({ queue: 'ra_other' });
    expect(await claim(queue, 5, at(999))).toHaveLength(0);
    const got = await claim(queue, 5, at(1000));
    expect(got.map((j) => j.id)).toEqual([later]);
    expect((await row(other))?.status).toBe('pending');
  });

  it('limit 0 / respects limit, oldest run_after first', async () => {
    const queue = 'lim';
    const a = await enqueue({ queue, runAfter: at(-2000) });
    const b = await enqueue({ queue, runAfter: at(-1000) });
    await enqueue({ queue, runAfter: at(0) });
    expect(await claim(queue, 0, T0)).toEqual([]);
    expect((await claim(queue, 2, T0)).map((j) => j.id)).toEqual([a, b]);
  });
});

describe('lease, fencing, reclaim', () => {
  it('expired lease → reclaimed → re-claimed; stale lease cannot complete/fail/extend', async () => {
    const queue = 'lease';
    const id = await enqueue({ queue });
    const [stale] = await claim(queue, 1, T0, 10_000);
    expect(stale?.id).toBe(id);
    // not expired yet → nothing to reclaim
    expect(await reclaimExpired(worker, { queue, limit: 10, now: at(9_999) })).toEqual({ requeued: 0, dead: 0 });
    expect(await reclaimExpired(worker, { queue, limit: 10, now: at(10_001) })).toEqual({ requeued: 1, dead: 0 });
    expect((await row(id))?.last_error).toMatch(/lease expired/);
    const [fresh] = await claim(queue, 1, at(10_002), 10_000);
    expect(fresh?.attempts).toBe(2);
    if (!stale || !fresh) throw new Error('claims missing');
    expect(await completeJob(worker, stale, at(10_003))).toBe(false);
    expect(await extendLease(worker, stale, { leaseMs: 1000, now: at(10_003) })).toBe(false);
    expect(await failJob(worker, stale, { now: at(10_003), permanent: false, error: new Error('x'), backoff: BACKOFF })).toBe('lease_lost');
    expect((await row(id))?.status).toBe('leased');
    expect(await completeJob(worker, fresh, at(10_004))).toBe(true);
    expect(await completeJob(worker, fresh, at(10_005))).toBe(false); // second complete: no-op
    expect((await row(id))?.status).toBe('done');
  });

  it('poison job: lease keeps expiring → dead after max_attempts', async () => {
    const queue = 'poison';
    const id = await enqueue({ queue, maxAttempts: 2 });
    await claim(queue, 1, T0, 1000);
    expect((await reclaimExpired(worker, { queue, limit: 10, now: at(2000) })).requeued).toBe(1);
    await claim(queue, 1, at(2001), 1000);
    expect(await reclaimExpired(worker, { queue, limit: 10, now: at(4000) })).toEqual({ requeued: 0, dead: 1 });
    const r = await row(id);
    expect(r?.status).toBe('dead');
    expect(r?.dead_at).not.toBeNull();
  });

  it('extendLease pushes expiry; too late → false', async () => {
    const queue = 'ext';
    await enqueue({ queue });
    const [j] = await claim(queue, 1, T0, 1000);
    if (!j) throw new Error('no job');
    expect(await extendLease(worker, j, { leaseMs: 5000, now: at(500) })).toBe(true);
    expect((await reclaimExpired(worker, { queue, limit: 10, now: at(3000) })).requeued).toBe(0);
    expect(await extendLease(worker, j, { leaseMs: 5000, now: at(6000) })).toBe(false);
  });

  it('release hands back without burning an attempt', async () => {
    const queue = 'rel';
    const id = await enqueue({ queue });
    const [j] = await claim(queue, 1, T0);
    if (!j) throw new Error('no job');
    expect(await releaseJob(worker, j, at(1))).toBe(true);
    expect(await row(id)).toMatchObject({ status: 'pending', attempts: 0 });
    expect(await releaseJob(worker, j, at(2))).toBe(false);
  });
});

describe('failure handling', () => {
  it('transient: backoff (full jitter, injected random) then dead at max_attempts; last_error sanitized', async () => {
    const queue = 'fail';
    const id = await enqueue({ queue, maxAttempts: 2 });
    const secret = ['sk', 'live', 'CANARYCANARYCANARYCANARY'].join('_');
    const [j1] = await claim(queue, 1, T0);
    if (!j1) throw new Error('no job');
    const err = new TransientError('db_unavailable', { message: `boom ${secret}\r\nInjected: header postgres://u:pw@host/db` });
    expect(await failJob(worker, j1, { now: T0, permanent: false, error: err, backoff: BACKOFF })).toBe('retry');
    const r1 = await row(id);
    expect(r1?.status).toBe('pending');
    expect(r1?.run_after.getTime()).toBe(T0.getTime() + 500); // random 0.5 × min(60s, 1s×2^0)
    expect(r1?.last_error).not.toContain(secret);
    expect(r1?.last_error).not.toMatch(/[\r\n]|postgres:\/\//);
    expect(await claim(queue, 1, at(499))).toHaveLength(0);
    const [j2] = await claim(queue, 1, at(500));
    if (!j2) throw new Error('no job');
    expect(await failJob(worker, j2, { now: at(500), permanent: false, error: new Error('again'), backoff: BACKOFF })).toBe('dead');
    expect(await row(id)).toMatchObject({ status: 'dead', attempts: 2 });
    expect((await row(id))?.dead_at?.getTime()).toBe(at(500).getTime());
  });

  it('permanent error dead-letters on first failure', async () => {
    const queue = 'perm';
    const id = await enqueue({ queue });
    const [j] = await claim(queue, 1, T0);
    if (!j) throw new Error('no job');
    expect(await failJob(worker, j, { now: T0, permanent: true, error: new PermanentError('invalid_request'), backoff: BACKOFF })).toBe('dead');
    expect((await row(id))?.status).toBe('dead');
  });

  it('backoff: full jitter within [0, min(cap, base×2^(n-1))], capped, deterministic with injected random', () => {
    const o = { baseMs: 1000, capMs: 8000 };
    expect(backoffDelayMs(1, { ...o, random: () => 0 })).toBe(0);
    expect(backoffDelayMs(1, { ...o, random: () => 0.999999 })).toBeLessThan(1000);
    expect(backoffDelayMs(3, { ...o, random: () => 0.999999 })).toBeLessThan(4000);
    expect(backoffDelayMs(3, { ...o, random: () => 0.999999 })).toBeGreaterThanOrEqual(3990);
    expect(backoffDelayMs(50, { ...o, random: () => 0.999999 })).toBeLessThan(8000); // capped, no overflow
    for (let i = 0; i < 200; i++) {
      const d = backoffDelayMs(4, { ...o, random: Math.random });
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThan(8000);
    }
  });

  it('error summary is bounded + scrubbed; non-Error values handled', () => {
    expect(errorSummary('weird').length).toBeLessThanOrEqual(500);
    expect(errorSummary(new Error('x'.repeat(5000))).length).toBeLessThanOrEqual(500);
    expect(errorSummary({ a: 1 })).toBe('object');
  });

  it('a newer pending job with the same dedupe_key supersedes a failing leased one (no unique violation)', async () => {
    const queue = 'sup';
    const dedupe = `same-${randomUUID()}`;
    const first = await enqueue({ queue, dedupe });
    const [j] = await claim(queue, 1, T0);
    if (!j) throw new Error('no job');
    const second = await enqueue({ queue, dedupe }); // allowed: first is no longer pending
    expect(await failJob(worker, j, { now: T0, permanent: false, error: new Error('x'), backoff: BACKOFF })).toBe('superseded');
    expect((await row(first))?.status).toBe('done');
    expect((await row(second))?.status).toBe('pending');
  });
});

describe('dead-letter list + replay', () => {
  it('lists dead jobs with keyset paging; replay → pending w/ fresh attempts; guards', async () => {
    const queue = 'dl';
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const id = await enqueue({ queue, maxAttempts: 1 });
      ids.push(id);
      const [j] = await claim(queue, 1, at(i));
      if (!j) throw new Error('no job');
      await failJob(worker, j, { now: at(i * 10), permanent: false, error: new Error(`e${String(i)}`), backoff: BACKOFF });
    }
    const p1 = await listDeadJobs(worker, { limit: 3 });
    const mine1 = p1.filter((x) => x.queue === queue);
    expect(p1.length).toBeLessThanOrEqual(3);
    const all: typeof p1 = [];
    for (let after: { deadAt: Date; id: string } | undefined; ;) {
      const page = await listDeadJobs(worker, { limit: 2, ...(after ? { after } : {}) });
      all.push(...page);
      const last = page.at(-1);
      if (page.length < 2 || !last) break;
      after = { deadAt: last.deadAt, id: last.id };
    }
    expect(all.filter((x) => x.queue === queue).map((x) => x.id).sort()).toEqual([...ids].sort());
    expect(new Set(all.map((x) => x.id)).size).toBe(all.length); // no dup across pages
    expect(mine1.length).toBeGreaterThanOrEqual(0);

    const target = ids[0] ?? '';
    expect(await replayJob(worker, target, at(1000))).toBe('replayed');
    expect(await row(target)).toMatchObject({ status: 'pending', attempts: 0, dead_at: null });
    expect(await replayJob(worker, target, at(1001))).toBe('not_dead');
    expect(await replayJob(worker, randomUUID(), at(1001))).toBe('not_dead');
  });

  it('replay with the same dedupe_key already pending → already_pending (no dup)', async () => {
    const queue = 'dl_two';
    const dedupe = `d-${randomUUID()}`;
    const dead = await enqueue({ queue, dedupe, maxAttempts: 1 });
    const [j] = await claim(queue, 1, T0);
    if (!j) throw new Error('no job');
    await failJob(worker, j, { now: T0, permanent: true, error: new Error('x'), backoff: BACKOFF });
    await enqueue({ queue, dedupe });
    expect(await replayJob(worker, dead, at(5))).toBe('already_pending');
    expect((await row(dead))?.status).toBe('dead');
  });
});

describe('privileges', () => {
  it('api role cannot claim/modify/read job payloads; worker cannot delete', async () => {
    const id = await enqueue({ queue: 'priv' });
    await expect(api.query('UPDATE jobs SET status = $1 WHERE id = $2', ['done', id])).rejects.toThrow(/permission denied/);
    await expect(api.query('SELECT payload FROM jobs')).rejects.toThrow(/permission denied/);
    await expect(worker.query('DELETE FROM jobs WHERE id = $1', [id])).rejects.toThrow(/permission denied/);
    await expect(worker.query('UPDATE jobs SET payload = $1 WHERE id = $2', ['{}', id])).rejects.toThrow(/permission denied/);
  });

  it('constraints: leased needs lease; dead needs timestamp; last_error ≤500', async () => {
    const id = await enqueue({ queue: 'cons' });
    await expect(db.admin.query("UPDATE jobs SET status = 'leased' WHERE id = $1", [id])).rejects.toThrow(/jobs_leased_has_lease/);
    await expect(db.admin.query("UPDATE jobs SET status = 'dead' WHERE id = $1", [id])).rejects.toThrow(/jobs_dead_has_ts/);
    await expect(db.admin.query('UPDATE jobs SET last_error = $2 WHERE id = $1', [id, 'x'.repeat(501)])).rejects.toThrow(/jobs_last_error_len/);
  });
});

export type { ClaimedJob };
