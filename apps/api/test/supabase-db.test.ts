import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createMonitor } from '../../../packages/sdk/src';
import { createTestIngest, type TestIngest } from './test-ingest';

// P2.3 ctx.db end to end: real SDK → real ingest API → stored steps. Only the step name, ok, rows and the error CODE are stored;
// the error text (message, details, hint) and row data never leave the handler.
const CANARY = /canary/i;
let ingest: TestIngest;
const realFetch = globalThis.fetch;
const sent: string[] = [];
beforeAll(async () => {
  ingest = await createTestIngest();
  globalThis.fetch = (input, init) => {
    if (typeof init?.body === 'string') sent.push(init.body);
    return realFetch(input, init);
  };
}, 120_000);
afterAll(async () => {
  globalThis.fetch = realFetch;
  await ingest.close();
});
beforeEach(() => { sent.length = 0; });

interface Step { name: string; ok: boolean; ms: number; rows?: number; code?: string }

describe('ctx.db → ingest', () => {
  it('error step, zero-row step and ok step are stored as sent; error text and row data are stored nowhere', async () => {
    const monitor = createMonitor({ apiKey: ingest.key, ingestUrl: ingest.apiUrl, delivery: 'await' });
    const rlsError = { message: 'new row violates row-level security policy for table "canary_table"', details: 'Key (email)=(canary@example.com) already exists.', hint: 'canary hint', code: '42501' };
    const handler = monitor.webhook({ provider: 'stripe' }, (ctx) => {
      ctx.db('upsert_customer', { data: [{ email: 'canary@example.com' }], error: null, count: null, status: 200 }, { expectRows: 1 });
      ctx.db('update_subscription', { data: null, error: rlsError, count: null, status: 403, statusText: 'Forbidden' });
      ctx.db('mark_invoice_paid', { data: [], error: null, count: null, status: 200 }, { expectRows: 1 });
      return 'ok';
    });
    expect(await handler()).toBe('ok');

    const [row] = await ingest.q<{ outcome: string; steps: Step[] }>('SELECT outcome, steps FROM deliveries WHERE project_id = $1', [ingest.projectId]);
    expect(row?.outcome).toBe('processed');
    expect(row?.steps).toEqual([
      { name: 'upsert_customer', ok: true, ms: 0, rows: 1 },
      { name: 'update_subscription', ok: false, ms: 0, code: 'db_error:42501' },
      { name: 'mark_invoice_paid', ok: false, ms: 0, rows: 0, code: 'db_zero_rows' },
    ]);
    expect(sent.join('')).not.toMatch(CANARY);
    expect(JSON.stringify(await ingest.q('SELECT * FROM deliveries', []))).not.toMatch(CANARY);
  });
});
