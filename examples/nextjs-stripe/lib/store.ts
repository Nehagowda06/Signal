// The one database write of this example: change the subscription and mark the event as done in ONE transaction.
// Uses the SQL function `apply_stripe_event` (README: Database) through Supabase's REST address: no extra package needed.
// Another database? Keep the shape: insert the event id (unique) and make the change in the same transaction.
//
// Safe to retry: a crash in the middle leaves nothing behind, so Stripe's next try does the work. Two deliveries at the same
// time: one applies it, the other gets 'duplicate'.
export type Applied = 'applied' | 'duplicate' | 'stale';

export interface Change { eventId: string; eventType: string; createdAt: number; customer: string; status: string }

export async function applyStripeEvent(change: Change): Promise<Applied> {
  const key = process.env.SUPABASE_SECRET_KEY!; // server only: it skips row security
  const answer = await fetch(`${process.env.SUPABASE_URL!}/rest/v1/rpc/apply_stripe_event`, {
    method: 'POST',
    headers: { apikey: key, 'content-type': 'application/json' },
    body: JSON.stringify({
      p_event_id: change.eventId,
      p_event_type: change.eventType,
      p_event_at: new Date(change.createdAt * 1000).toISOString(),
      p_customer: change.customer,
      p_status: change.status,
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(5000),
  });
  if (!answer.ok) throw new Error(`database write failed (${answer.status})`); // → 500, Stripe retries
  const result: unknown = await answer.json();
  if (result !== 'applied' && result !== 'duplicate' && result !== 'stale') throw new Error('unexpected database answer');
  return result;
}
