// The same deliveries for every example server: what the app answers, and what Signal is told.
import assert from 'node:assert/strict';

const CANARY = 'canary-private-customer@example.test';

const event = (type, id, extra = {}) => JSON.stringify({
  id, object: 'event', type, livemode: false, created: Math.floor(Date.now() / 1000), api_version: '2026-01-01',
  data: { object: { id: `obj_${id}`, object: type.split('.')[0], customer: 'cus_1', customer_email: CANARY, ...extra } },
});

export async function runScenarios({ t, stripe, signal, settings, endpoint }) {
  const send = (payload, secret = settings.STRIPE_WEBHOOK_SECRET) => fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': stripe.webhooks.generateTestHeaderString({ payload, secret }) },
    body: payload,
  });
  const finishes = () => signal.ofKind('finish');
  const after = async (count) => { await signal.until(() => finishes().length >= count); return finishes()[count - 1]; };

  await t.test('a paid invoice is applied and reported with its event id and step', async () => {
    assert.equal((await send(event('invoice.paid', 'evt_paid'))).status, 200);
    const finish = await after(1);
    assert.equal(finish.outcome, 'processed');
    assert.equal(finish.signature, 'valid');
    assert.deepEqual(finish.steps.map((s) => [s.name, s.ok]), [['apply_payment', true]]);
    const [verified] = signal.ofKind('verified');
    assert.deepEqual([verified.event_id, verified.event_type, verified.livemode], ['evt_paid', 'invoice.paid', false]);
  });

  await t.test('the same event again is skipped as a duplicate', async () => {
    assert.equal((await send(event('invoice.paid', 'evt_paid'))).status, 200);
    assert.equal((await after(2)).outcome, 'skipped_duplicate');
  });

  await t.test('a failed database write answers 500 and is reported as failed', async () => {
    assert.equal((await send(event('invoice.paid', 'evt_fail', { customer: 'cus_fail' }))).status, 500);
    const finish = await after(3);
    assert.equal(finish.outcome, 'failed');
    assert.deepEqual(finish.steps.map((s) => [s.name, s.ok]), [['apply_payment', false]]);
  });

  await t.test('a wrong signature answers 400 and is reported as rejected, with no event', async () => {
    assert.equal((await send(event('invoice.paid', 'evt_forged'), `whsec_${'z'.repeat(32)}`)).status, 400);
    await signal.until(() => signal.ofKind('reject').length === 1);
    assert.equal(signal.ofKind('verified').some((v) => v.event_id === 'evt_forged'), false);
  });

  await t.test('nothing private leaves the app, and the key goes only in the header', () => {
    const sent = signal.raw.join('\n');
    for (const secret of [CANARY, settings.STRIPE_SECRET_KEY, settings.STRIPE_WEBHOOK_SECRET, settings.SIGNAL_API_KEY]) {
      assert.equal(sent.includes(secret), false);
    }
    assert.deepEqual([...signal.auth], [`Bearer ${settings.SIGNAL_API_KEY}`]);
  });
}
