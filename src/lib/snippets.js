// Static install content. No key or secret is ever interpolated: the app reads them from its own environment.

// Step names Signal knows: it warns when a webhook of the matching event finished without them (expected-step rules).
// Pasted into customer code: never rename. Kept in step with STARTER in packages/shared (web test pins the parity).
// The SDK on npm, for Supabase Edge Functions: no file to add. Exact version on purpose; change it only AFTER that version is published.
export const SDK_IMPORT = 'npm:@signal-sdk/monitor@0.1.0';

export const STEP_NAMES = ['apply_payment', 'sync_subscription', 'revoke_access', 'apply_refund', 'flag_payment_failed', 'email_status_update'];

const STEP = `  // Name each step after what it does. Signal knows: apply_payment, sync_subscription, revoke_access, apply_refund,
  // flag_payment_failed, email_status_update.
  await ctx.step('sync_subscription', async () => {
    // Put your database write here. Throw if it fails, so the failure is reported.
  });`;

// Supabase reports a write that row-level security hid as a success with no rows. ctx.db + expectRows turns that into a failure.
const SUPABASE_STEP = `  // Name each step after what it does. Signal knows: apply_payment, sync_subscription, revoke_access, apply_refund,
  // flag_payment_failed, email_status_update.
  // Keep .select() and expectRows: a write that changes NO row (row-level security, wrong filter) is then reported.
  if (event.type.startsWith('customer.subscription.')) {
    const subscription = event.data.object;
    const { error } = ctx.db('sync_subscription',
      await db.from('subscriptions').upsert({ id: subscription.id, status: subscription.status }).select(), // your table and columns
      { expectRows: 1 });
    if (error) throw error; // fail loudly, so Stripe sends the event again
  }`;

// Shared by both Supabase functions. requireEnv runs first: a missing secret is reported even though the lines below then fail.
const supabaseStart = (names) => `const monitor = createMonitor({ getEnv: (name) => Deno.env.get(name) });
// Tells Signal if a secret is missing (names only, never values). Keep it above the lines that use them.
await monitor.requireEnv([${names.map((name) => `'${name}'`).join(', ')}]);

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);`;

// Second function for Supabase apps that also record what Resend says happened to their mail (P2.7).
export const RESEND_SNIPPET = {
  file: 'supabase/functions/resend-webhook/index.ts',
  code: `import { createMonitor, resendEvent } from '${SDK_IMPORT}';
import { createClient } from 'npm:@supabase/supabase-js';
import { Resend } from 'npm:resend';

${supabaseStart(['RESEND_API_KEY', 'RESEND_WEBHOOK_SECRET', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'])}
const resend = new Resend(Deno.env.get('RESEND_API_KEY')!);

Deno.serve(monitor.edge({ provider: 'resend' }, async (req: Request, ctx) => {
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
    file: 'supabase/functions/stripe-webhook/index.ts',
    code: `import { createMonitor } from '${SDK_IMPORT}';
import { createClient } from 'npm:@supabase/supabase-js';
import Stripe from 'npm:stripe';

${supabaseStart(['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'])}
const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!);

Deno.serve(monitor.edge({ provider: 'stripe' }, async (req: Request, ctx) => {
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
    code: `import express from 'express';
import Stripe from 'stripe';
import { createMonitor } from './signal-sdk.mjs';

const app = express(); // use your existing app if you have one
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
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
    workflow === 'supabase'
      ? `Add reliability monitoring to my webhook handler with the SDK imported from '${SDK_IMPORT}'. Use exactly that import: keep the version, do not swap in another package and do not write the library yourself. If it will not load, stop and show me the error.`
      : 'Add reliability monitoring to my webhook handler using the file signal-sdk.mjs that I added to the project. If you cannot find that file, stop and ask me for it: do not write it yourself.',
    'Keep the existing business logic and error responses. Verify the signature on the raw body with ctx.verify.',
    'Wrap each database write or outbound call in ctx.step or ctx.fetch, and throw when a write returns an error.',
    `Use these exact step names where one fits: ${STEP_NAMES.join(', ')}.`,
    workflow === 'supabase' ? 'Report each Supabase write with ctx.db(stepName, await ...select(), { expectRows: 1 }) instead of ctx.step, so a write that changes no row is noticed.' : '',
    workflow === 'supabase' ? 'Keep monitor.requireEnv above the lines that use a secret, listing every secret the function needs.' : '',
    workflow === 'supabase' ? 'Set verify_jwt = false for the webhook function: Stripe sends no Supabase token, and the signature check replaces it.' : '',
    'Read SIGNAL_API_KEY and SIGNAL_INGEST_URL from server-side environment variables. Never use them in browser code and never log them.',
    BUILDER_NOTE[builder] ?? '',
    '',
    'Pattern to follow:',
    (SNIPPETS[workflow] ?? SNIPPETS.custom).code,
  ].join('\n');
}
