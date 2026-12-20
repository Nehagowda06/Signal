// The nine guided problems of P2.8. Static wording is ours; live evidence is what Signal already recorded for this
// project and environment. Advice is general: it says what to check, never what is wrong.

export const TROUBLES = [
  { id: 'stripe-webhook', title: 'Stripe webhook not working', symptom: 'You expect Stripe events and see no effect.', kinds: [], runs: 'stripe',
    checks: ['In Stripe, open Developers → Webhooks and check the endpoint URL points at your deployed function, in the same mode (test or live) as your keys.', 'Check the event types you rely on are selected for that endpoint.', 'Look at the endpoint’s recent deliveries in Stripe: the status code there is what your app answered.'] },
  { id: 'paid-not-updated', title: 'Payment succeeded but the subscription did not update', symptom: 'Stripe shows the payment; your app still shows the old plan.', kinds: ['payment_not_applied', 'failed'], provider: 'stripe',
    checks: ['Check your handler handles the event type Stripe actually sends for this payment.', 'Check the database write runs inside the handler and its error is not ignored.', 'Write with the service role (or secret) key: with the public key, row-level security can make an update change no rows and report no error.', 'Name the step that applies the change, so Signal can tell when it did not run (Settings → Required steps).'] },
  { id: 'supabase-not-triggering', title: 'Supabase webhook function never runs', symptom: 'The provider sends, but your function’s code does not start.', kinds: [], runs: 'latest',
    checks: ['A Supabase Edge Function requires a Supabase token unless verify_jwt = false. Providers send none, so the request is refused before your code runs.', 'Check the function is deployed and the URL ends in /functions/v1/<your-function>.', 'Open the function’s logs in Supabase: no entry at all means the request never reached it.'] },
  { id: 'db-not-updating', title: 'Webhook received but the database did not change', symptom: 'The event arrives; the row stays as it was.', kinds: ['failed', 'incomplete', 'payment_not_applied', 'email_status_not_applied'],
    checks: ['Read the error returned by each database call: the Supabase client returns it instead of throwing.', 'Check the number of rows changed. Zero usually means the filter matched nothing or row-level security hid the row.', 'Answer with an error status when the write fails, so the provider sends the event again.'] },
  { id: 'signature', title: 'Signature verification failed', symptom: 'Requests are rejected as not genuine.', kinds: ['signature_invalid', 'unverified'], runs: 'invalid',
    checks: ['Use the signing secret of this exact endpoint. Test, live and command-line forwarder secrets all differ.', 'Verify the raw body (await req.text()) before anything parses it as JSON.', 'In Edge Functions use the async verifier (for Stripe: constructEventAsync).'] },
  { id: 'duplicates', title: 'Duplicate webhook events', symptom: 'The same event arrives, or is applied, more than once.', kinds: ['double_processed'], runs: 'duplicates',
    checks: ['Providers deliver an event more than once by design: your handler must recognise it.', 'Record the event id and make the change in one transaction. Do not mark it done before doing the work.', 'A run that skips a repeat is correct behaviour, not a fault.'] },
  { id: 'returns-500', title: 'Edge Function returning 500', symptom: 'The provider shows your endpoint failing with a server error.', kinds: ['failed', 'incomplete'], runs: 'serverErrors',
    checks: ['Open the function’s logs at the time of the failure and find the first error.', 'Check every secret the function reads is set for the deployed project.', 'Check calls to other services have a timeout and their errors are handled.'] },
  { id: 'returns-400', title: 'Webhook endpoint returning 400', symptom: 'The provider shows your endpoint refusing the request.', kinds: ['signature_invalid'], runs: 'badRequests',
    checks: ['A 400 is often a failed signature check: see “Signature verification failed”.', 'Check the handler does not require a header or field the provider does not send.', 'Check the endpoint’s event types match what the handler expects.'] },
  { id: 'env-vars', title: 'Missing Supabase environment variables', symptom: 'It works locally and fails once deployed.', kinds: ['env_var_missing'],
    checks: ['Set each secret in Supabase (dashboard, or supabase secrets set NAME=value). A local .env file is not deployed.', 'Compare the names character by character with what the code reads.', 'List the names your function needs with monitor.requireEnv([...]), so Signal reports a missing one.'] },
];

// Workflows B and C (P3.8, P4.8). Same rule: advice says what to check, never what is wrong.
export const APP_TROUBLES = [
  { id: 'api-500', title: 'API route returning 500', symptom: 'A page or request fails with a server error.', kinds: ['route_errors'],
    checks: ['Open your host’s logs at the time of the failure and read the first error, not the last.', 'Check every variable the route reads is set for that deployment: preview and production are separate.', 'Check calls to a database or outside service have their errors handled and a timeout.'] },
  { id: 'timeouts', title: 'Requests time out in production', symptom: 'Fine locally; deployed, the request hangs or the platform stops it (Vercel answers 504).', kinds: ['route_incomplete', 'route_slow', 'outbound_timeout', 'outbound_slow', 'outbound_no_timeout'],
    checks: ['Find the slowest call the route makes and give it a timeout.', 'Move work the caller does not wait for after the response (Next.js: after()) or into a background job.', 'Compare the route’s time limit on your host with how long it really takes.'] },
  { id: 'cors', title: 'CORS error after deployment', symptom: 'The browser console says the request was blocked by CORS.', kinds: ['cors_misconfig'],
    checks: ['The API must answer with your website’s exact address: scheme, host and port, no trailing slash.', 'The preflight (OPTIONS) request must succeed without sign-in.', 'List every header your page sends, and allow cookies only for a named address, never *.', 'Add a CORS check on the API monitors page to watch it.'] },
  { id: 'redirect-mismatch', title: 'Sign-in redirect does not match', symptom: 'The sign-in provider refuses with a redirect URI mismatch.', kinds: ['oauth_config_inconsistent'],
    checks: ['The address registered at the provider must match the one your app sends, character for character.', 'Register the production address: preview and localhost addresses differ.', 'Enter both under Settings → Sign-in redirects. Signal compares what you enter; it cannot see the provider.'] },
  { id: 'works-locally', title: 'It works locally but not in production', symptom: 'The same code behaves differently once deployed.', kinds: ['env_var_missing', 'config_url_suspect', 'env_public_secret'],
    checks: ['A local .env file is not deployed: set each variable on the host, then deploy again.', 'Look for localhost or preview addresses in the deployed settings.', 'Anything named NEXT_PUBLIC_ is visible in the browser and fixed when the app is built.', 'With Supabase, check the project address and key belong to the production project.'] },
  { id: 'sign-in-failing', title: 'Users suddenly cannot sign in', symptom: 'Requests answer 401 or 403 more than before.', kinds: ['auth_failure_spike'],
    checks: ['Check the sign-in secret, issuer and audience of that deployment.', 'Check the cookie’s domain, SameSite and Secure settings on the real address.', 'If the call comes from another address, check CORS allows credentials.', 'Check what changed in the release shown on the incident.'] },
  { id: 'outside-api', title: 'An outside API stopped answering as expected', symptom: 'A feature that depends on another service breaks without an error of yours.', kinds: ['third_party_unexpected', 'outbound_http_error'],
    checks: ['Make the same call by hand with a test key and read the status and reply.', 'Check the service’s status page and whether a key expired or a limit was reached.', 'Check the content type before reading the reply as JSON.'] },
  { id: 'watch-api', title: 'See failed API requests', symptom: 'You want to know when your API fails before a user tells you.', kinds: ['route_errors', 'route_incomplete', 'monitor_down'],
    checks: ['Wrap your routes with monitor.route(), monitor.express() or monitor.fastify(): they appear on the API monitors page.', 'Add a monitor for your public address, so you hear about it when nothing answers at all.', 'Turn on email for those incidents under Settings.'] },
  { id: 'watch-webhooks', title: 'Watch webhook processing', symptom: 'You want to know each webhook was received and finished.', kinds: ['failed', 'incomplete', 'slow'],
    checks: ['Wrap the handler with monitor.webhook() so a start and an end are reported.', 'Name the step that applies the change, and add it under Settings → Required steps.', 'Every run is listed under Events.'] },
  { id: 'duplicate-requests', title: 'The same action happens twice', symptom: 'A record or charge appears more than once.', kinds: ['double_processed'],
    checks: ['For webhooks, Signal reports an event that was applied twice: see “Duplicate webhook events”.', 'Signal does not yet detect repeated calls from your own users to your API.', 'Protect such an action with a unique key in the database, not by checking first and then writing.'] },
  { id: 'ready', title: 'Is my app ready for real users?', symptom: 'You are about to launch.', kinds: [],
    checks: ['Open your project’s setup and run the health check (step 04).', '“Not sure” means Signal has not seen enough: it is not a pass.', 'Make one test payment and one failing request on the deployed app and confirm both show up.'] },
];

/** What the page asks the server for, next to the open incidents. Test events sent from Setup are left out. */
export const RUN_QUERIES = {
  latest: {},
  stripe: { provider: 'stripe' },
  invalid: { signature: 'invalid' },
  failed: { outcome: 'failed' },
  duplicates: { outcome: 'skipped_duplicate' },
};

const RUNS = {
  latest: { heading: 'Latest event recorded', from: runs => runs.latest.slice(0, 1) },
  stripe: { heading: 'Latest Stripe event recorded', from: runs => runs.stripe.slice(0, 1) },
  invalid: { heading: 'Recent requests with a bad signature', from: runs => runs.invalid },
  duplicates: { heading: 'Recent repeats your handler skipped', from: runs => runs.duplicates },
  serverErrors: { heading: 'Recent runs that answered 5xx', from: runs => runs.failed.filter(run => run.httpStatusReturned >= 500) },
  badRequests: { heading: 'Recent runs that answered 400', from: runs => [...runs.invalid, ...runs.failed].filter(run => run.httpStatusReturned === 400) },
};

/** The part of what was loaded that bears on one problem. `subjectKey` starts with the provider name. */
export function evidenceFor(trouble, { incidents, runs }) {
  const matching = incidents.filter(incident => trouble.kinds.includes(incident.kind)
    && (!trouble.provider || incident.subjectKey === trouble.provider || incident.subjectKey.startsWith(`${trouble.provider}:`)));
  const source = trouble.runs ? RUNS[trouble.runs] : null;
  return { incidents: matching.slice(0, 3), more: Math.max(0, matching.length - 3), heading: source?.heading ?? null, runs: source ? source.from(runs).slice(0, 3) : [] };
}
