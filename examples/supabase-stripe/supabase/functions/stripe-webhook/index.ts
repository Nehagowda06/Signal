// Stripe webhook as a Supabase Edge Function, monitored by Signal. Copy it with ../../migrations/*.sql and signal-sdk.mjs.
// `verify_jwt = false` is required (supabase/config.toml): Stripe sends no Supabase token.
import Stripe from 'npm:stripe@23.3.0';
import { createClient } from 'npm:@supabase/supabase-js@2.120.0';
import { createMonitor } from './signal-sdk.mjs';

// The single-file SDK ships no type definitions: these are the parts of `ctx` used here.
interface Ctx {
  verify<T>(fn: () => Promise<T>): Promise<T>;
  db<T>(step: string, result: T): T;
  skippedDuplicate(): void;
}

const env = (name: string): string | undefined => Deno.env.get(name);
const monitor = createMonitor({ getEnv: env }); // reads SIGNAL_API_KEY, SIGNAL_INGEST_URL

// Reports NAMES that are not set, never values. SUPABASE_URL and the secret keys are provided by the platform.
await monitor.requireEnv(['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'SUPABASE_URL']);

function need(name: string): string {
  const value = env(name);
  if (!value) throw new Error(`environment variable ${name} is not set`); // → 500, Stripe retries
  return value;
}

/** The server-side key that bypasses RLS: the new `SUPABASE_SECRET_KEYS` map, else the legacy service role key. */
function secretKey(): string {
  const keys = env('SUPABASE_SECRET_KEYS');
  const key = keys ? (JSON.parse(keys) as { default?: string }).default : undefined;
  return key ?? need('SUPABASE_SERVICE_ROLE_KEY');
}

/** What each event does to the subscription. `step` names are the ones Signal's expected-step rules know: keep them. */
const CHANGES: Record<string, { step: string; status: string }> = {
  'checkout.session.completed': { step: 'apply_payment', status: 'active' },
  'invoice.paid': { step: 'apply_payment', status: 'active' },
  'invoice.payment_failed': { step: 'flag_payment_failed', status: 'past_due' },
  'customer.subscription.created': { step: 'sync_subscription', status: 'active' },
  'customer.subscription.updated': { step: 'sync_subscription', status: 'active' },
  'customer.subscription.deleted': { step: 'revoke_access', status: 'canceled' },
  'charge.refunded': { step: 'apply_refund', status: 'refunded' },
};

Deno.serve(monitor.edge({ provider: 'stripe' }, async (request: Request, ctx: Ctx) => {
  const body = await request.text(); // the RAW body: parse nothing before the signature is checked
  const stripe = new Stripe(need('STRIPE_SECRET_KEY'));
  const webhookSecret = need('STRIPE_WEBHOOK_SECRET');
  const signature = request.headers.get('stripe-signature') ?? '';

  let event: Stripe.Event;
  try {
    // Async verify with Web Crypto: the synchronous constructEvent() throws in this runtime.
    event = await ctx.verify(() => stripe.webhooks.constructEventAsync(body, signature, webhookSecret, undefined, Stripe.createSubtleCryptoProvider()));
  } catch {
    return new Response('bad signature', { status: 400 });
  }

  const change = Object.hasOwn(CHANGES, event.type) ? CHANGES[event.type] : undefined;
  const object = event.data.object as { customer?: string | { id: string } | null; status?: string };
  const customer = typeof object.customer === 'string' ? object.customer : object.customer?.id;
  // Nothing to apply. A one-time Checkout without a customer lands here too: handle it your own way.
  if (!change || !customer) return new Response('ignored');

  const db = createClient(need('SUPABASE_URL'), secretKey(), { auth: { persistSession: false, autoRefreshToken: false } });
  // ctx.db records a database error that supabase-js would otherwise only return.
  const result = ctx.db(change.step, await db.rpc('apply_stripe_event', {
    p_event_id: event.id,
    p_event_type: event.type,
    p_event_at: new Date(event.created * 1000).toISOString(),
    p_customer: customer,
    // A subscription update carries the real status (past_due, trialing, ...); the other events imply it.
    p_status: event.type === 'customer.subscription.updated' && object.status ? object.status : change.status,
  }));
  // Fail loudly: a non-2xx answer is what makes Stripe retry.
  if (result.error) return new Response('database error', { status: 500 });
  if (result.data === 'duplicate') ctx.skippedDuplicate();
  return new Response('ok');
}));
