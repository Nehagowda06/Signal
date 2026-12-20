// Fix guidance catalog (P1.8). STATIC, versioned, deterministic: no LLM, no template over untrusted text.
// Everything in here is OUR wording. Customer data (evidence) is only ever shown through `fields`, a per-code allowlist,
// and rendered by the caller as text. Labels: `observed` = EVIDENCE (what the data show); `causes` = HYPOTHESIS (never
// presented as fact, I11). Bump FIX_CATALOG_VERSION when wording changes (snapshots pin it).

export const FIX_CATALOG_VERSION = 2;

/** Code families. A code exists only if something produces it (no dead entries). */
export const FIX_CODES = [
  'SIG_INVALID', 'SIG_MISSING_HEADER', 'SIG_BODY_NOT_RAW', 'SIG_TIMESTAMP_TOLERANCE', 'SIG_UNVERIFIED',
  'PROC_UNHANDLED', 'PROC_STEP_FAILED', 'PROC_DB_ERROR', 'PROC_DB_ZERO_ROWS', 'PROC_STEP_MISSING', 'PROC_INCOMPLETE', 'PROC_SLOW',
  'ENV_VAR_MISSING', 'ENV_PUBLIC_PREFIX_SECRET', 'ENV_URL_SUSPECT', 'ENV_OAUTH_MISMATCH',
  'DUP_DOUBLE_PROCESSED',
  'ENV_MODE_MISMATCH',
  'NET_NO_TIMEOUT', 'NET_TIMEOUT', 'NET_HTTP_ERROR', 'NET_SLOW',
  'MON_DOWN_STATUS', 'MON_SLOW', 'MON_ASSERT_FAIL', 'MON_DNS', 'MON_TLS', 'MON_UNREACHABLE', 'MON_RESPONSE', 'MON_BLOCKED', 'MON_INTERNAL', 'MON_FAILED',
  // CORS checks (P3.6).
  'NET_UNEXPECTED_REPLY', 'NET_HTML_REPLY', 'NET_CORS_PREFLIGHT', 'NET_CORS_ORIGIN', 'NET_CORS_CREDENTIALS', 'NET_CORS_ALLOW',
  // API routes (P3.1, P4.2, P4.3).
  'PROC_ROUTE_ERRORS', 'PROC_ROUTE_SLOW', 'PROC_ROUTE_INCOMPLETE', 'PROC_AUTH_SPIKE', 'PROC_RESPONSE_SHAPE',
  // Readiness checks (P1.11).
  'CFG_NOT_RECEIVING', 'CFG_SIGNATURE_UNVERIFIED', 'CFG_MODE_MIXED', 'CFG_NO_TIMEOUT', 'CFG_OUTCOME_MISSING', 'CFG_INCOMPLETE',
  'CFG_GATEWAY_BLOCKED', 'CFG_WRITES_BLOCKED', 'CFG_ENV_MISSING', 'CFG_NOT_IDEMPOTENT', 'CFG_ADDRESS_NOT_PUBLIC', 'CFG_ROUTE_TOO_SLOW', 'CFG_CORS_BLOCKED', 'CFG_REDIRECT_MISMATCH', 'CFG_SIGNIN_FAILING', 'CFG_RESPONSE_MIXED',
] as const;
export type FixCode = (typeof FIX_CODES)[number];

/** Tools a customer builds with (spec P1.8). Product vocabulary, used to pick wording for the copy-fix-prompt. */
export const BUILDERS = ['lovable', 'bolt', 'v0', 'cursor', 'claude_code', 'replit'] as const;
export type Builder = (typeof BUILDERS)[number];
export const BUILDER_LABEL: Readonly<Record<Builder, string>> = {
  lovable: 'Lovable', bolt: 'Bolt', v0: 'v0', cursor: 'Cursor', claude_code: 'Claude Code', replit: 'Replit',
};

export interface Hint {
  title: string;
  /** EVIDENCE wording: what the data show, nothing more. */
  observed: string;
  /** HYPOTHESIS wording: possible explanations, in plain English. May be empty (we do not guess). */
  causes: readonly string[];
  steps: readonly string[];
  /** Evidence keys (and labels) that may be shown with this hint. Anything else in the evidence is dropped. */
  fields: readonly (readonly [key: string, label: string])[];
  /** Implementation notes for one kind of builder: static, general, no product claims beyond the public docs. */
  notes?: Partial<Record<Builder, string>>;
  /** The classifier could not name a specific cause: the text stays general on purpose. */
  generic?: boolean;
}

const CORS_FIELDS: Hint['fields'] = [
  ['monitor', 'Monitor'], ['target_host', 'Host'], ['origin', 'Your site (origin)'], ['received', 'Server sent'], ['last_status', 'Status'], ['consecutive_failures', 'Failed checks in a row'],
];

const ROUTE_FIELDS: Hint['fields'] = [['route', 'Route'], ['deploy_env', 'Deployment'], ['requests', 'Requests'], ['window_minutes', 'In minutes'], ['release', 'Release']];

const WEBHOOK_FIELDS = [['provider', 'Provider'], ['event_type', 'Event type']] as const;
const ERROR_FIELDS = [['error_class', 'Error type'], ['error_code', 'Error code'], ['error_message', 'Error message']] as const;
const HOST_FIELD = [['host', 'Outbound host']] as const;
const MON_FIELDS = [
  ['monitor', 'Monitor'], ['target_host', 'Host'], ['consecutive_failures', 'Failed checks in a row'], ['last_result', 'Last result'],
  ['last_error', 'Last error'], ['last_status', 'Last HTTP status'], ['last_ms', 'Last response time (ms)'],
] as const;

const RAW_BODY_NOTES: Hint['notes'] = {
  lovable: 'In a Supabase Edge Function read the body with `await req.text()` and verify with the async verifier (for Stripe: `await stripe.webhooks.constructEventAsync(body, signature, secret)`). Keep the secret in the function secrets.',
  bolt: 'Read the body as raw text in the webhook route before any JSON parsing, and pass that exact string to the verifier.',
  v0: 'In a Next.js route handler read the body with `await request.text()` and pass that string to the verifier. Do not call `request.json()` first.',
  cursor: 'With Express, mount the webhook route with `express.raw({ type: "application/json" })` BEFORE `app.use(express.json())`.',
  claude_code: 'In a Supabase Edge Function read the body with `await req.text()` and use the async verifier. With Express, mount the webhook route with `express.raw({ type: "application/json" })` BEFORE `app.use(express.json())`.',
  replit: 'With Express, mount the webhook route with `express.raw({ type: "application/json" })` BEFORE `app.use(express.json())`. Keep the signing secret in Replit Secrets, not in code.',
};

const DB_NOTES: Hint['notes'] = {
  lovable: 'In a Supabase Edge Function the admin key is already in the function environment (the service role key, or a secret key in newer projects). Create a separate admin client from it for the webhook and keep it out of any code that reaches the browser. It bypasses row-level security.',
  bolt: 'Create the database client for the webhook route with the admin key from your server environment, not the public key used in the browser. The admin key bypasses row-level security, so it must never reach client code.',
  claude_code: 'Create the Supabase client for the webhook with the admin key from the server environment, not the public key used in the browser. The admin key bypasses row-level security.',
};

// Answering first and working later loses the change when the work fails: the provider does not retry after a 2xx.
const KEEP_FIRST = 'Keep the payment or database change before the response. Move only work you can afford to lose or redo, such as an email.';
const BACKGROUND_NOTES: Hint['notes'] = {
  lovable: `${KEEP_FIRST} In a Supabase Edge Function that later work goes in \`EdgeRuntime.waitUntil(promise)\`.`,
  bolt: `${KEEP_FIRST} If your handler is a Supabase Edge Function, that later work goes in \`EdgeRuntime.waitUntil(promise)\`.`,
  v0: `${KEEP_FIRST} On Vercel that later work goes in \`waitUntil\` from \`@vercel/functions\` (or Next.js \`after\`).`,
  cursor: KEEP_FIRST,
  claude_code: `${KEEP_FIRST} If your handler is a Supabase Edge Function, that later work goes in \`EdgeRuntime.waitUntil(promise)\`.`,
  replit: KEEP_FIRST,
};

// The Supabase client cannot group several calls into one transaction.
const ONE_TRANSACTION = 'The Supabase client cannot group several calls into one transaction: put the event id insert and the change in one database function and call it with `rpc()`.';
const DUP_NOTES: Hint['notes'] = { lovable: ONE_TRANSACTION, bolt: ONE_TRANSACTION, claude_code: ONE_TRANSACTION };

// Where each builder keeps function secrets (menu paths as in the setup guides).
const SECRET_NOTES: Hint['notes'] = {
  lovable: 'In Lovable add it under More → Secrets → Add secret. On your own Supabase project, set it in the Supabase dashboard.',
  bolt: 'In Bolt use the database icon in the top menu → Secrets. On your own Supabase project, set it in the Supabase dashboard.',
  claude_code: 'Ask me to set the value myself in my own terminal (`supabase secrets set NAME=value`). Never ask for the value in the chat.',
};

export const HINTS: Readonly<Record<FixCode, Hint>> = {
  SIG_INVALID: {
    title: 'A webhook failed its security check',
    observed: 'Your handler reported that the signature check on an incoming webhook failed.',
    causes: [
      'The signing secret in your app is not the one for this endpoint. Test and live endpoints have different secrets, and a secret from a command-line forwarder differs from a dashboard endpoint.',
      'The request body was changed before verification, for example a framework parsed the JSON and re-encoded it.',
      'The secret has extra whitespace or is missing a character.',
      'The request did not come from the provider.',
    ],
    steps: [
      'Copy the signing secret from the provider dashboard for this exact endpoint and environment, and compare it with the one your app uses. Check for stray spaces.',
      'Verify against the raw request body, exactly as received, before any JSON parsing.',
      'Make sure test keys and live keys are not mixed.',
      'Send a new test event (or redeliver one) and check that this incident clears.',
    ],
    fields: [...WEBHOOK_FIELDS, ...ERROR_FIELDS],
    notes: RAW_BODY_NOTES,
  },
  SIG_MISSING_HEADER: {
    title: 'A webhook arrived without its security signature',
    observed: 'Your handler\'s error says the webhook signature header was missing or unreadable.',
    causes: [
      'The code reads the wrong header name, or reads it with the wrong capitalisation from a plain object.',
      'A proxy, gateway or middleware removed the header before your handler.',
      'The request did not come from the provider, for example a health check or a manual call to the webhook URL.',
    ],
    steps: [
      'Read the signature header from the incoming request and pass its value to the verifier (for Stripe the header is stripe-signature; Resend sends svix-id, svix-timestamp and svix-signature, and all three are needed).',
      'Check that nothing in front of your handler strips request headers.',
      'Send a test event from the provider dashboard and check that this incident clears.',
    ],
    fields: [...WEBHOOK_FIELDS, ...ERROR_FIELDS],
  },
  SIG_BODY_NOT_RAW: {
    title: 'Your code changed the message before checking it',
    observed: 'Your handler\'s error says the webhook body was not the raw text the provider sent.',
    causes: ['A JSON body parser ran before your webhook route and replaced the raw body with a parsed object.'],
    steps: [
      'Find where the body is read for the webhook route and make it the raw string or bytes.',
      'Pass that raw value, unchanged, to the provider\'s verification function.',
      'Parse the JSON only after verification succeeded.',
      'Send a new test event and check that this incident clears.',
    ],
    fields: [...WEBHOOK_FIELDS, ...ERROR_FIELDS],
    notes: RAW_BODY_NOTES,
  },
  SIG_TIMESTAMP_TOLERANCE: {
    title: 'A webhook was too old to be accepted',
    observed: 'Your handler\'s error says the timestamp on the webhook was too old or too far in the future.',
    causes: [
      'The clock of the server running your handler is wrong.',
      'An old event was verified again: verification libraries accept a request for about 5 minutes after it was signed.',
      'The request was captured earlier and replayed.',
    ],
    steps: [
      'Check that the server clock is synchronized.',
      'If you re-process old events on purpose, fetch the event from the provider API instead of re-verifying the old signed request.',
      'Do not switch the timestamp check off in production: it protects you from replayed requests.',
    ],
    fields: [...WEBHOOK_FIELDS, ...ERROR_FIELDS],
  },
  SIG_UNVERIFIED: {
    title: 'Your app trusted a webhook without checking who sent it',
    observed: 'Your handler finished a webhook without ever calling signature verification.',
    causes: ['The verification call was never added, or it was removed while debugging.'],
    steps: [
      'Make the provider\'s official verification call the first step of the handler, on the raw body.',
      'Answer with a 4xx and do no work when it fails.',
      'Treat events processed without verification as untrusted: check the provider dashboard for the real event.',
    ],
    fields: [...WEBHOOK_FIELDS, ['outcome', 'Handler result']],
    notes: RAW_BODY_NOTES,
  },
  PROC_UNHANDLED: {
    title: 'Your code crashed while handling a webhook',
    observed: 'Your handler reported an error while processing a webhook.',
    causes: ['Signal could not match the error to a known cause. The error text below is the best clue.'],
    steps: [
      'Read the error type and message below and find where your handler can raise it.',
      'Reproduce it with the provider\'s test event.',
      'Make the failing step safe to repeat, so a provider retry finishes the work without doing it twice.',
      'Redeliver the event from the provider dashboard and check that this incident clears.',
    ],
    fields: [...WEBHOOK_FIELDS, ...ERROR_FIELDS],
    generic: true,
  },
  PROC_STEP_FAILED: {
    title: 'One step of handling a webhook failed',
    observed: 'Your handler reported an error while processing a webhook, and one of its named steps failed.',
    causes: ['Signal could not match the error to a known cause. The failed step and the error text below are the best clues.'],
    steps: [
      'Open the code of the failed step named below.',
      'Reproduce it with the provider\'s test event.',
      'Make the step safe to repeat, so a provider retry finishes the work without doing it twice.',
      'Redeliver the event from the provider dashboard and check that this incident clears.',
    ],
    fields: [...WEBHOOK_FIELDS, ['failed_step', 'Failed step'], ['step_code', 'Step error code'], ...ERROR_FIELDS],
    generic: true,
  },
  PROC_DB_ERROR: {
    title: 'Your database refused a request from your webhook code',
    observed: 'Your handler reported the result of a database call, and the result carried an error. The step name and the database error code are shown below.',
    causes: [
      'Code 42501 can mean a permission or row-level security block: the call ran with a key that may not write this table. A webhook has no signed-in user.',
      'Code 23505 can mean a row with the same unique value already exists, for example because the provider delivered the same event twice.',
      'Code 23503 can mean a row refers to another row that does not exist yet.',
      'Code PGRST116 (shown in lower case) can mean a call that expects exactly one row found none or several.',
      'Any other code: look it up in the Postgres or PostgREST error list.',
    ],
    steps: [
      'Open the code of the step named below and read the database error code.',
      'For code 42501: do the webhook\'s database writes with the admin key (service role or secret key), kept in the function secrets and used on the server only.',
      'Check the error of every database call and make the handler fail, so the provider retries, instead of answering 2xx.',
      'Make the write safe to repeat (a UNIQUE column on the provider event id), redeliver the event from the provider dashboard and check that this incident clears.',
    ],
    fields: [...WEBHOOK_FIELDS, ['failed_step', 'Failed step'], ['step_code', 'Database error code'], ...ERROR_FIELDS],
    notes: DB_NOTES,
  },
  PROC_DB_ZERO_ROWS: {
    title: 'Your database changed nothing, and showed no error',
    observed: 'Your handler reported a database call that finished without an error but returned fewer rows than the handler expected. Nothing may have been written.',
    causes: [
      'A row-level security policy can hide rows from the key the handler uses, so an update or select matches nothing and returns no error.',
      'The filter can be wrong, for example an id read from the wrong place in the event.',
      'The row can be missing, for example because it was not created yet when the webhook arrived.',
    ],
    steps: [
      'Run the same query in the Supabase SQL editor with the same filter values and compare the result.',
      'Check that the handler creates its database client with the admin key (service role or secret key) from the function secrets. Use it on the server only, never in browser code.',
      'Check the filter values against the event data and the table.',
      'Treat zero rows as a failure in the handler: return an error so the provider retries.',
      'Redeliver the event from the provider dashboard and check that this incident clears.',
    ],
    fields: [...WEBHOOK_FIELDS, ['failed_step', 'Failed step'], ['step_code', 'Step result'], ...ERROR_FIELDS],
    notes: DB_NOTES,
  },
  PROC_STEP_MISSING: {
    title: 'A webhook was accepted, but part of the work was skipped',
    observed: 'A delivery of this event finished as processed, but the steps it reported do not include every step that the rule for this event type requires as ok. The required steps and the reported steps are shown below.',
    causes: [
      'The handler returned early, for example on a condition, before it reached the step.',
      'A database or API error was caught and ignored, and the handler still answered with success.',
      'The step name in the code differs from the name in the rule, for example after a rename or a typo.',
      'This event type needs no action in your app. Then the rule should be switched off.',
    ],
    steps: [
      'Compare the reported steps below with the required steps and find where the handler skips or hides the missing one.',
      'Check every database and API call in the handler for an ignored error, and answer with an error status when a required step fails, so the provider retries.',
      'If the step was renamed, change the rule to the new name or the code to the old one.',
      'If this event needs no action, switch its rule off.',
      'Redeliver the event from the provider dashboard and check that this incident clears.',
    ],
    fields: [
      ...WEBHOOK_FIELDS, ['required_steps', 'Required steps'], ['any_of_steps', 'Needs one of'], ['missing_steps', 'Missing or failed'],
      ['reported_steps', 'Reported steps'], ['failed_step', 'Failed step'], ['step_code', 'Step result'],
    ],
  },
  ENV_VAR_MISSING: {
    title: 'A secret or setting your app needs is missing',
    observed: 'Your function checked its environment when it started and reported that the variable below had no value. Only the name was sent; Signal never sees the value.',
    causes: [
      'The secret was never added for this project or this environment (a preview or test copy often has different secrets than production).',
      'The name in the code differs from the name that was saved, for example a typo or a different upper/lower case.',
      'The value was saved to a different project, or only to a local file that is not deployed.',
      'The variable is set, but empty.',
    ],
    steps: [
      'Set the secret for the project that serves this function, using exactly the name shown. In Supabase: Edge Functions → Secrets in the dashboard, or the command "supabase secrets set" followed by NAME=value (with your own value) from a terminal.',
      'Names starting with SUPABASE_ are provided by the platform and cannot be set by you; if one of those is missing, check that the function runs in the project you expect.',
      'Check the spelling and case against the name in the code.',
      'Call the function again (or wait for its next start) and check that this incident clears.',
    ],
    fields: [['name', 'Variable name'], ['deploy_env', 'Reported by'], ['reported_at', 'Reported at']],
    notes: SECRET_NOTES,
  },
  ENV_PUBLIC_PREFIX_SECRET: {
    title: 'A secret may be visible to everyone who opens your site',
    observed: 'Your app reported a setting whose name starts with a browser-visible prefix and reads like a secret. Only the name was sent.',
    causes: [
      'The variable was given a public prefix (NEXT_PUBLIC_, VITE_ or similar) so that code in the browser could read it, which also publishes its value.',
      'The value behind the name may be harmless: Signal judges the name only and never sees the value.',
    ],
    steps: [
      'Look at what the value is. If it is a secret, treat it as leaked: create a new one at the provider and revoke the old one.',
      'Rename the variable without the public prefix and use it only in server code (a route handler or server function).',
      'Deploy again, then close this incident.',
    ],
    fields: [['name', 'Variable name'], ['deploy_env', 'Reported by'], ['reported_at', 'Reported at']],
  },
  ENV_URL_SUSPECT: {
    title: 'A web address in your settings looks wrong for where the app runs',
    observed: 'Your app reported the host name and scheme of an address in its settings. Signal never sees the path or the value, and cannot see the address registered at your payment or email provider.',
    causes: [
      'A local or tunnel address was left over from development.',
      'A preview address was used where the published address belongs.',
      'The address uses http where https is needed.',
    ],
    steps: [
      'Change the setting with the label shown to your published https address, for this deployment.',
      'Check the matching address at the provider by hand (webhook endpoint, redirect address): Signal cannot read it.',
      'Deploy or restart, so the app reports the new address and this incident clears.',
    ],
    fields: [['label', 'Setting'], ['host', 'Host name'], ['reason', 'Why it looks wrong'], ['deploy_env', 'Reported by'], ['reported_at', 'Reported at']],
  },
  ENV_OAUTH_MISMATCH: {
    title: 'Your sign-in redirect settings do not match each other',
    observed: 'The redirect addresses you entered in Signal include none that fits the app address you entered. This compares your entries only: Signal has not looked at your sign-in provider.',
    causes: [
      'The redirect address at the provider still points at a development or preview address.',
      'http was registered where the app uses https, or www is present on one side only.',
      'The path differs, sometimes only by a slash at the end.',
    ],
    steps: [
      'At your sign-in provider, add the exact redirect address your app sends: scheme, host and path.',
      'Set the same address in your app’s settings for the published site, then deploy.',
      'Update the entries in Signal to match, and try signing in yourself.',
    ],
    fields: [['app_origin', 'Your app'], ['registered', 'Registered address'], ['reason', 'What does not match']],
  },
  PROC_INCOMPLETE: {
    title: 'A webhook started processing and never finished',
    observed: 'A delivery started, and no finish report arrived before the deadline.',
    causes: [
      'The handler crashed or hit the host\'s time or memory limit before it could report.',
      'The finish report was lost on the way (the details below say if Signal also saw dropped reports).',
    ],
    steps: [
      'Open your host\'s function logs around the time shown and look for a crash, out-of-memory or timeout.',
      'Send the HTTP response only after the change is saved. Slow extra work can go to a job that is able to run again.',
      'Make sure the Signal wrapper covers the whole handler, including early returns.',
    ],
    fields: [...WEBHOOK_FIELDS, ['age_ms', 'Waited (ms)'], ['deadline_ms', 'Deadline (ms)'], ['sdk_dropped_telemetry', 'Signal saw dropped reports']],
    notes: {
      lovable: 'In Lovable: More → Database → Manage → Edge functions → your function → View logs. On your own Supabase project use the Supabase dashboard.',
      bolt: 'If your handler runs on your own Supabase project, look in the Supabase dashboard: Edge Functions → your function → Logs.',
      claude_code: 'If your handler is a Supabase Edge Function, look in the Supabase dashboard: Edge Functions → your function → Logs.',
      v0: 'Look at the function logs in your Vercel project.',
      replit: 'Look at the deployment logs in Replit.',
    },
  },
  PROC_SLOW: {
    title: 'Handling a webhook takes almost too long',
    observed: 'A handler run took most of the time the provider allows.',
    causes: ['Slow work (a database call, an email, an external API) runs before the response is sent.'],
    steps: [
      'Keep the change that must not be lost, such as a payment or subscription update, before the response. After a 2xx answer the provider does not retry.',
      'Move only work you can afford to lose or redo, such as an email, to the background.',
      'Add a timeout to every outbound call.',
      'Keep the handler safe to repeat, because a provider retry can start while the first run is still going.',
    ],
    fields: [...WEBHOOK_FIELDS, ['duration_ms', 'Handler time (ms)'], ['provider_timeout_ms', 'Provider timeout (ms)']],
    notes: BACKGROUND_NOTES,
  },
  DUP_DOUBLE_PROCESSED: {
    title: 'The same event was handled twice',
    observed: 'More than one delivery of the same verified event finished as processed.',
    causes: [
      'The handler is not idempotent, so a provider retry repeated its side effects.',
      'The first run was slow, and the provider retried while it was still working.',
    ],
    steps: [
      'Store the provider\'s event id with a UNIQUE constraint and skip events that are already stored.',
      'Do the "insert event id" and the business change in the same database transaction. Never mark an event as done before the work: a crash in between would lose it.',
      'Check for effects that already happened twice (for example a payment recorded twice) and correct them.',
      'Answer 2xx quickly so the provider has no reason to retry.',
    ],
    fields: [...WEBHOOK_FIELDS, ['processed_deliveries', 'Deliveries that finished']],
    notes: DUP_NOTES,
  },
  ENV_MODE_MISMATCH: {
    title: 'Test and live are mixed up',
    observed: 'An event\'s live/test mode did not match the environment of the Signal key that reported it.',
    causes: [
      'A test key is used in a live deployment, or the other way round.',
      'A live webhook endpoint points at a preview or test deployment.',
    ],
    steps: [
      'Use the Signal key, provider key and webhook secret that all belong to the same mode.',
      'Check which URL each provider endpoint (test and live) points to.',
      'Preview deployments should use test mode only.',
    ],
    fields: WEBHOOK_FIELDS,
  },
  NET_NO_TIMEOUT: {
    title: 'A call to another service has no time limit',
    observed: 'Your handler called an external API without setting a timeout.',
    causes: ['If that API gets slow, your handler waits until the platform stops it.'],
    steps: [
      'Set a timeout (for example 5 to 10 seconds) on every outbound call.',
      'Handle the timeout error: log it and let the provider retry.',
    ],
    fields: [...WEBHOOK_FIELDS, ...HOST_FIELD],
  },
  NET_TIMEOUT: {
    title: 'A call to another service took too long',
    observed: 'A call from your handler to an external API timed out.',
    causes: ['The external API was slow or down.', 'The timeout is shorter than the API normally needs.'],
    steps: [
      'Check the status page of that API.',
      'Make the handler safe to repeat, so the provider retry can finish the work.',
      'Move slow calls to a background job.',
    ],
    fields: [...WEBHOOK_FIELDS, ...HOST_FIELD, ['ms', 'Waited (ms)']],
    notes: BACKGROUND_NOTES,
  },
  NET_HTTP_ERROR: {
    title: 'Another service answered with an error',
    observed: 'A call from your handler to an external API returned an error status.',
    causes: ['The credentials or request for that API are wrong or expired.', 'The API had a problem at that moment.'],
    steps: [
      'Look at the status code below: 401 or 403 usually means credentials, 4xx a bad request, 5xx a problem on their side.',
      'Check the API key used for that call, and that it matches the environment (test or live).',
      'Retry only on 5xx and 429, with a delay.',
    ],
    fields: [...WEBHOOK_FIELDS, ...HOST_FIELD, ['status', 'HTTP status'], ['ms', 'Time (ms)']],
  },
  NET_SLOW: {
    title: 'Another service is answering slowly',
    observed: 'A call from your handler to an external API succeeded but took long.',
    causes: ['The external API is slow at the moment.'],
    steps: [
      'Check the status page of that API.',
      'Set a timeout that fits and move the call to a background job if it is not needed for the response.',
    ],
    fields: [...WEBHOOK_FIELDS, ...HOST_FIELD, ['ms', 'Time (ms)'], ['threshold_ms', 'Slow threshold (ms)']],
    notes: BACKGROUND_NOTES,
  },
  NET_CORS_PREFLIGHT: {
    title: 'Your API refused the browser’s permission request',
    observed: 'Signal sent the preflight (OPTIONS) request a browser sends before calling your API, and it was not answered with success.',
    causes: [
      'A sign-in check or middleware also runs for OPTIONS requests and answers 401 or 403.',
      'The route has no OPTIONS handler and answers 404 or 405.',
      'A redirect answers the preflight, which browsers refuse.',
    ],
    steps: [
      'Let OPTIONS requests through before any sign-in check.',
      'Answer OPTIONS on this route with status 204 and the Access-Control-Allow-* headers.',
      'Run the check again. This is a check from Signal’s server: also try it in the browser.',
    ],
    fields: CORS_FIELDS,
  },
  NET_CORS_ORIGIN: {
    title: 'Your API does not allow your site’s address',
    observed: 'The answer had no Access-Control-Allow-Origin header for your origin, or a different value.',
    causes: [
      'CORS is not set up on this route, or only for the development address.',
      'The allowed value differs in a small way: a trailing slash, http for https, or www missing.',
    ],
    steps: [
      'Return Access-Control-Allow-Origin with exactly the origin shown, without a trailing slash.',
      'If you allow several origins, pick the matching one per request and send Vary: Origin.',
      'Run the check again.',
    ],
    fields: CORS_FIELDS,
  },
  NET_CORS_CREDENTIALS: {
    title: 'Your API refuses requests that carry sign-in cookies',
    observed: 'The monitor says your page sends credentials, and the answer does not permit that.',
    causes: [
      'Access-Control-Allow-Origin is * , which browsers refuse together with credentials.',
      'Access-Control-Allow-Credentials: true is missing.',
    ],
    steps: ['Name the exact origin instead of * and send Access-Control-Allow-Credentials: true.', 'Run the check again.'],
    fields: CORS_FIELDS,
  },
  NET_CORS_ALLOW: {
    title: 'Your API does not allow this method or header',
    observed: 'The preflight answer did not list the method or a header your page sends.',
    causes: ['Access-Control-Allow-Methods or Access-Control-Allow-Headers is missing an entry, often authorization or content-type.'],
    steps: ['List the method and every header your page sends in those two response headers.', 'Run the check again.'],
    fields: CORS_FIELDS,
  },
  PROC_ROUTE_ERRORS: {
    title: 'One of your API routes is failing',
    observed: 'Your app reported that this route answered with a server error (5xx), or threw, several times in a short period.',
    causes: [
      'An error your code does not catch, often from a missing setting or a failed database write.',
      'A change in the latest deployment.',
      'A service the route calls is failing.',
    ],
    steps: [
      'Open your host’s logs for this route at the time shown and read the first error.',
      'Catch the error, log it, and answer with a clear status.',
      'Deploy and repeat the request. The problem closes once the route answers without server errors.',
    ],
    fields: [...ROUTE_FIELDS, ['errors', 'Server errors'], ['error_code', 'Last error']],
  },
  PROC_ROUTE_SLOW: {
    title: 'An API route is close to its time limit',
    observed: 'Requests to this route took at least 80% of the maximum time you declared for it.',
    causes: ['Slow calls made one after another.', 'A database query without an index.', 'Work that should run after the answer is sent.'],
    steps: ['Time each step of the route and find the slow one.', 'Run independent calls in parallel, or move later work to the background.', 'Raise the time limit only if the work is really needed before answering.'],
    fields: [...ROUTE_FIELDS, ['near_timeout', 'Close to the limit']],
  },
  PROC_ROUTE_INCOMPLETE: {
    title: 'An API request started and never finished',
    observed: 'Your app reported that a request started, and no end was reported within its time limit.',
    causes: [
      'Possibly the platform stopped the function at its time limit.',
      'Possibly the process crashed or restarted.',
      'Possibly only the report was lost on the way to Signal.',
    ],
    steps: ['Look in your host’s logs for a timeout or crash at this time.', 'Set a timeout on every call the route makes.', 'Declare the route’s maximum duration so Signal waits the right time.'],
    fields: [...ROUTE_FIELDS, ['unfinished', 'Never finished']],
  },
  PROC_AUTH_SPIKE: {
    title: 'Sign-in is being refused far more than usual',
    observed: 'The share of requests answered 401 or 403 on this route is far above what it was before.',
    causes: [
      'Possibly a secret or key is missing or different in this deployment.',
      'Possibly the token issuer or audience does not match this address.',
      'Possibly cookies are not sent: check domain, SameSite and Secure, or CORS credentials.',
      'Possibly the server clock differs from the one that issued the token.',
      'Or someone is simply trying wrong credentials.',
    ],
    steps: ['Try to sign in on the deployed app yourself.', 'Compare the sign-in settings of this deployment with the one that works.', 'Read the refusal reason in your host’s logs.'],
    fields: [...ROUTE_FIELDS, ['refused', 'Refused'], ['usual_percent', 'Usual share %']],
  },
  PROC_RESPONSE_SHAPE: {
    title: 'An API route answers in two different shapes',
    observed: 'Answers with the same status class from this route had different structures.',
    causes: ['Two code paths build the answer differently.', 'An error page (HTML) is returned where JSON is expected.', 'Errors are sometimes { error } and sometimes { message }.'],
    steps: ['Build every answer of this route through one helper.', 'Return JSON with the same keys for success, and one error shape for failures.', 'Deploy and call the route again.'],
    fields: [['route', 'Route'], ['deploy_env', 'Deployment'], ['status_class', 'Status class'], ['shapes', 'Shapes seen']],
  },
  NET_UNEXPECTED_REPLY: {
    title: 'An outside API did not answer as your app expects',
    observed: 'Your app compared the reply with what it expects, and they differed twice in a row. Only the status, content type and key names were reported.',
    causes: [
      'The API changed a field, or answers differently for this account or API version.',
      'The call is being refused: an expired key, a limit reached or a wrong address.',
      'The service has a problem of its own.',
    ],
    steps: [
      'Make the same call by hand with a test key and read the reply.',
      'Check the status and the missing key names shown against the API’s current documentation.',
      'Handle the unexpected reply in code, so a change there cannot break your app silently.',
    ],
    fields: [['label', 'Call'], ['host', 'Host'], ['status', 'Status'], ['content_class', 'Reply type'], ['missing', 'Missing keys'], ['extra', 'Unexpected keys'], ['reasons', 'What differed']],
  },
  NET_HTML_REPLY: {
    title: 'An outside API sent a web page where your app expects data',
    observed: 'The reply was HTML, not JSON. Only the status, content type and key names were reported.',
    causes: ['The address is wrong and leads to a website or a sign-in page.', 'An error or maintenance page from the service or a proxy in front of it.', 'A firewall or bot check is answering instead of the API.'],
    steps: ['Open the exact address your app calls (with a test key) and see what the page says.', 'Check the base URL setting for this deployment.', 'Check the content type before parsing the reply, and report a clear error when it is not JSON.'],
    fields: [['label', 'Call'], ['host', 'Host'], ['status', 'Status'], ['content_class', 'Reply type']],
  },
  MON_DOWN_STATUS: {
    title: 'Your web address answered with an error',
    observed: 'The monitored URL answered, but with a status outside the expected ones, on several checks in a row.',
    causes: [
      'A server error in your app (5xx).',
      'A setting that differs between preview and production after a deploy: environment variables, production URLs, authentication, CORS or a redirect.',
      'The URL path is protected or no longer exists (401, 403, 404).',
    ],
    steps: [
      'Open the URL yourself and compare the status with the one below.',
      'Look at your hosting logs for the time of the failed checks.',
      'Compare environment variables and URLs between preview and production.',
      'If the status is correct for this URL, change the expected status of the monitor.',
    ],
    fields: MON_FIELDS,
  },
  MON_SLOW: {
    title: 'Your web address is answering too slowly',
    observed: 'The monitored URL answered correctly but slower than the latency limit you set, on several checks in a row.',
    causes: ['A cold start, a slow database query or a slow external call behind this URL.'],
    steps: [
      'Compare the response time below with your limit.',
      'Look at your hosting logs and database for slow work at that time.',
      'If the limit is too strict for this URL, raise it.',
    ],
    fields: MON_FIELDS,
  },
  MON_ASSERT_FAIL: {
    title: 'Your web address answered, but not with what you expected',
    observed: 'The monitored URL answered with an expected status, but a value in its JSON did not match a check you set.',
    causes: ['The response format changed.', 'The app is up but returns an error object or empty data.'],
    steps: [
      'Open the URL yourself and compare the JSON with the assertion that failed.',
      'Fix the response, or change the assertion if the new format is right.',
    ],
    fields: MON_FIELDS,
  },
  MON_DNS: {
    title: 'Your web address could not be found',
    observed: 'Signal could not find an address for the host of the monitored URL.',
    causes: ['The domain is misspelled, expired, or its DNS records were removed or have not spread yet.'],
    steps: [
      'Check the spelling of the host in the monitor.',
      'Check the DNS records and the domain renewal at your registrar.',
    ],
    fields: MON_FIELDS,
  },
  MON_TLS: {
    title: 'The secure (https) connection failed',
    observed: 'Signal could not set up a secure (HTTPS) connection to the monitored URL.',
    causes: ['The certificate has expired, is for another name, or the certificate chain is incomplete.'],
    steps: [
      'Open the URL in a browser and look at the certificate.',
      'Renew or reissue the certificate, and serve the full chain.',
    ],
    fields: MON_FIELDS,
  },
  MON_UNREACHABLE: {
    title: 'Your web address did not answer',
    observed: 'Signal could not connect to the monitored URL, or got no answer in time, on several checks in a row.',
    causes: [
      'The app is down or crashed.',
      'A firewall or hosting setting blocks outside requests.',
      'The app needs longer than the monitor timeout to answer (for example a slow start).',
    ],
    steps: [
      'Check that the app is running and the URL is reachable from outside your network.',
      'Look at your hosting logs and status page for that time.',
      'If a slow start is normal, raise the monitor timeout (within the allowed limit).',
    ],
    fields: MON_FIELDS,
  },
  MON_RESPONSE: {
    title: 'The answer from your web address could not be read',
    observed: 'The monitored URL answered, but Signal could not use the response (too large, too many redirects, or not valid JSON where checks need JSON).',
    causes: ['The URL returns a page or a redirect chain instead of a small JSON health response.'],
    steps: [
      'Point the monitor at a small JSON health endpoint.',
      'Avoid redirect loops, and keep the response under 256 KB.',
    ],
    fields: MON_FIELDS,
  },
  MON_BLOCKED: {
    title: 'This web address cannot be checked',
    observed: 'Signal did not check this URL because it points to a private or internal address. This is not an outage.',
    causes: [],
    steps: ['Use a public address. Signal only checks public URLs.'],
    fields: MON_FIELDS,
  },
  MON_INTERNAL: {
    title: 'Signal could not run the check (our problem, not yours)',
    observed: 'This check could not finish because of a problem on Signal\'s side, not with your API.',
    causes: [],
    steps: ['Nothing to fix in your app. Signal does not alert you for its own failures.'],
    fields: MON_FIELDS,
  },
  MON_FAILED: {
    title: 'A web address check failed',
    observed: 'The monitored URL failed its checks several times in a row.',
    causes: ['Signal could not tell which part failed from the data it has.'],
    steps: ['Open the latest check result and read the status, error and assertions shown.', 'Look at your hosting logs for that time.'],
    fields: MON_FIELDS,
    generic: true,
  },
  CFG_NOT_RECEIVING: {
    title: 'Signal has not heard from your app yet',
    observed: 'No connection check and no webhook has arrived with this key.',
    causes: ['The SDK is not installed or not deployed.', 'The key or ingest URL is missing, or belongs to the other environment.'],
    steps: ['Set SIGNAL_API_KEY and SIGNAL_INGEST_URL on the server and redeploy.', 'Call monitor.ping() from the deployed app.'],
    fields: [['events', 'Webhooks in the window'], ['last_ping', 'Last connection check'], ['last_event', 'Last webhook']],
  },
  CFG_SIGNATURE_UNVERIFIED: {
    title: 'Some webhooks were trusted without a security check',
    observed: 'In the window some webhooks were rejected by the signature check, or processed without one.',
    causes: ['A wrong or missing signing secret, or the body was parsed before verification.', 'A handler that never calls the verifier.'],
    steps: ['Wrap your provider verification in ctx.verify() in every webhook handler.', 'Check that the signing secret matches this endpoint and mode.'],
    fields: [['verified', 'Verified'], ['rejected', 'Rejected'], ['unchecked', 'Not checked']],
  },
  CFG_MODE_MIXED: {
    title: 'Test and live are mixed up',
    observed: 'Some events carried a mode that does not match the environment of the key.',
    causes: ['A provider test endpoint points at the live app, or the other way round.', 'The wrong Signal key is configured.'],
    steps: ['Use the test key where your provider runs in test mode and the live key in live mode.', 'Check which provider endpoint calls this deployment.'],
    fields: [['checked', 'Events with a mode'], ['mismatched', 'Mismatched']],
  },
  CFG_NO_TIMEOUT: {
    title: 'Calls to other services have no time limit',
    observed: 'Some outbound calls were made without a timeout.',
    causes: ['A call that hangs keeps the handler open until the provider gives up.'],
    steps: ['Pass timeoutMs to ctx.fetch() (or an AbortSignal) on every outbound call.'],
    fields: [['calls', 'Outbound calls'], ['without_timeout', 'Without timeout']],
  },
  CFG_OUTCOME_MISSING: {
    title: 'No webhook run reported how it ended',
    observed: 'Webhooks started, but none reported how it ended.',
    causes: ['The handler is not wrapped by monitor.webhook().', 'The runtime stops the function before the report is sent.'],
    steps: ['Wrap the whole handler in monitor.webhook().', 'On serverless, pass waitUntil or use the await delivery mode.'],
    fields: [['finished', 'Finished runs'], ['without_outcome', 'Without outcome']],
  },
  CFG_INCOMPLETE: {
    title: 'A webhook run never finished',
    observed: 'At least one open incident says a webhook handler started and did not finish in time.',
    causes: ['A crash or timeout in the handler, or the report was lost.'],
    steps: ['Open the incident and follow its steps.', 'Resolve it once the cause is fixed.'],
    fields: [['open_incomplete', 'Open incidents'], ['finished', 'Finished runs']],
  },
  CFG_GATEWAY_BLOCKED: {
    title: 'Requests may be refused before your code runs',
    observed: 'The last endpoint check of your webhook URL was answered with 401 or 403.',
    causes: ['A Supabase Edge Function asks for a login token by default, and providers do not send one.', 'Your own code answers 401 or 403 to a plain GET.'],
    steps: ['Set verify_jwt = false for this function in supabase/config.toml (or deploy with --no-verify-jwt) and keep your own signature check.', 'Press Check again, or send a test event from the provider.'],
    fields: [['probe_status', 'Endpoint check status'], ['verified', 'Verified webhooks']],
  },
  CFG_WRITES_BLOCKED: {
    title: 'A database write is blocked or changes nothing',
    observed: 'At least one open incident says a database write was refused or changed no rows.',
    causes: ['The write uses the public key, so row-level security blocks it or hides the row.', 'The filter matches no row.'],
    steps: ['Use the admin key (service role or secret key) for webhook writes, on the server only.', 'Open the incident, fix the cause and resolve it.'],
    fields: [['blocked', 'Open incidents'], ['confirmed', 'Writes that changed rows']],
  },
  CFG_ENV_MISSING: {
    title: 'A required setting is not set',
    observed: 'Your function reported that at least one setting it lists has no value.',
    causes: ['The secret was never added to the deployed project, or its name differs from the one the code reads.'],
    steps: ['Set the missing secret for this project, then call the function again.', 'The incident for it shows the name.'],
    fields: [['missing', 'Missing'], ['checked', 'Settings checked']],
  },
  CFG_NOT_IDEMPOTENT: {
    title: 'The same event was applied more than once',
    observed: 'At least one open incident says one event finished processing more than once.',
    causes: ['The handler does not remember which events it already applied.'],
    steps: ['Save the event id and make the change in one transaction, and skip ids already saved.', 'Open the incident, correct what was applied twice and resolve it.'],
    fields: [['open_incidents', 'Open incidents'], ['repeats_skipped', 'Repeats skipped']],
  },
  CFG_ADDRESS_NOT_PUBLIC: {
    title: 'A deployed setting points at a local or preview address',
    observed: 'At least one open incident says an address your deployed app reported is not a public production address.',
    causes: ['A value copied from a local .env file.', 'A preview deployment’s address used in production.'],
    steps: ['Open the incident to see the setting name and host.', 'Set the public address for that deployment and deploy again.'],
    fields: [['checked', 'Addresses checked'], ['open_incidents', 'Open incidents']],
  },
  CFG_ROUTE_TOO_SLOW: {
    title: 'An API route is slow or does not finish',
    observed: 'At least one open incident says a route keeps running close to its time limit, or started and never reported an end.',
    causes: ['A call to a database or outside service with no timeout.', 'Work that should run after the response or in a background job.'],
    steps: ['Open the incident to see the route.', 'Add timeouts to the calls it makes, or move slow work out of the request.'],
    fields: [['requests', 'Requests in the window'], ['open_incidents', 'Open incidents']],
  },
  CFG_CORS_BLOCKED: {
    title: 'A browser would refuse your website’s calls to your API',
    observed: 'A CORS check of this environment is failing.',
    causes: ['Your website’s address is not in the API’s allowed list.', 'The preflight (OPTIONS) request is stopped by sign-in middleware.'],
    steps: ['Open the CORS check on the API monitors page and read what differed.', 'Change the API’s CORS settings and deploy again.'],
    fields: [['passing', 'Checks passing'], ['failing', 'Checks failing']],
  },
  CFG_REDIRECT_MISMATCH: {
    title: 'Your sign-in redirect settings do not match your website',
    observed: 'None of the redirect addresses you entered fits your production website address.',
    causes: ['A local or preview address registered instead of the production one.', 'A different host, http instead of https, or a changed path.'],
    steps: ['Compare the addresses under Settings → Sign-in redirects with your provider’s settings.', 'Register the production address at the provider, then update Signal.'],
    fields: [],
  },
  CFG_SIGNIN_FAILING: {
    title: 'More requests than usual are refused at sign-in',
    observed: 'At least one open incident reports a jump in 401 or 403 answers.',
    causes: ['A secret, issuer or audience that differs on the deployed app (hypothesis).', 'Cookie domain, SameSite or Secure settings, or CORS without credentials (hypothesis).'],
    steps: ['Open the incident to see the route and the release.', 'Compare the sign-in settings of that deployment with the one that works.'],
    fields: [['requests', 'Requests in the window'], ['open_incidents', 'Open incidents']],
  },
  CFG_RESPONSE_MIXED: {
    title: 'An API route answers in more than one shape',
    observed: 'At least one open incident says one route answers successful or failed requests in different forms.',
    causes: ['Different code paths build the answer differently.', 'An error page from a framework or proxy instead of your JSON.'],
    steps: ['Open the incident to see the route and shapes.', 'Return one form for success and one for errors.'],
    fields: [['routes', 'Routes checked'], ['open_incidents', 'Open incidents']],
  },
};
