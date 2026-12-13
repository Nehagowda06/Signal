// Static install content. No key or secret is ever interpolated: the app reads them from its own environment.

// Step names Signal knows: it warns when a webhook of the matching event finished without them (expected-step rules).
// Pasted into customer code: never rename. Kept in step with STARTER in packages/shared (web test pins the parity).
export const STEP_NAMES = ['apply_payment', 'sync_subscription', 'revoke_access', 'apply_refund', 'flag_payment_failed', 'email_status_update'];

const STEP = `  // Name each step after what it does. Signal knows: apply_payment, sync_subscription, revoke_access, apply_refund,
  // flag_payment_failed, email_status_update.
  await ctx.step('sync_subscription', async () => {
    const { error } = await db.from('subscriptions').upsert({ /* your fields */ });
    if (error) throw error; // a silent database error becomes a reported failure
  });`;

// Supabase reports a write that row-level security hid as a success with no rows. ctx.db + expectRows turns that into a failure.
const SUPABASE_STEP = `  // Name each step after what it does. Signal knows: apply_payment, sync_subscription, revoke_access, apply_refund,
  // flag_payment_failed, email_status_update.
  // Keep .select() and expectRows: a write that changes NO row (row-level security, wrong filter) is then reported.
  const { error } = ctx.db('sync_subscription',
    await db.from('subscriptions').upsert({ /* your fields */ }).select(), { expectRows: 1 });
  if (error) throw error; // fail loudly, so the provider sends the event again`;

// Second function for Supabase apps that also record what Resend says happened to their mail (P2.7).
export const RESEND_SNIPPET = {
  file: 'supabase/functions/resend-webhook/index.ts (put signal-sdk.mjs next to it)',
  code: `import { createMonitor, resendEvent } from './signal-sdk.mjs';
import { Resend } from 'npm:resend';

const resend = new Resend(Deno.env.get('RESEND_API_KEY')!);
const monitor = createMonitor({ getEnv: (name) => Deno.env.get(name) });

Deno.serve(monitor.webhook({ provider: 'resend' }, async (ctx, req: Request) => {
  const payload = await req.text(); // raw body first, then verify
  const id = req.headers.get('svix-id') ?? '';
  const headers = { id, timestamp: req.headers.get('svix-timestamp') ?? '', signature: req.headers.get('svix-signature') ?? '' };
  const event = ctx.verify(() => resend.webhooks.verify({ payload, headers, webhookSecret: Deno.env.get('RESEND_WEBHOOK_SECRET')! }),
    { event: (e) => resendEvent(id, e) });
  if (event.type === 'email.delivered' || event.type === 'email.bounced') {
    // Keep this step name, .select() and expectRows: Signal then warns when the status was not recorded.
    const { error } = ctx.db('email_status_update',
      await db.from('emails').update({ status: event.type }).eq('resend_id', event.data.email_id).select(), { expectRows: 1 });
    if (error) throw error; // fail loudly, so Resend sends the event again
  }
  return new Response('ok');
}));`,
};

export const SNIPPETS = {
  supabase: {
    file: 'supabase/functions/stripe-webhook/index.ts (put signal-sdk.mjs next to it)',
    code: `import { createMonitor } from './signal-sdk.mjs';
import Stripe from 'npm:stripe';

const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!);
const monitor = createMonitor({ getEnv: (name) => Deno.env.get(name) });

Deno.serve(monitor.webhook({ provider: 'stripe' }, async (ctx, req: Request) => {
  const body = await req.text(); // raw body first, then verify
  const event = await ctx.verify(() => stripe.webhooks.constructEventAsync(
    body, req.headers.get('stripe-signature')!, Deno.env.get('STRIPE_WEBHOOK_SECRET')!));
${SUPABASE_STEP}
  return new Response('ok');
}));`,
  },
  vercel: {
    file: 'app/api/webhooks/stripe/route.ts (put signal-sdk.mjs in lib/)',
    code: `import { createMonitor } from '@/lib/signal-sdk.mjs';
import { waitUntil } from '@vercel/functions';
import Stripe from 'stripe';

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
const monitor = createMonitor({ getEnv: (name) => process.env[name], waitUntil });

export const POST = monitor.webhook({ provider: 'stripe' }, async (ctx, req: Request) => {
  const body = await req.text(); // raw body first, then verify
  const event = ctx.verify(() => stripe.webhooks.constructEvent(
    body, req.headers.get('stripe-signature')!, process.env.STRIPE_WEBHOOK_SECRET!));
${STEP}
  return new Response('ok');
});`,
  },
  custom: {
    file: 'src/server.ts (Express shown; put signal-sdk.mjs next to it)',
    code: `import { createMonitor } from './signal-sdk.mjs';

const monitor = createMonitor({ getEnv: (name) => process.env[name] });
const handle = monitor.webhook({ provider: 'stripe' }, async (ctx, rawBody, signature) => {
  const event = ctx.verify(() => stripe.webhooks.constructEvent(rawBody, signature, process.env.STRIPE_WEBHOOK_SECRET));
${STEP}
});

// Register BEFORE express.json(): verification needs the raw body.
app.post('/webhooks/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
  try {
    await handle(req.body, req.headers['stripe-signature']);
    res.sendStatus(200);
  } catch {
    res.sendStatus(500);
  }
});`,
  },
};

export const CHECK_SNIPPET = `// Run once from server code (a temporary route or script), then remove it.
console.log(await monitor.ping());          // key and URL work
console.log(await monitor.sendTestEvent()); // one test delivery`;

const BUILDER_NOTE = {
  lovable: 'Put the code in a Supabase Edge Function and add the two variables as Supabase secrets.',
  bolt: 'Keep the code in a server function. Add the two variables to the server secrets, not to the client .env.',
  v0: 'Use a Next.js route handler and add the two variables in Vercel for each environment, then redeploy.',
  cursor: 'Show me the diff before applying it.',
  claude_code: 'Show me the diff before applying it, and run the existing tests afterwards.',
  replit: 'Add the two variables in Replit Secrets.',
};

export function installPrompt(workflow, builder) {
  return [
    'Add reliability monitoring to my webhook handler using the file signal-sdk.mjs that I added to the project.',
    'Keep the existing business logic and error responses. Verify the signature on the raw body with ctx.verify.',
    'Wrap each database write or outbound call in ctx.step or ctx.fetch, and throw when a write returns an error.',
    `Use these exact step names where one fits: ${STEP_NAMES.join(', ')}.`,
    workflow === 'supabase' ? 'Report each Supabase write with ctx.db(stepName, await ...select(), { expectRows: 1 }) instead of ctx.step, so a write that changes no row is noticed.' : '',
    workflow === 'supabase' ? 'Set verify_jwt = false for the webhook function: Stripe sends no Supabase token, and the signature check replaces it.' : '',
    'Read SIGNAL_API_KEY and SIGNAL_INGEST_URL from server-side environment variables. Never use them in browser code and never log them.',
    BUILDER_NOTE[builder] ?? '',
    '',
    'Pattern to follow:',
    (SNIPPETS[workflow] ?? SNIPPETS.custom).code,
  ].join('\n');
}
