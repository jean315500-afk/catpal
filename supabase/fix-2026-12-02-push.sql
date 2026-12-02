-- ================================================================ 2026-12-02 Push notifications: "a new letter has come"
-- on the phone / browser itself — for anyone who turned them on, with or without an email (a visitor too)
--
-- Run once in the Supabase SQL Editor, AFTER every earlier fix-*.sql (it uses fix-2026-11-14-nomad-market.sql's
-- letters.kind / deliver_at, match_requests and blocked_between). Safe to re-run. Nothing existing is changed.
--
--   ADDED:
--     push_subscriptions   one row per device that said yes: where its browser's push service is, and its keys (the
--                          browser makes them; nothing in them is personal). Each person sees only their own; written
--                          only through the functions below. A device moves to whoever turns them on there last.
--     push_notifications   one row per push to send (a new letter / a waiting letter went to a CatPal), like
--                          email_notifications: tried at most 3 times, with what went wrong
--     functions            save_push_subscription, remove_push_subscription (the app);
--                          claim_pushes, push_still_wanted, finish_push, push_device_result (the server only)
--
-- Only letters that land AFTER a device was turned on are pushed to it (turning them on never brings a burst of old
-- ones), only real letters (not the automatic welcome), and not once the letter has been read.
--
-- AFTER RUNNING: set the VAPID keys on the notify-letters function and redeploy it (supabase/functions/notify-letters/
-- README.md, "푸시 알림"), and put the public key in the app's VITE_VAPID_PUBLIC_KEY.

-- ---------------------------------------------------------------- devices

create table if not exists public.push_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  endpoint    text not null unique check (endpoint ~ '^https://' and length(endpoint) <= 1000),
  p256dh      text not null check (length(p256dh) between 80 and 100),
  auth        text not null check (length(auth) between 16 and 32),
  lang        text not null default 'en' check (lang ~ '^[a-z]{2}(-[A-Za-z]{2,4})?$'),
  created_at  timestamptz not null default now(),   -- (pushes are for letters that land after this)
  updated_at  timestamptz not null default now(),
  last_ok_at  timestamptz
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;
drop policy if exists "own push devices" on public.push_subscriptions;
create policy "own push devices" on public.push_subscriptions for select to authenticated using (user_id = auth.uid());

-- this device, turned on for me (again: same device → its keys and language kept up to date; someone else's before
-- on this device → mine now, and counted from now). At most 10 devices a person: the oldest goes.
create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_lang text default 'en')
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); lang_ text := lower(split_part(coalesce(p_lang, 'en'), '-', 1));
begin
  if me is null then raise exception 'not signed in'; end if;
  if lang_ !~ '^[a-z]{2}$' then lang_ := 'en'; end if;
  insert into push_subscriptions as s (user_id, endpoint, p256dh, auth, lang)
  values (me, p_endpoint, p_p256dh, p_auth, lang_)
  on conflict (endpoint) do update set
    p256dh = excluded.p256dh, auth = excluded.auth, lang = excluded.lang, updated_at = now(),
    created_at = case when s.user_id = excluded.user_id then s.created_at else now() end,
    user_id = excluded.user_id;
  delete from push_subscriptions where id in (
    select id from push_subscriptions where user_id = me order by updated_at desc offset 10);
end $$;

-- this device, turned off (or signing out of it)
create or replace function public.remove_push_subscription(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  delete from push_subscriptions where endpoint = p_endpoint and user_id = auth.uid();
$$;

revoke execute on function public.save_push_subscription(text, text, text, text) from public, anon;
grant execute on function public.save_push_subscription(text, text, text, text) to authenticated;
revoke execute on function public.remove_push_subscription(text) from public, anon;
grant execute on function public.remove_push_subscription(text) to authenticated;

-- ---------------------------------------------------------------- pushes (sent by the notify-letters Edge Function)

create table if not exists public.push_notifications (
  id               uuid primary key default gen_random_uuid(),
  kind             text not null check (kind in ('letter', 'matched')),   -- a new letter for you / your waiting letter went
  letter_id        uuid not null references public.letters (id) on delete cascade,
  recipient_id     uuid not null references auth.users (id) on delete cascade,
  status           text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts         int not null default 0,
  last_error       text,
  next_attempt_at  timestamptz not null default now(),
  sent_at          timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (kind, letter_id)
);
create index if not exists push_notifications_due_idx on public.push_notifications (next_attempt_at) where status in ('pending', 'failed', 'sending');
alter table public.push_notifications enable row level security;   -- no policies: the server's only

-- may this person be pushed about this letter now? (a device turned on, still unread for a new letter, nobody blocked)
create or replace function public.push_still_wanted(p_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from push_notifications n
    join letters l on l.id = n.letter_id
    join threads t on t.id = l.thread_id
    join profiles p on p.id = n.recipient_id and p.status = 'active'
    where n.id = p_id and l.kind = 'letter' and l.deliver_at <= now()
      and (n.kind = 'matched' or l.read_at is null)
      and exists (select 1 from push_subscriptions s where s.user_id = n.recipient_id)
      and not blocked_between(t.starter_id, t.owner_id));
$$;

-- due pushes, claimed for sending (each by one sender only; a stuck one is taken again after 10 minutes), with the
-- recipient's devices — only those turned on before the letter landed
create or replace function public.claim_pushes(p_limit int default 20)
returns table (id uuid, kind text, letter_id uuid, from_name text, to_name text, attempts int, devices jsonb)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  -- a letter that has landed (in the last day), from a real person, unread, to someone with a device on since before
  insert into push_notifications (kind, letter_id, recipient_id)
  select 'letter', x.id, x.recipient
  from (select l.id, l.deliver_at, case when t.starter_id = l.sender_id then t.owner_id else t.starter_id end as recipient
        from letters l join threads t on t.id = l.thread_id
        where l.kind = 'letter' and l.read_at is null and l.deliver_at <= now() and l.deliver_at > now() - interval '1 day') x
  where exists (select 1 from push_subscriptions s where s.user_id = x.recipient and s.created_at <= x.deliver_at)
  on conflict (kind, letter_id) do nothing;
  -- a letter that waited for a CatPal and has now landed with one: its sender is told it went
  insert into push_notifications (kind, letter_id, recipient_id)
  select 'matched', l.id, r.user_id
  from match_requests r join letters l on l.id = r.letter_id
  where r.status = 'matched' and r.waited and l.deliver_at <= now() and l.deliver_at > now() - interval '1 day'
    and exists (select 1 from push_subscriptions s where s.user_id = r.user_id and s.created_at <= l.deliver_at)
  on conflict (kind, letter_id) do nothing;
  -- not wanted any more (read meanwhile, device turned off, blocked…): never sent, and said why
  update push_notifications n set status = 'skipped', last_error = 'not wanted: read already, no device on, or blocked', updated_at = now()
  where n.status = 'pending' and not push_still_wanted(n.id);
  return query
  with due as (
    select n.id from push_notifications n
    where n.attempts < 3 and ((n.status in ('pending', 'failed') and n.next_attempt_at <= now())
                               or (n.status = 'sending' and n.updated_at < now() - interval '10 minutes'))
    order by n.created_at limit least(greatest(coalesce(p_limit, 20), 1), 100)
    for update skip locked)
  update push_notifications n set status = 'sending', attempts = n.attempts + 1, updated_at = now()
  from due where n.id = due.id
  returning n.id, n.kind, n.letter_id,
    (select p.nickname from letters l join profiles p on p.id = l.sender_id where l.id = n.letter_id),
    (select p.nickname from letters l join threads t on t.id = l.thread_id
       join profiles p on p.id = case when t.starter_id = l.sender_id then t.owner_id else t.starter_id end where l.id = n.letter_id),
    n.attempts,
    (select coalesce(jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth, 'lang', s.lang)), '[]'::jsonb)
       from push_subscriptions s join letters l on l.id = n.letter_id
      where s.user_id = n.recipient_id and s.created_at <= l.deliver_at);
end $$;

-- how it went: sent (to at least one device); failed (tried again after 1, then 5 minutes, 3 tries in all); skipped
create or replace function public.finish_push(p_id uuid, p_result text, p_error text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  update push_notifications set
    status = case when p_result = 'sent' then 'sent' when p_result = 'skipped' then 'skipped' else 'failed' end,
    sent_at = case when p_result = 'sent' then now() else sent_at end,
    last_error = case when p_result = 'sent' then null else left(coalesce(p_error, p_result), 500) end,
    next_attempt_at = now() + make_interval(mins => case when attempts <= 1 then 1 else 5 end),
    updated_at = now()
  where id = p_id;
end $$;

-- a device's push service answered: delivered (noted), or gone for good (404/410 — the browser dropped it: forgotten)
create or replace function public.push_device_result(p_endpoint text, p_ok boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_ok then update push_subscriptions set last_ok_at = now() where endpoint = p_endpoint;
  else delete from push_subscriptions where endpoint = p_endpoint; end if;
end $$;

revoke execute on function public.push_still_wanted(uuid) from public, anon, authenticated;
revoke execute on function public.claim_pushes(int) from public, anon, authenticated;
revoke execute on function public.finish_push(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.push_device_result(text, boolean) from public, anon, authenticated;
grant execute on function public.push_still_wanted(uuid) to service_role;
grant execute on function public.claim_pushes(int) to service_role;
grant execute on function public.finish_push(uuid, text, text) to service_role;
grant execute on function public.push_device_result(text, boolean) to service_role;
