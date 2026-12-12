-- Tables and one function for the Stripe webhook example. Apply with `supabase db push` (or paste into the SQL editor).
-- Rename the columns to fit your app; keep the shape: the state change and the "this event is done" marker in ONE transaction.

create table public.stripe_events (
  event_id     text primary key,
  event_type   text not null,
  processed_at timestamptz not null default now()
);

create table public.subscriptions (
  stripe_customer_id text primary key,
  status             text not null,
  last_event_at      timestamptz not null
);

-- RLS on with no policies: the browser keys (anon, authenticated) can read and write nothing. The secret key bypasses RLS.
alter table public.stripe_events enable row level security;
alter table public.subscriptions enable row level security;
revoke all on public.stripe_events, public.subscriptions from anon, authenticated;
grant select, insert on public.stripe_events to service_role;
grant select, insert, update on public.subscriptions to service_role;

-- Applies one Stripe event. Returns 'applied', 'duplicate' (this event was already applied) or 'stale' (a newer event already
-- set the state: Stripe does not promise delivery order).
-- Safe to retry: marker and change commit together or not at all, so a crash in the middle leaves nothing behind and Stripe's
-- retry does the work. A second delivery running at the same time waits on the primary key, then returns 'duplicate'.
create function public.apply_stripe_event(p_event_id text, p_event_type text, p_event_at timestamptz, p_customer text, p_status text)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  n integer;
begin
  insert into public.stripe_events (event_id, event_type) values (p_event_id, p_event_type) on conflict (event_id) do nothing;
  get diagnostics n = row_count;
  if n = 0 then
    return 'duplicate';
  end if;

  insert into public.subscriptions as s (stripe_customer_id, status, last_event_at) values (p_customer, p_status, p_event_at)
  on conflict (stripe_customer_id) do update set status = excluded.status, last_event_at = excluded.last_event_at
    where s.last_event_at <= excluded.last_event_at;
  get diagnostics n = row_count;
  return case when n = 0 then 'stale' else 'applied' end;
end
$$;

-- Without this, anyone holding the public anon key could call the function and grant themselves a subscription.
revoke execute on function public.apply_stripe_event(text, text, timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.apply_stripe_event(text, text, timestamptz, text, text) to service_role;
