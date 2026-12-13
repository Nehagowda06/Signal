// A deliberately fragile shop webhook, the kind an AI builder writes on the first try. Only for the P2 exit run: never ship it.
// What is wrong with it: it does not remember which events it applied, it answers 200 whatever the database did,
// and it works with whatever key it is given (the public key silently changes nothing under row-level security).
import Stripe from 'npm:stripe@23.3.0';
import { createClient } from 'npm:@supabase/supabase-js@2.120.0';
import { createMonitor } from './signal-sdk.mjs';

interface Ctx {
  verify<T>(fn: () => Promise<T>): Promise<T>;
  db<T>(step: string, result: T, options: { expectRows: number }): T;
}

const env = (name: string): string | undefined => Deno.env.get(name);
const monitor = createMonitor({ getEnv: env });
const STEPS: Record<string, string> = { 'invoice.paid': 'apply_payment', 'customer.subscription.updated': 'sync_subscription' };

Deno.serve(monitor.edge({ provider: 'stripe' }, async (request: Request, ctx: Ctx) => {
  const body = await request.text();
  const stripe = new Stripe(env('STRIPE_SECRET_KEY') ?? '');
  const event = await ctx.verify(() => stripe.webhooks.constructEventAsync(
    body, request.headers.get('stripe-signature') ?? '', env('STRIPE_WEBHOOK_SECRET') ?? '', undefined, Stripe.createSubtleCryptoProvider()));
  const customer = (event.data.object as { customer?: string }).customer ?? '';
  const db = createClient(env('SUPABASE_URL') ?? '', env('SUPABASE_KEY') ?? '', { auth: { persistSession: false, autoRefreshToken: false } });
  ctx.db(STEPS[event.type] ?? 'apply_payment', await db.from('orders').update({ paid: true }).eq('stripe_customer_id', customer).select(), { expectRows: 1 });
  return new Response('ok'); // whatever happened
}));
