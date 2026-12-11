/**
 * Public-facing workflow and ecosystem metadata.
 * Replace this static registry with a backend/config endpoint when integrations become dynamic.
 * Keep presentation components independent of provider connection state and credentials.
 */
export const ecosystemLogos = [
  { id: 'stripe', name: 'Stripe', kind: 'stripe' },
  { id: 'supabase', name: 'Supabase', kind: 'supabase' },
  { id: 'resend', name: 'Resend', kind: 'resend' },
  { id: 'github', name: 'GitHub', kind: 'github' },
  { id: 'vercel', name: 'Vercel', kind: 'vercel' },
];

export const workflowLogoNames = {
  stripe: 'Stripe', supabase: 'Supabase', resend: 'Resend', github: 'GitHub', vercel: 'Vercel',
  nextjs: 'Next.js', node: 'Node.js', postgres: 'PostgreSQL', firebase: 'Firebase', custom: 'Custom backend',
};

export const supportedWorkflows = [
  {
    id: 'supabase', number: '01', title: 'Supabase + payments & email',
    description: 'For AI-built applications using Supabase Edge Functions, with Stripe payments and optional Resend email events.',
    builders: ['Lovable', 'Bolt.new', 'Claude Code'],
    stack: ['Supabase', 'Stripe', 'Resend'],
    logoKinds: ['supabase', 'stripe', 'resend'],
    coverage: ['Webhook delivery and handler outcomes', 'Edge Function failures and timeouts', 'Database write verification', 'Missing production secrets'],
    phase: 'Workflow A',
    setupSummary: 'Connect your Supabase project and the services that handle payments or email.',
    setupIncludes: ['Supabase Edge Function monitoring', 'Stripe webhook and signature checks', 'Database write outcome verification', 'Optional Resend delivery-to-app checks'],
    setupNext: 'You will connect Supabase first, then add the providers your app actually uses.',
  },
  {
    id: 'vercel', number: '02', title: 'Vercel + Stripe',
    description: 'For Next.js applications created with v0 and deployed to Vercel, including Stripe webhook routes.',
    builders: ['v0', 'Next.js'],
    stack: ['Vercel', 'Stripe'],
    logoKinds: ['vercel', 'nextjs', 'stripe'],
    coverage: ['API route errors and function timeouts', 'Preview vs. production differences', 'Environment variable checks', 'CORS and OAuth redirect checks'],
    phase: 'Workflow B',
    setupSummary: 'Monitor a Next.js application deployed through Vercel, including its Stripe webhook routes.',
    setupIncludes: ['Vercel production and preview environments', 'Next.js API route and timeout monitoring', 'Stripe webhook setup with raw-body verification', 'Production URL, CORS and OAuth checks'],
    setupNext: 'You will identify your deployment and route setup before installing monitoring.',
  },
  {
    id: 'custom', number: '03', title: 'Custom backend + external APIs',
    description: 'For applications built with Cursor, Claude Code or Replit using a custom Node.js backend and external services.',
    builders: ['Cursor', 'Claude Code', 'Replit'],
    stack: ['Node.js', 'PostgreSQL', 'Firebase', 'GitHub', 'External APIs'],
    logoKinds: ['node', 'postgres', 'firebase', 'github', 'custom'],
    coverage: ['Express and Fastify request tracking', 'Response shape and auth failure checks', 'Third-party API response validation', 'GitHub webhook monitoring'],
    phase: 'Workflow C',
    setupSummary: 'Add lightweight monitoring to a custom Node.js backend and the external services it depends on.',
    setupIncludes: ['Express or Fastify request middleware', 'Outbound API status, latency and response checks', 'Authentication failure and response consistency signals', 'GitHub webhook monitoring'],
    setupNext: 'You will choose your backend framework and add the integrations relevant to your app.',
  },
];
