-- Run once in the Supabase SQL editor, after studio.sql. Safe to re-run. Adds new tables and two functions only.
-- It moves the Publish log off the Mac and into the database, so the hosted studio can show it.
--
-- How a deploy writes the log without a login: scripts/log-publish.mjs (in the site repo) calls the two functions below
-- with a long random secret kept in studio/.env on your Mac as STUDIO_LOG_SECRET. The database stores only a hash of that
-- secret, and the functions can do nothing except append a log entry and say which commit a site was last logged at.

create table if not exists public.studio_publish_log (
  id text primary key,
  at timestamptz not null,
  site text not null,
  entry jsonb not null
);

alter table public.studio_publish_log enable row level security;
revoke all on public.studio_publish_log from anon;
drop policy if exists "Studio admins only" on public.studio_publish_log;
create policy "Studio admins only" on public.studio_publish_log for all to authenticated using (public.is_studio_admin()) with check (public.is_studio_admin());

-- Holds the hash of the deploy secret. No policies at all: nothing can read it through the API, only the functions below.
create table if not exists public.studio_secrets (
  name text primary key,
  sha256 text not null
);
alter table public.studio_secrets enable row level security;
revoke all on public.studio_secrets from anon, authenticated;

create or replace function public.studio_secret_ok(p_secret text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.studio_secrets
    where name = 'publish-log' and sha256 = encode(sha256(convert_to(coalesce(p_secret, ''), 'utf8')), 'hex')
  )
$$;
revoke all on function public.studio_secret_ok(text) from public, anon, authenticated;

-- Appends one entry. Refuses a wrong secret or an oversized entry. A repeated id is ignored.
create or replace function public.studio_log_publish(p_secret text, p_entry jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.studio_secret_ok(p_secret) then raise exception 'not allowed'; end if;
  if length(p_entry::text) > 50000 then raise exception 'entry too large'; end if;
  insert into public.studio_publish_log (id, at, site, entry)
  values (p_entry->>'id', (p_entry->>'at')::timestamptz, p_entry->>'site', p_entry)
  on conflict (id) do nothing;
end $$;

-- The commit a site was last logged at, so the next entry lists only what changed since then.
create or replace function public.studio_last_publish_sha(p_secret text, p_site text) returns text
language plpgsql security definer set search_path = public as $$
declare v_sha text;
begin
  if not public.studio_secret_ok(p_secret) then raise exception 'not allowed'; end if;
  select entry->>'sha' into v_sha from public.studio_publish_log
  where site = p_site and coalesce(entry->>'sha', '') <> '' order by at desc limit 1;
  return v_sha;
end $$;

revoke all on function public.studio_log_publish(text, jsonb) from public;
revoke all on function public.studio_last_publish_sha(text, text) from public;
grant execute on function public.studio_log_publish(text, jsonb) to anon, authenticated;
grant execute on function public.studio_last_publish_sha(text, text) to anon, authenticated;

-- Set the deploy secret: choose a long random string (32+ characters), put the same string in studio/.env as
-- STUDIO_LOG_SECRET, and run this once with it in place of the placeholder. Run it again later to change the secret.
-- insert into public.studio_secrets (name, sha256)
--   values ('publish-log', encode(sha256(convert_to('PASTE-YOUR-LONG-RANDOM-SECRET-HERE', 'utf8')), 'hex'))
--   on conflict (name) do update set sha256 = excluded.sha256;
