// Per-builder setup guides for the Supabase workflow (P2.8). Static text: no key, secret or URL of ours is interpolated.
// Menu paths and labels come from each builder's own documentation, read on GUIDE_CHECKED. Where a page does not say something,
// the guide says so: never fill a gap with a guess. Builders change their menus; re-read the sources before editing.
export const GUIDE_CHECKED = '2026-12-12';

const SECRETS = 'SIGNAL_API_KEY, SIGNAL_INGEST_URL, STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET (test-mode Stripe keys first)';
const TEST_EVENT = 'With the Stripe CLI, run: stripe trigger customer.subscription.created. Then open step 03 here, or Events.';

const GUIDES = {
  lovable: {
    steps: [
      ['Add the secrets', `Add ${SECRETS}. Lovable may ask with an “Add secret” form in chat, or open More → Secrets → Add secret. On your own Supabase project, “Manage secrets” opens the Supabase dashboard.`],
      ['Add Signal', 'Give Lovable the prompt above: it loads Signal from npm, so there is no file to add. Lovable’s docs do not say whether Edge Functions can use npm packages (not tried by us).'],
      ['Deploy', 'Lovable deploys Edge functions from chat: ask it to deploy the webhook function with verify_jwt = false. Its docs do not mention that setting, so check it in the code.'],
      ['Point Stripe at it', 'In Stripe (test mode), Developers → Webhooks: add the function’s URL, pick your events, and save the signing secret as STRIPE_WEBHOOK_SECRET.'],
      ['Send a test event', TEST_EVENT],
      ['If it fails, read the logs', 'More → Database → Manage → Edge functions → your function → View logs.'],
    ],
    sources: [['Lovable: secrets', 'https://docs.lovable.dev/features/secrets'], ['Lovable: Stripe', 'https://docs.lovable.dev/integrations/stripe']],
  },
  bolt: {
    steps: [
      ['Add the secrets', `Add ${SECRETS}: database icon in the top menu → Secrets → Name, Value → Save. Only the owner or a team admin can manage them. SUPABASE_ secrets are created for you.`],
      ['Add Signal', 'Give Bolt the prompt above: it loads Signal from npm, so there is no file to add. Bolt’s docs do not say whether server functions can use npm packages (not tried by us). If it will not load, add signal-sdk.mjs in Code view: right-click the function’s folder → New file.'],
      ['Deploy', 'When Bolt asks to apply changes to Supabase, click “Apply changes”. Ask it to set verify_jwt = false for the webhook function; its docs do not mention that setting.'],
      ['Check who registered the Stripe endpoint', 'With Bolt’s Stripe integration, Bolt registers the webhook endpoint itself; its docs do not say where the signing secret is kept, so check the function’s code. Without it, add the endpoint in Stripe yourself.'],
      ['Send a test event', TEST_EVENT],
      ['If it fails, read the logs', 'Bolt’s docs do not say where function logs are. With your own Supabase project, use the Supabase dashboard.'],
    ],
    sources: [['Bolt: secrets', 'https://support.bolt.new/cloud/database/secrets'], ['Bolt: Stripe', 'https://support.bolt.new/integrations/stripe'], ['Bolt: Code view', 'https://support.bolt.new/building/code-view']],
  },
  claude_code: {
    steps: [
      ['Set the secrets yourself', `In your own terminal, never in the AI chat: supabase secrets set NAME=value for ${SECRETS}.`],
      ['Add Signal', 'Give Claude Code the prompt above: it loads Signal from npm, so there is no file to add.'],
      ['Deploy', 'supabase functions deploy <your-function> --no-verify-jwt (or verify_jwt = false in supabase/config.toml).'],
      ['Point Stripe at it', 'In Stripe (test mode), Developers → Webhooks: add https://<project-ref>.supabase.co/functions/v1/<your-function>, and save the signing secret as STRIPE_WEBHOOK_SECRET.'],
      ['Send a test event', TEST_EVENT],
      ['If it fails, read the logs', 'Supabase dashboard → Edge Functions → your function → Logs.'],
    ],
    sources: [['Supabase: function secrets', 'https://supabase.com/docs/guides/functions/secrets']],
  },
};

/** The guide for this project's stack and builder, or null (other workflows are a later phase). */
export function guideFor(workflow, builder) {
  return workflow === 'supabase' && Object.hasOwn(GUIDES, builder) ? GUIDES[builder] : null;
}
