-- Content Studio tables, for the same Supabase project as Quest. Safe to re-run.
-- Run once in the Supabase SQL editor. It adds new tables only and does not touch any Quest table.
--
-- Who can use the studio: only accounts listed in studio_admins. That table can't be written through the API
-- (no insert/update/delete policies), so nobody can make themselves an admin from the app; only this SQL editor can.

create table if not exists public.studio_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.studio_admins enable row level security;
revoke all on public.studio_admins from anon, authenticated;
grant select on public.studio_admins to authenticated;
drop policy if exists "Admins can see their own admin row" on public.studio_admins;
create policy "Admins can see their own admin row" on public.studio_admins for select to authenticated using (user_id = auth.uid());

-- The one check every studio table uses.
create or replace function public.is_studio_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.studio_admins where user_id = auth.uid())
$$;
revoke all on function public.is_studio_admin() from public, anon;
grant execute on function public.is_studio_admin() to authenticated;

-- One row per planner card (content ideas and SEO to-dos). The card itself is kept as JSON, so the studio can add
-- fields without a database change.
create table if not exists public.studio_cards (
  id text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

-- Small studio state, such as the Share page's answered threads.
create table if not exists public.studio_kv (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.studio_cards enable row level security;
alter table public.studio_kv enable row level security;
revoke all on public.studio_cards, public.studio_kv from anon;

drop policy if exists "Studio admins only" on public.studio_cards;
create policy "Studio admins only" on public.studio_cards for all to authenticated using (public.is_studio_admin()) with check (public.is_studio_admin());
drop policy if exists "Studio admins only" on public.studio_kv;
create policy "Studio admins only" on public.studio_kv for all to authenticated using (public.is_studio_admin()) with check (public.is_studio_admin());

-- Make yourself the first admin: put the email you use to sign in to Quest below, then run this line.
-- insert into public.studio_admins (user_id) select id from auth.users where lower(email) = lower('YOUR-QUEST-EMAIL-HERE') on conflict do nothing;
