-- Tables and one function for the Resend webhook example. Apply with `supabase db push` (or paste into the SQL editor).
-- Rename the columns to fit your app; keep the shape: the status change and the "this event is done" marker in ONE transaction.

create table public.resend_events (
  event_id     text primary key,          -- the svix-id header
  event_type   text not null,
  processed_at timestamptz not null default now()
);

create table public.email_status (
  email_id      text primary key,         -- the id Resend returned when you sent the mail
  status        text not null,
  last_event_at timestamptz not null
);

-- RLS on with no policies: the browser keys (anon, authenticated) can read and write nothing. The secret key bypasses RLS.
alter table public.resend_events enable row level security;
alter table public.email_status enable row level security;
revoke all on public.resend_events, public.email_status from anon, authenticated;
grant select, insert on public.resend_events to service_role;
grant select, insert, update on public.email_status to service_role;

-- Applies one Resend event. Returns 'applied', 'duplicate' (this event was already applied) or 'stale' (a newer event already
-- set the status: delivery order is not promised). The row is created if the webhook arrives before your app saved it.
-- Safe to retry: marker and change commit together or not at all.
create function public.apply_resend_event(p_event_id text, p_event_type text, p_event_at timestamptz, p_email_id text, p_status text)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  n integer;
begin
  insert into public.resend_events (event_id, event_type) values (p_event_id, p_event_type) on conflict (event_id) do nothing;
  get diagnostics n = row_count;
  if n = 0 then
    return 'duplicate';
  end if;

  insert into public.email_status as s (email_id, status, last_event_at) values (p_email_id, p_status, p_event_at)
  on conflict (email_id) do update set status = excluded.status, last_event_at = excluded.last_event_at
    where s.last_event_at <= excluded.last_event_at;
  get diagnostics n = row_count;
  return case when n = 0 then 'stale' else 'applied' end;
end
$$;

-- Without this, anyone holding the public anon key could call the function and fake a delivery status.
revoke execute on function public.apply_resend_event(text, text, timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.apply_resend_event(text, text, timestamptz, text, text) to service_role;
