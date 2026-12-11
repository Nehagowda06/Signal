import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PermanentError, TransientError, createLogger, systemClock } from '@signal/shared';
import { createTestDatabase, createTestTenant } from '@signal/db/testing';
import { createRunner, type JobHandler, type Runner } from '../src/runner';
import type { Env } from './helpers';

let env: Env;
let projectId: string;
beforeAll(async () => {
  const db = await createTestDatabase();
  env = { db, api: db.poolAs('api'), worker: db.poolAs('worker_core'), q: async (sql, p = []) => (await db.admin.query(sql, p)).rows as never };
  projectId = (await createTestTenant(env.api)).projectId;
});
afterAll(async () => {
  await env.db.drop();
});

const silent = createLogger({ level: 'silent', name: 'test' });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let n = 0;
const nextQueue = (): string => `rq_${String.fromCharCode(97 + Math.floor(n / 26) % 26)}${String.fromCharCode(97 + (n++ % 26))}`;

async function enqueue(queue: string, count = 1, maxAttempts = 3): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const r = await env.q<{ id: string }>(
      `INSERT INTO jobs (project_id, queue, payload, dedupe_key, run_after, created_at, max_attempts) VALUES ($1, $2, '{}', $3, now() - interval '1 second', now(), $4) RETURNING id`,
      [projectId, queue, randomUUID(), maxAttempts],
    );
    ids.push(r[0]?.id ?? '');
  }
  return ids;
}
const status = async (id: string) => (await env.q<{ status: string; attempts: number; last_error: string | null; leased_until: Date | null }>('SELECT status, attempts, last_error, leased_until FROM jobs WHERE id = $1', [id]))[0];

function mk(queue: string, handler: JobHandler, o: { concurrency?: number; leaseMs?: number; shutdownTimeoutMs?: number; workerId?: string } = {}): Runner {
  return createRunner({
    pool: env.worker, clock: systemClock, logger: silent, workerId: o.workerId ?? 'w', leaseMs: o.leaseMs ?? 30_000, pollIntervalMs: 20,
    shutdownTimeoutMs: o.shutdownTimeoutMs ?? 2000, backoff: { baseMs: 1, capMs: 5 }, random: () => 0,
    queues: { [queue]: { handler, concurrency: o.concurrency ?? 3 } },
  });
}
async function until(cond: () => Promise<boolean> | boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await sleep(10);
  }
  throw new Error('timeout waiting for condition');
}

describe('runner', () => {
  it('concurrency cap per queue is never exceeded; all jobs complete exactly once', async () => {
    const queue = nextQueue();
    const ids = await enqueue(queue, 12);
    let cur = 0, max = 0;
    const seen = new Map<string, number>();
    const r = mk(queue, async (job) => {
      cur++; max = Math.max(max, cur);
      seen.set(job.id, (seen.get(job.id) ?? 0) + 1);
      await sleep(30);
      cur--;
    }, { concurrency: 3 });
    r.start();
    await until(async () => (await Promise.all(ids.map(status))).every((s) => s?.status === 'done'));
    await r.stop();
    expect(max).toBe(3);
    expect([...seen.values()].every((c) => c === 1)).toBe(true);
    expect(seen.size).toBe(12);
  });

  it('two runners (competing consumers) → each job handled exactly once', async () => {
    const queue = nextQueue();
    const ids = await enqueue(queue, 30);
    const seen = new Map<string, string>();
    const dup: string[] = [];
    const h = (who: string): JobHandler => async (job) => {
      if (seen.has(job.id)) dup.push(job.id);
      seen.set(job.id, who);
      await sleep(5);
    };
    const [a, b] = [mk(queue, h('a'), { workerId: 'a' }), mk(queue, h('b'), { workerId: 'b' })];
    a.start(); b.start();
    await until(async () => (await Promise.all(ids.map(status))).every((s) => s?.status === 'done'));
    await Promise.all([a.stop(), b.stop()]);
    expect(dup).toEqual([]);
    expect(new Set(seen.values()).size).toBe(2);
  });

  it('PermanentError → dead at once; TransientError/unknown → retried until max_attempts then dead; last_error sanitized', async () => {
    const queue = nextQueue();
    const [perm] = await enqueue(queue, 1, 5);
    const r1 = mk(queue, () => Promise.reject(new PermanentError('invalid_request', { message: 'bad payload' })));
    r1.start();
    await until(async () => (await status(perm ?? ''))?.status === 'dead');
    await r1.stop();
    expect((await status(perm ?? ''))?.attempts).toBe(1);

    const q2 = nextQueue();
    const [flaky, bug] = await enqueue(q2, 2, 3);
    const secret = ['sk', 'live', 'CANARYCANARYCANARYCANARY'].join('_');
    const r2 = mk(q2, (job) => Promise.reject(job.id === flaky ? new TransientError('db_unavailable', { message: `down ${secret}` }) : new TypeError('undefined is not a function')));
    r2.start();
    await until(async () => (await status(flaky ?? ''))?.status === 'dead' && (await status(bug ?? ''))?.status === 'dead');
    await r2.stop();
    expect(await status(flaky ?? '')).toMatchObject({ attempts: 3 });
    expect((await status(flaky ?? ''))?.last_error).not.toContain(secret);
    expect((await status(bug ?? ''))?.last_error).toMatch(/TypeError/);
  });

  it('graceful shutdown: stops claiming, lets in-flight finish, leaves the rest pending', async () => {
    const queue = nextQueue();
    const ids = await enqueue(queue, 6);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const started: string[] = [];
    const r = mk(queue, async (job) => { started.push(job.id); await gate; }, { concurrency: 2 });
    await r.tick();
    await until(() => started.length === 2);
    const stopping = r.stop();
    await sleep(30);
    expect(r.inflight()).toBe(2); // still waiting for in-flight
    release();
    await stopping;
    expect(r.inflight()).toBe(0);
    expect(await r.tick()).toBe(0); // no claiming after stop
    const states = await Promise.all(ids.map(status));
    expect(states.filter((s) => s?.status === 'done')).toHaveLength(2);
    expect(states.filter((s) => s?.status === 'pending')).toHaveLength(4);
    expect(states.filter((s) => s?.status === 'pending').every((s) => s?.attempts === 0)).toBe(true);
  });

  it('shutdown timeout: stuck job gets its abort signal; job is NOT completed; lease expiry lets another runner take it', async () => {
    const queue = nextQueue();
    const [id] = await enqueue(queue, 1);
    let aborted = false;
    const r = mk(queue, async (_job, c) => {
      await new Promise<void>((res) => { c.signal.addEventListener('abort', () => { aborted = true; res(); }); });
    }, { shutdownTimeoutMs: 100, leaseMs: 400 });
    await r.tick();
    await sleep(20);
    await r.stop();
    expect(aborted).toBe(true);
    expect((await status(id ?? ''))?.status).toBe('leased'); // not completed, not failed
    await sleep(450);
    let handled = 0;
    const r2 = mk(queue, () => { handled++; return Promise.resolve(); });
    r2.start();
    await until(async () => (await status(id ?? ''))?.status === 'done');
    await r2.stop();
    expect(handled).toBe(1);
    expect((await status(id ?? ''))?.attempts).toBe(2);
  });

  it('long job: heartbeat extends the lease → a second runner cannot steal it; completes once', async () => {
    const queue = nextQueue();
    const [id] = await enqueue(queue, 1);
    let a = 0, b = 0;
    const slowRunner = mk(queue, async () => { a++; await sleep(1200); }, { leaseMs: 300, workerId: 'slow' });
    const thief = mk(queue, () => { b++; return Promise.resolve(); }, { leaseMs: 300, workerId: 'thief' });
    slowRunner.start();
    await until(() => a === 1);
    thief.start();
    await until(async () => (await status(id ?? ''))?.status === 'done', 8000);
    await Promise.all([slowRunner.stop(), thief.stop()]);
    expect(a).toBe(1);
    expect(b).toBe(0);
  });

  it('lease lost (reclaimed by someone else) → handler signal aborted, no complete/fail from the stale worker', async () => {
    const queue = nextQueue();
    const [id] = await enqueue(queue, 1);
    let aborted = false;
    const r = mk(queue, async (_job, c) => {
      await env.db.admin.query("UPDATE jobs SET leased_until = now() - interval '1 minute' WHERE id = $1", [id]);
      if (c.signal.aborted) { aborted = true; return; } // heartbeat may abort before we subscribe: no event then
      await new Promise<void>((res) => { c.signal.addEventListener('abort', () => { aborted = true; res(); }); });
    }, { leaseMs: 90 });
    await r.tick();
    await until(() => aborted);
    await sleep(50);
    expect((await status(id ?? ''))?.status).toBe('leased'); // stale worker did not touch it
    await r.stop();
  });

  it('handler that throws a non-Error value is handled (no crash)', async () => {
    const queue = nextQueue();
    const [id] = await enqueue(queue, 1, 1);
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- deliberately a non-Error rejection
    const r = mk(queue, () => Promise.reject('just a string'));
    r.start();
    await until(async () => (await status(id ?? ''))?.status === 'dead');
    await r.stop();
  });
});
