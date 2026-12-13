// Resend webhook as a Supabase Edge Function, monitored by Signal. Copy it with ../../migrations/*resend*.sql and signal-sdk.mjs.
// `verify_jwt = false` is required (supabase/config.toml): Resend sends no Supabase token.
import { Resend } from 'npm:resend@6.44.0';
import { createClient } from 'npm:@supabase/supabase-js@2.120.0';
import { createMonitor, resendEvent } from './signal-sdk.mjs';

// The single-file SDK ships no type definitions: these are the parts of `ctx` used here.
interface Ctx {
  verify<T>(fn: () => T, options: { event: (verified: T) => unknown }): T;
  db<T>(step: string, result: T): T;
  skippedDuplicate(): void;
}

const env = (name: string): string | undefined => Deno.env.get(name);
const monitor = createMonitor({ getEnv: env }); // reads SIGNAL_API_KEY, SIGNAL_INGEST_URL

// Reports NAMES that are not set, never values. SUPABASE_URL and the secret keys are provided by the platform.
await monitor.requireEnv(['RESEND_API_KEY', 'RESEND_WEBHOOK_SECRET', 'SUPABASE_URL']);

function need(name: string): string {
  const value = env(name);
  if (!value) throw new Error(`environment variable ${name} is not set`); // → 500, Resend retries
  return value;
}

/** The server-side key that bypasses RLS: the new `SUPABASE_SECRET_KEYS` map, else the legacy service role key. */
function secretKey(): string {
  const keys = env('SUPABASE_SECRET_KEYS');
  const key = keys ? (JSON.parse(keys) as { default?: string }).default : undefined;
  return key ?? need('SUPABASE_SERVICE_ROLE_KEY');
}

/** The status each event records. Other types (email.sent, ...) are acknowledged and write nothing. */
const STATUS: Record<string, string> = {
  'email.delivered': 'delivered',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
  'email.delivery_delayed': 'delayed',
};

Deno.serve(monitor.edge({ provider: 'resend' }, async (request: Request, ctx: Ctx) => {
  const payload = await request.text(); // the RAW body: parse nothing before the signature is checked
  const resend = new Resend(need('RESEND_API_KEY'));
  const webhookSecret = need('RESEND_WEBHOOK_SECRET');
  const id = request.headers.get('svix-id') ?? ''; // the event's identity: the same on every retry
  const headers = { id, timestamp: request.headers.get('svix-timestamp') ?? '', signature: request.headers.get('svix-signature') ?? '' };

  let event: { type: string; created_at: string; data: { email_id?: string } };
  try {
    event = await ctx.verify(() => resend.webhooks.verify({ payload, headers, webhookSecret }) as unknown as typeof event,
      { event: (verified) => resendEvent(id, verified) });
  } catch {
    return new Response('bad signature', { status: 400 });
  }

  const status = Object.hasOwn(STATUS, event.type) ? STATUS[event.type] : undefined;
  const emailId = event.data.email_id;
  if (!status || !emailId) return new Response('ignored');

  const db = createClient(need('SUPABASE_URL'), secretKey(), { auth: { persistSession: false, autoRefreshToken: false } });
  // `email_status_update` is the step name Signal's starter rule expects: keep it. ctx.db records a database error that
  // supabase-js would otherwise only return.
  const result = ctx.db('email_status_update', await db.rpc('apply_resend_event', {
    p_event_id: id,
    p_event_type: event.type,
    p_event_at: event.created_at,
    p_email_id: emailId,
    p_status: status,
  }));
  // Fail loudly: a non-2xx answer is what makes Resend retry.
  if (result.error) return new Response('database error', { status: 500 });
  if (result.data === 'duplicate') ctx.skippedDuplicate();
  return new Response('ok');
}));
