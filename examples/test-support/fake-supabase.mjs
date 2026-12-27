// Stand-in for Supabase's REST address with the one function the example calls. Same answers as the SQL in
// examples/supabase-stripe/supabase/migrations/*_stripe_example.sql, which is tested against a real Postgres in apps/api/test/edge-example-stripe.test.ts.
import { createServer } from 'node:http';

export async function fakeSupabase(key) {
  const events = new Set();
  const subscriptions = new Map();
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const answer = (status, value) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
      if (req.headers.apikey !== key) return answer(401, { message: 'invalid key' });
      if (req.url !== '/rest/v1/rpc/apply_stripe_event') return answer(404, { code: 'PGRST202' });
      const row = JSON.parse(body);
      if (row.p_customer === 'cus_fail') return answer(500, { code: '57014' }); // nothing is written, as in a rolled-back transaction
      if (events.has(row.p_event_id)) return answer(200, 'duplicate');
      events.add(row.p_event_id);
      const current = subscriptions.get(row.p_customer);
      if (current && current.at > row.p_event_at) return answer(200, 'stale');
      subscriptions.set(row.p_customer, { status: row.p_status, at: row.p_event_at });
      return answer(200, 'applied');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, events, subscriptions, close: () => new Promise((resolve) => server.close(resolve)) };
}
