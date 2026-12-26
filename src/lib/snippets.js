// Static install content. No key or secret is ever interpolated: the app reads them from its own environment.

// Step names Signal knows: it warns when a webhook of the matching event finished without them (expected-step rules).
// Pasted into customer code: never rename. Kept in step with STARTER in packages/shared (web test pins the parity).
// The SDK on npm, for Supabase Edge Functions: no file to add. Exact version on purpose; change it only AFTER that version is published.
export const SDK_IMPORT = 'npm:@signal-sdk/monitor@0.2.0';

// Vercel and Node apps install the same package with npm (their code imports it by name).
export const SDK_PACKAGE = '@signal-sdk/monitor';
export const SDK_INSTALL = 'npm install @signal-sdk/monitor@0.2.0';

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
    file: 'app/api/webhooks/stripe/route.ts',
    code: `import { after } from 'next/server';
import { createMonitor } from '${SDK_PACKAGE}';
import Stripe from 'stripe';

// waitUntil keeps the function alive after the response so the report is sent.
const monitor = createMonitor({ getEnv: (name) => process.env[name], waitUntil: (promise) => after(promise) });
let envCheck: Promise<string[]> | undefined;

export const POST = monitor.webhook({ provider: 'stripe' }, async (ctx, req: Request) => {
  // Tells Signal if a setting is missing (names only, never values).
  envCheck ??= monitor.requireEnv(['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET']);
  if ((await envCheck).length > 0) return new Response('not configured', { status: 500 });
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!); // inside: a missing key must not break the build
  const body = await req.text(); // raw body first, then verify
  const event = ctx.verify(() => stripe.webhooks.constructEvent(
    body, req.headers.get('stripe-signature')!, process.env.STRIPE_WEBHOOK_SECRET!));
${STEP}
  return new Response('ok');
});`,
  },
  custom: {
    file: 'server.js (Express shown)',
    code: `import express from 'express';
import Stripe from 'stripe';
import { createMonitor } from '${SDK_PACKAGE}';

const app = express(); // use your existing app if you have one
const monitor = createMonitor({ getEnv: (name) => process.env[name] });
// Tells Signal if a setting is missing (names only). Keep it above the lines that use them.
await monitor.requireEnv(['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET']);
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

// Your function gets ctx first, then whatever you pass to handle().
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

// GitHub keeps the event id and type in headers, so the code hands them to ctx.verify. Signature: X-Hub-Signature-256.
// The part below GITHUB_PART_MARK is safe to paste under the Stripe code: it declares nothing the Stripe code declares.
export const GITHUB_PART_MARK = '// ----- GitHub part -----';
export const GITHUB_SNIPPET = {
  file: 'server.js (add to your Express app)',
  code: `// Only GitHub? Copy all of this. Already have the Stripe code above in server.js? Copy only from "GitHub part" down.
import express from 'express';
import { createMonitor } from '${SDK_PACKAGE}';

const app = express(); // use your existing app if you have one
const monitor = createMonitor({ getEnv: (name) => process.env[name] });

${GITHUB_PART_MARK}
import { createHmac, timingSafeEqual } from 'node:crypto';
await monitor.requireEnv(['GITHUB_WEBHOOK_SECRET']);

function verifyGitHub(rawBody, header) {
  const expected = Buffer.from('sha256=' + createHmac('sha256', process.env.GITHUB_WEBHOOK_SECRET).update(rawBody).digest('hex'));
  const given = Buffer.from(String(header ?? ''));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new Error('signature verification failed');
  return JSON.parse(rawBody.toString('utf8'));
}

const handleGitHub = monitor.webhook({ provider: 'github' }, async (ctx, rawBody, headers) => {
  const payload = ctx.verify(() => verifyGitHub(rawBody, headers['x-hub-signature-256']), {
    event: () => ({ event_id: headers['x-github-delivery'], event_type: headers['x-github-event'], livemode: null }),
  });
  await ctx.step('record_event', async () => {
    // Put your database write or deploy action here (payload). Throw if it fails, so the failure is reported.
  });
});

// Register BEFORE express.json(): verification needs the raw body. Set the webhook's content type to application/json.
app.post('/webhooks/github', express.raw({ type: 'application/json' }), async (req, res) => {
  try {
    await handleGitHub(req.body, req.headers);
    res.sendStatus(200);
  } catch {
    res.sendStatus(500); // GitHub does not send it again by itself
  }
});`,
};

// Optional: watch ordinary API routes, outside APIs and public addresses (workflows B and C). The code imports the downloaded
// file; the npm package has the same calls from 0.2.0.
const FILE_IMPORT = "import { createMonitor } from './signal-sdk.mjs'; // the downloaded file, in the same folder";
const OUTSIDE_CALL = `  // An outside API your app calls: say what a good answer looks like. Only key names are ever reported.
  const res = await monitor.fetch('rates', 'https://api.example.com/rates', {}, { timeoutMs: 5000, expect: { shape: { rate: 'number' } } });`;

export const ROUTE_SNIPPETS = {
  vercel: {
    file: 'app/api/rates/route.ts',
    code: `import { after } from 'next/server';
${FILE_IMPORT}

const monitor = createMonitor({ getEnv: (name) => process.env[name], waitUntil: (promise) => after(promise) });
let addressCheck: Promise<string[]> | undefined;

// name = the route as you declared it, never a real address with ids in it.
export const GET = monitor.route({ name: '/api/rates', shape: true }, async () => {
  addressCheck ??= monitor.checkConfig({ urls: { APP_URL: process.env.APP_URL } });
  await addressCheck;
${OUTSIDE_CALL}
  return Response.json(await res.json());
});`,
  },
  custom: {
    file: 'server.js (Express shown)',
    code: `import express from 'express';
${FILE_IMPORT}

const app = express(); // use your existing app
const monitor = createMonitor({ getEnv: (name) => process.env[name] });
await monitor.checkConfig({ urls: { APP_URL: process.env.APP_URL } });

app.use(monitor.express({ shape: true })); // BEFORE your routes
// Fastify instead: await app.register(monitor.fastify({ shape: true }));

app.get('/api/rates', async (req, response) => {
${OUTSIDE_CALL}
  response.status(res.ok ? 200 : 502).json(await res.json());
});`,
  },
};

export function routePrompt(workflow, builder) {
  const vercel = workflow === 'vercel';
  return [
    'Add Signal API route monitoring using the file signal-sdk.mjs that I added to this project. Do not swap in another package and do not write the library yourself. If the file is missing, stop and ask me for it.',
    vercel
      ? "Wrap each API route handler with monitor.route({ name, shape: true }, handler). name is the declared route template, never a real path. Pass waitUntil: (promise) => after(promise), with after imported from 'next/server'."
      : 'Add app.use(monitor.express({ shape: true })) before the routes (Fastify: await app.register(monitor.fastify({ shape: true }))).',
    'For calls to outside APIs use monitor.fetch(label, url, init, { timeoutMs, expect }) and describe only the keys the app really reads.',
    'List the public addresses the app uses with monitor.checkConfig({ urls: { APP_URL: ... } }).',
    'Do not change business logic, responses or error handling. Never log or send request bodies or keys.',
    'Read SIGNAL_API_KEY and SIGNAL_INGEST_URL from server-side environment variables. Never use them in browser code.',
    BUILDER_NOTE[builder] ?? '',
    '',
    'Pattern to follow:',
    (ROUTE_SNIPPETS[workflow] ?? ROUTE_SNIPPETS.custom).code,
  ].join('\n');
}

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
      : `Add reliability monitoring to my webhook handler with the npm package ${SDK_PACKAGE}. Install exactly this version: ${SDK_INSTALL} (or the same with pnpm or yarn), and import createMonitor from '${SDK_PACKAGE}'. Do not swap in another package and do not write the library yourself. If it will not install or load, stop and show me the error: I can then add the file signal-sdk.mjs from Signal for you to import instead.`,
    'Keep the existing business logic and error responses. Verify the signature on the raw body with ctx.verify.',
    'Wrap each database write or outbound call in ctx.step or ctx.fetch, and throw when a write returns an error.',
    `Use these exact step names where one fits: ${STEP_NAMES.join(', ')}.`,
    workflow === 'supabase' ? 'Report each Supabase write with ctx.db(stepName, await ...select(), { expectRows: 1 }) instead of ctx.step, so a write that changes no row is noticed.' : '',
    'Keep monitor.requireEnv above the lines that use a secret, listing every secret the handler needs.',
    workflow === 'vercel' ? "On Next.js pass waitUntil: (promise) => after(promise), with after imported from 'next/server', so the report is sent after the response. Do not create clients that need a secret at the top of the file: a missing setting must not break the build." : '',
    workflow === 'custom' ? 'With Express, register the webhook route with express.raw BEFORE express.json(), because the signature is checked against the raw body.' : '',
    workflow === 'custom' ? "For GitHub webhooks use provider 'github', check X-Hub-Signature-256, and pass { event: () => ({ event_id, event_type, livemode: null }) } to ctx.verify, taken from the X-GitHub-Delivery and X-GitHub-Event headers." : '',
    workflow === 'supabase' ? 'Set verify_jwt = false for the webhook function: Stripe sends no Supabase token, and the signature check replaces it.' : '',
    'Read SIGNAL_API_KEY and SIGNAL_INGEST_URL from server-side environment variables. Never use them in browser code and never log them.',
    BUILDER_NOTE[builder] ?? '',
    '',
    'Pattern to follow:',
    (SNIPPETS[workflow] ?? SNIPPETS.custom).code,
  ].join('\n');
}
