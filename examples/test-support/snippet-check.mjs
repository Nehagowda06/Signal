// The code the dashboard tells people to paste, run for real: one signed event in, one report out.
import assert from 'node:assert/strict';

export async function checkSnippet({ stripe, signal, settings, endpoint }) {
  const before = signal.ofKind('finish').length;
  const payload = JSON.stringify({
    id: 'evt_snippet', object: 'event', type: 'customer.subscription.updated', livemode: false,
    created: Math.floor(Date.now() / 1000), api_version: '2026-01-01', data: { object: { id: 'sub_1', object: 'subscription' } },
  });
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'stripe-signature': stripe.webhooks.generateTestHeaderString({ payload, secret: settings.STRIPE_WEBHOOK_SECRET }),
    },
    body: payload,
  });
  assert.equal(res.status, 200);
  await signal.until(() => signal.ofKind('finish').length > before);
  const finish = signal.ofKind('finish').at(-1);
  assert.equal(finish.outcome, 'processed');
  assert.equal(finish.signature, 'valid');
  assert.deepEqual(finish.steps.map((s) => [s.name, s.ok]), [['sync_subscription', true]]);
  assert.equal(signal.ofKind('verified').at(-1).event_id, 'evt_snippet');
  assert.deepEqual(signal.ofKind('config').at(-1).missing, []);
}
