// Runtime proof (P2.1), shared by both import paths. It only shows that telemetry leaves an Edge Function.
// It checks NO signature, so Signal reports it as "unverified". Do not copy it as a webhook handler.
interface Ctx {
  step<T>(name: string, fn: () => T | Promise<T>): Promise<T>;
}
interface Monitor {
  readonly enabled: boolean;
  webhook(options: { provider: 'custom:proof' }, handler: (ctx: Ctx, req: Request) => Promise<Response>): (req: Request) => Promise<Response>;
}

export function proofHandler(createMonitor: (options: { getEnv: (name: string) => string | undefined }) => Monitor): (req: Request) => Promise<Response> {
  const monitor = createMonitor({ getEnv: (name) => Deno.env.get(name) }); // reads SIGNAL_API_KEY, SIGNAL_INGEST_URL
  return monitor.webhook({ provider: 'custom:proof' }, async (ctx) => {
    await ctx.step('proof_step', () => 1);
    return Response.json({ ok: true, monitoring: monitor.enabled });
  });
}
