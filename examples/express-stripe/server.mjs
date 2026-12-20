// Express + Stripe, monitored by Signal. Copy the parts you need into your own server.
import express from 'express';
import Stripe from 'stripe';
import { createMonitor } from '@signal-sdk/monitor';
import { alreadyProcessed, applyPayment, flagPaymentFailed, markProcessed, syncSubscription } from './store.mjs';

const monitor = createMonitor({ getEnv: (name) => process.env[name] });
// Tells Signal if a setting is missing (names only, never values). Keep it above the lines that use them.
const missing = await monitor.requireEnv(['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET']);
if (missing.length > 0) {
  console.error(`Missing settings: ${missing.join(', ')}`);
  process.exit(1);
}
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

const handle = monitor.webhook({ provider: 'stripe' }, async (ctx, rawBody, signature) => {
  let event;
  try {
    event = ctx.verify(() => stripe.webhooks.constructEvent(rawBody, signature, process.env.STRIPE_WEBHOOK_SECRET));
  } catch {
    return { status: 400 }; // wrong or missing signature: Signal has already recorded the rejection
  }
  if (alreadyProcessed(event.id)) {
    ctx.skippedDuplicate();
    return { status: 200 };
  }
  // ctx.step reports whether the write worked. Signal knows these step names.
  if (event.type === 'invoice.paid') await ctx.step('apply_payment', () => applyPayment(event.data.object));
  else if (event.type === 'invoice.payment_failed') await ctx.step('flag_payment_failed', () => flagPaymentFailed(event.data.object));
  else if (event.type.startsWith('customer.subscription.')) await ctx.step('sync_subscription', () => syncSubscription(event.data.object));
  markProcessed(event.id); // only after the write worked, so a failed delivery is tried again
  return { status: 200 };
});

const app = express();

// Register BEFORE any express.json(): the signature is checked against the raw body.
app.post('/webhooks/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
  try {
    const { status } = await handle(req.body, req.headers['stripe-signature']);
    res.sendStatus(status);
  } catch (error) {
    console.error(`webhook failed: ${error.name}`);
    res.sendStatus(500); // Stripe sends the event again
  }
});

app.get('/healthz', (_req, res) => res.send('ok'));

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => console.log(`listening on ${port}`));
