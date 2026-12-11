// Product constants (config const, never hardcode elsewhere). Names confirmed by user 2026-12-10.
export const PRODUCT = { name: 'Signal', slug: 'signal', keyPrefix: 'sig', emailSenderName: 'Signal Alerts' } as const;

export const WORKFLOWS = ['supabase', 'vercel', 'custom'] as const;
export type Workflow = (typeof WORKFLOWS)[number];

export const ENV_KINDS = ['test', 'live'] as const;
export type EnvKind = (typeof ENV_KINDS)[number];
