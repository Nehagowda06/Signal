// Next.js App Router + Stripe on Vercel, monitored by Signal. Copy the parts you need into your own route.
import { after } from 'next/server';
import { createMonitor } from '@signal-sdk/monitor';
import Stripe from 'stripe';
import { alreadyProcessed, applyPayment, flagPaymentFailed, markProcessed, syncSubscription } from '../../../../lib/store';

// waitUntil keeps the function alive after the response so the report is sent; Stripe does not wait for it.
const monitor = createMonitor({ getEnv: (name) => process.env[name], waitUntil: (promise) => after(promise) });

export const maxDuration = 30;

let envCheck: Promise<string[]> | undefined;

export const POST = monitor.webhook({ provider: 'stripe' }, async (ctx, req: Request): Promise<Response> => {
  // Tells Signal if a setting is missing (names only, never values). Checked once per instance.
  envCheck ??= monitor.requireEnv(['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET']);
  if ((await envCheck).length > 0) return new Response('not configured', { status: 500 });
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!); // here, not at the top: a missing key must not break the build

  const body = await req.text(); // raw body first, then verify
  let event: Stripe.Event;
  try {
    event = ctx.verify(() => stripe.webhooks.constructEvent(body, req.headers.get('stripe-signature')!, process.env.STRIPE_WEBHOOK_SECRET!));
  } catch {
    return new Response('invalid signature', { status: 400 }); // Signal has already recorded the rejection
  }
  if (alreadyProcessed(event.id)) {
    ctx.skippedDuplicate();
    return new Response('ok');
  }
  // ctx.step reports whether the write worked. Signal knows these step names. A throw answers 500, so Stripe retries.
  if (event.type === 'invoice.paid') {
    const invoice = event.data.object;
    await ctx.step('apply_payment', () => applyPayment(String(invoice.customer)));
  } else if (event.type === 'invoice.payment_failed') {
    const invoice = event.data.object;
    await ctx.step('flag_payment_failed', () => flagPaymentFailed(String(invoice.customer)));
  } else if (event.type.startsWith('customer.subscription.')) {
    const subscription = event.data.object as Stripe.Subscription;
    await ctx.step('sync_subscription', () => syncSubscription(String(subscription.customer), subscription.status));
  }
  markProcessed(event.id); // only after the write worked
  return new Response('ok');
});
