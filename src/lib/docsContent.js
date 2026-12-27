// The public user guide (/docs). Plain data: DocsGuide.jsx only lays it out. Labels in quotes or bold steps must match the
// dashboard word for word, and every number is a default from packages/shared/src/config.ts: change both together.

export const DOC_SECTIONS = [
  {
    id: 'what-signal-does', title: 'What Signal does',
    intro: 'Your app can work in a demo and then fail quietly for real users. A customer pays and stays on the free plan. An email is delivered and your app never records it. Signal watches what happens inside your app and tells you in plain words.',
    points: [
      ['Webhooks', 'Did your app receive the event, check who sent it, do the work and finish? This covers Stripe, Resend, GitHub and your own webhooks.'],
      ['Web addresses', 'Signal visits a public address on a schedule and tells you when it stops working or gets slow.'],
      ['Settings', 'Missing secrets, wrong addresses, blocked browser calls (CORS) and sign-in redirects that do not match.'],
    ],
    note: 'Signal does not change your app or your data. If Signal is down, your app keeps working.',
  },
  {
    id: 'quick-start', title: 'Quick start',
    intro: 'About ten minutes. You need an app that is already online and a way to add secrets to it.',
    steps: [
      ['Create your account', 'Sign up with your email, then enter the 6-digit code we send you. The code works for 15 minutes. If you do not see it, check your spam folder.'],
      ['Create a project', 'One project is one app. Give it a name and pick the setup closest to yours: Supabase, Vercel or a custom backend. The setup type cannot be changed later.'],
      ['Create a test key', 'In step 02 of the project setup, press “Create test key” and copy it. You see it only once.'],
      ['Save two secrets where your app runs', 'SIGNAL_API_KEY is the key you just copied. SIGNAL_INGEST_URL is the address shown next to it.'],
      ['Let your AI builder connect it', 'Press “Copy prompt for your AI builder” and paste it into Lovable, Bolt, v0, Cursor, Claude Code or Replit. Your key is not in the prompt.'],
      ['Publish your app, then test it', 'Make a test payment or send a test event. Step 03 shows when Signal has received it.'],
      ['Run the health check', 'Step 04 lists what looks good and what to fix. “Not sure” means Signal has not seen enough yet.'],
    ],
    note: 'Never paste a key or secret into an AI chat. Add it in your host’s own settings.',
  },
  {
    id: 'where-secrets-go', title: 'Where to save the two secrets',
    intro: 'It depends on where your app runs. After you add or change a secret, publish or deploy again.',
    table: {
      head: ['Your app', 'Where to add them'],
      rows: [
        ['Lovable', 'More → Secrets → Add secret'],
        ['Bolt', 'Database icon → Secrets'],
        ['Your own Supabase project', 'Supabase dashboard → Edge Functions → Secrets'],
        ['Vercel or v0', 'Project → Settings → Environment Variables. Preview and Production are separate.'],
        ['Replit', 'Tools → Setup → Secrets, and again for the published app'],
        ['Your own server', 'The settings page of your host, or its environment file. Never commit that file.'],
      ],
    },
  },
  {
    id: 'add-the-code', title: 'Add the code yourself',
    intro: 'You can skip this if your AI builder did it. Setup shows the full code for your stack. The idea is the same everywhere: wrap your webhook handler, and name the step that matters.',
    code: {
      file: 'webhook handler (Node)',
      text: `import { createMonitor } from '@signal-sdk/monitor';

const monitor = createMonitor({ getEnv: (name) => process.env[name] });

export const POST = monitor.webhook({ provider: 'stripe' }, async (ctx, req) => {
  const body = await req.text();                       // raw body first
  const event = await ctx.verify(() => checkStripeSignature(body, req)); // your check
  await ctx.step('apply_payment', () => savePayment(event));             // your work
  return new Response('ok');
});`,
    },
    points: [
      ['ctx.verify', 'Runs your own signature check and reports if it passed.'],
      ['ctx.step', 'Names a piece of work, so Signal can tell when it failed or never ran.'],
      ['ctx.skippedDuplicate()', 'Call it when you have already handled this event. A skipped repeat is good, not a problem.'],
    ],
  },
  {
    id: 'test-and-live', title: 'Test and Live',
    intro: 'Every project has two separate sides. Keys, events, incidents and alert rules are never mixed.',
    points: [
      ['Test', 'For trying things out, with your provider’s test mode. Alert emails are off here until you turn them on.'],
      ['Live', 'For real users. Create a separate live key and save it only in your real app. Most alert emails are on from the start.'],
    ],
    note: 'Seeing no data? Check the Test / Live switch at the top of the dashboard first.',
  },
  {
    id: 'incidents', title: 'When something breaks',
    intro: 'Signal opens an incident. One problem is one incident: if it happens again while the incident is open, the count goes up.',
    steps: [
      ['Open the incident', 'Go to Incidents and press “How to fix”. You see what happened, what may have caused it and what to do.'],
      ['Copy the fix prompt', 'Pick your AI builder, press “Copy fix prompt” and paste it into its chat. Read the change before you accept it.'],
      ['Publish and try again', 'Send the same event again, or repeat the action that failed.'],
      ['Mark it resolved', 'Some incidents close by themselves when Signal sees the problem is gone. Close the others with “Mark resolved”. If the problem comes back, a new incident opens.'],
    ],
    note: '“Confirmed” means Signal saw it happen. “Likely cause” is its best explanation, not a fact.',
  },
  {
    id: 'alert-emails', title: 'Alert emails',
    intro: 'Get an email when a problem starts, and one more when it is over.',
    steps: [
      ['Add an address', 'Settings → Alert emails → “Add recipient”. A project can have up to 5.'],
      ['Confirm it', 'The email says who invited you and for which project. Press “Confirm email address” within 48 hours. Nothing else is sent before that.'],
      ['Check that it works', 'Press “Send a test alert”. It should arrive within about two minutes.'],
      ['Choose what sends email', 'Settings → Alert rules. Rules are separate for Test and Live.'],
    ],
    note: 'Not in your inbox? Check your spam folder, open the email and press “Not spam”, so the next ones arrive normally.',
  },
  {
    id: 'watch-an-address', title: 'Watch a web address',
    intro: 'Open API checks and press “Add monitor”. Signal visits the address every 1 to 60 minutes.',
    points: [
      ['What you can check', 'The status code, how long the answer takes, and one value in the answer, for example data.status equals ok.'],
      ['Calls from your website', 'Choose the CORS option to check that your website is allowed to call your API.'],
      ['When you hear about it', 'After two failed checks in a row. One slow answer does not send an email.'],
    ],
    note: 'Only public addresses work. Signal cannot reach localhost or a private network, and it sends no passwords or keys.',
  },
  {
    id: 'your-data', title: 'What Signal stores',
    intro: 'Signal needs to know what happened, not what was in it.',
    table: {
      head: ['Stored', 'Never stored'],
      rows: [
        ['Event id and type, for example invoice.paid', 'The content of the webhook'],
        ['Step names, results and times', 'Card details or customer records'],
        ['A short error message with secrets and emails removed', 'Request headers, passwords or signing secrets'],
        ['Names of the settings your app needs', 'The values of those settings'],
      ],
    },
    note: 'Events are kept for 30 days and resolved incidents for 90. You can delete a project or your whole account under Settings.',
  },
];

export const FAQ = [
  ['I did not get the email. What now?', 'Check your spam folder first and press “Not spam” if it is there. It can take about two minutes to arrive. Still nothing? For an alert address, press “Resend” in Settings → Alert emails (up to 3 confirmation emails a day). For a sign-in code, press “Send a new code”.'],
  ['Why did a problem not send me an email?', 'Check four things: your address says “Confirmed”, the rule for that problem is on, you are looking at the right side (Test emails are off at first), and the same problem did not already send an email in the last hour.'],
  ['Do I need to know how to code?', 'No. The setup gives you a prompt for your AI builder, and every incident has a prompt that asks it to fix the problem. You only need to save two secrets and publish your app.'],
  ['Which apps does it work with?', 'Apps with code that runs on a server: Supabase Edge Functions, Next.js on Vercel, and Node servers such as Express or Fastify. An app that runs only in the browser cannot use the SDK, but you can still watch its web address.'],
  ['Will Signal slow down or break my app?', 'It is built not to. The SDK never throws an error into your code and your own errors stay unchanged. It normally waits at most about two seconds to send a report. If Signal cannot be reached, reports are dropped and your app carries on.'],
  ['I lost my key. Can I see it again?', 'No, a key is shown only once. Create a new one in Settings → API keys, save it in your app, publish, then revoke the old one. Each side (Test and Live) can have two active keys, so you can switch without a gap.'],
  ['I put my key somewhere public. What should I do?', 'Revoke it in Settings → API keys. It stops working right away. Then create a new one. A Signal key can only send reports; it cannot read your data or sign in.'],
  ['Nothing shows up after I connected my app.', 'Check that both secrets are saved, that you published again after saving them, and that the Test / Live switch matches your key. Then open step 03 of the setup: “Webhooks not arriving?” helps you find where it stops.'],
  ['Why does an incident say it happened several times?', 'The same problem came back while the incident was still open, so Signal counts it instead of opening another one.'],
  ['I fixed it, but the incident is still open.', 'Some incidents close only when you say so. If you are sure it is fixed, press “Mark resolved”. If it was not, a new incident opens the next time it happens.'],
  ['How do I stop the emails?', 'Turn off single problems in Settings → Alert rules, or press “Stop emails to this address” in any alert. To start again, remove the address and add it back.'],
  ['Can I share a project with my team?', 'Not yet. A project belongs to one account. You can add teammates as alert recipients, so they get the emails.'],
  ['How much does it cost?', 'Nothing right now. Signal is in testing. Please do not depend on it alone for a business that cannot afford to miss a failure.'],
];
