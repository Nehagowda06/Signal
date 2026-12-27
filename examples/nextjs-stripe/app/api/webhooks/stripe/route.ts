// Next.js App Router + Stripe on Vercel, monitored by Signal. Copy the parts you need into your own route.
import { after } from 'next/server';
import { createMonitor } from '@signal-sdk/monitor';
import Stripe from 'stripe';
import { applyStripeEvent } from '../../../../lib/store';

// waitUntil keeps the function alive after the response so the report is sent; Stripe does not wait for it.
const monitor = createMonitor({ getEnv: (name) => process.env[name], waitUntil: (promise) => after(promise) });

export const maxDuration = 30;

/** What each event does. `step` names are the ones Signal's required-step rules know: keep them. */
const CHANGES: Record<string, { step: string; status: string }> = {
  'checkout.session.completed': { step: 'apply_payment', status: 'active' },
  'invoice.paid': { step: 'apply_payment', status: 'active' },
  'invoice.payment_failed': { step: 'flag_payment_failed', status: 'past_due' },
  'customer.subscription.created': { step: 'sync_subscription', status: 'active' },
  'customer.subscription.updated': { step: 'sync_subscription', status: 'active' },
  'customer.subscription.deleted': { step: 'revoke_access', status: 'canceled' },
};

let envCheck: Promise<string[]> | undefined;

export const POST = monitor.webhook({ provider: 'stripe' }, async (ctx, req: Request): Promise<Response> => {
  // Tells Signal if a setting is missing (names only, never values). Checked once per instance.
  envCheck ??= monitor.requireEnv(['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'SUPABASE_URL', 'SUPABASE_SECRET_KEY']);
  if ((await envCheck).length > 0) return new Response('not configured', { status: 500 });
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!); // here, not at the top: a missing key must not break the build

  const body = await req.text(); // raw body first, then verify
  let event: Stripe.Event;
  try {
    event = ctx.verify(() => stripe.webhooks.constructEvent(body, req.headers.get('stripe-signature')!, process.env.STRIPE_WEBHOOK_SECRET!));
  } catch {
    return new Response('invalid signature', { status: 400 }); // Signal has already recorded the rejection
  }

  const change = Object.hasOwn(CHANGES, event.type) ? CHANGES[event.type] : undefined;
  const object = event.data.object as { customer?: string | { id: string } | null; status?: string };
  const customer = typeof object.customer === 'string' ? object.customer : object.customer?.id;
  // Nothing to apply. A one-time Checkout without a customer lands here too: handle it your own way (Signal warns about it).
  if (!change || !customer) return new Response('ignored');

  // ctx.step reports whether the write worked. A throw answers 500, so Stripe retries.
  const result = await ctx.step(change.step, () => applyStripeEvent({
    eventId: event.id,
    eventType: event.type,
    createdAt: event.created,
    customer,
    // A subscription update carries the real status (past_due, trialing, ...); the other events imply it.
    status: event.type === 'customer.subscription.updated' && object.status ? object.status : change.status,
  }));
  if (result === 'duplicate') ctx.skippedDuplicate();
  return new Response('ok');
});
