-- Content Studio API v1. Run once in the Supabase SQL editor, after studio.sql. Safe to re-run.
-- Existing cards are kept as they are; this only adds columns, tables and functions.
--
-- What it adds:
--   1. Every content idea gets a permanent reference (IDEA-001, IDEA-002, ...) and every card a version number, so
--      two places (the website and ChatGPT) can't silently overwrite each other's changes.
--   2. studio_read_cards / studio_save_cards: how the website reads and saves cards (as the signed-in admin, so the
--      existing row level security still applies). Saves only send what changed and are refused if the card
--      changed elsewhere in the meantime.
--   3. API credentials for outside apps (ChatGPT): only a SHA-256 hash of each token is stored. The API reaches the
--      database only through the studio_api_* functions below, which check the token on every call and can only
--      read content ideas and series, and create or update them.
--
-- Token management (SQL editor only, see docs/api/README.md):
--   select * from public.studio_api_create_credential('you@example.com', 'ChatGPT', 'write', 90);
--   select public.studio_api_revoke_credential('<credential id>');
--   select * from public.studio_api_rotate_credential('<credential id>', 90, 0);

create extension if not exists pgcrypto with schema extensions;

-- ---- 1. References and versions on cards ---------------------------------------------------------------------

alter table public.studio_cards add column if not exists ref text;
alter table public.studio_cards add column if not exists version integer not null default 1;
alter table public.studio_cards add column if not exists created_at timestamptz not null default now();
create unique index if not exists studio_cards_ref_key on public.studio_cards (ref);
create index if not exists studio_cards_updated_at_idx on public.studio_cards (updated_at);

-- Never goes backwards and is never reused, even after an idea is deleted.
create sequence if not exists public.studio_idea_ref_seq;

create or replace function public.studio_next_ref() returns text
language plpgsql volatile security definer set search_path = public as $$
declare n bigint := nextval('public.studio_idea_ref_seq');
begin
  return 'IDEA-' || case when n < 1000 then lpad(n::text, 3, '0') else n::text end;
end $$;
revoke all on function public.studio_next_ref() from public, anon, authenticated;

-- Stamps every write: a new content idea gets its reference; the reference and created time never change; the
-- version goes up by one whenever the card's contents change.
create or replace function public.studio_cards_stamp() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.version := 1;
    new.ref := case when new.data->>'kind' = 'content' then public.studio_next_ref() end;
    new.created_at := coalesce(new.created_at, now());
    new.updated_at := now();
  else
    new.ref := coalesce(old.ref, case when new.data->>'kind' = 'content' then public.studio_next_ref() end);
    new.created_at := old.created_at;
    if new.data is distinct from old.data then
      new.version := old.version + 1;
      new.updated_at := now();
    else
      new.version := old.version;
      new.updated_at := old.updated_at;
    end if;
  end if;
  return new;
end $$;


-- Existing cards: the created time comes from the card itself where it has one, and existing ideas get references
-- in the order they were created. (Done before the trigger is switched on, so it doesn't rewrite these.)
drop trigger if exists studio_cards_stamp on public.studio_cards;
update public.studio_cards set created_at = (data->>'created')::timestamptz
where data->>'created' ~ '^\d{4}-\d{2}-\d{2}T' and created_at > (data->>'created')::timestamptz;

do $$
declare r record;
begin
  for r in select id from public.studio_cards where ref is null and data->>'kind' = 'content' order by created_at, id loop
    update public.studio_cards set ref = public.studio_next_ref() where id = r.id;
  end loop;
end $$;

drop trigger if exists studio_cards_stamp on public.studio_cards;
create trigger studio_cards_stamp before insert or update on public.studio_cards for each row execute function public.studio_cards_stamp();

-- ---- 2. Website reads and saves (as the signed-in admin; row level security applies) -------------------------

create or replace function public.studio_read_cards()
returns table (id text, ref text, version integer, created_at timestamptz, updated_at timestamptz, data jsonb)
language sql stable security invoker set search_path = public as $$
  select c.id, c.ref, c.version, c.created_at, c.updated_at, c.data from public.studio_cards c order by c.id limit 5000
$$;
revoke all on function public.studio_read_cards() from public, anon;
grant execute on function public.studio_read_cards() to authenticated;

-- p_save: [{ "card": {...}, "version": 3 }]; no version = a new card. p_remove: [{ "id": "...", "version": 3 }].
-- All or nothing: if any card changed since the page loaded it, nothing is saved and the error names the card.
create or replace function public.studio_save_cards(p_save jsonb, p_remove jsonb)
returns table (id text, ref text, version integer, updated_at timestamptz)
language plpgsql volatile security invoker set search_path = public as $$
declare item jsonb; n integer; ids text[] := '{}';
begin
  if not public.is_studio_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  for item in select value from jsonb_array_elements(coalesce(p_save, '[]'::jsonb)) loop
    if item->>'version' is null then
      insert into public.studio_cards (id, data) values (item->'card'->>'id', item->'card') on conflict on constraint studio_cards_pkey do nothing;
    else
      update public.studio_cards c set data = item->'card' where c.id = item->'card'->>'id' and c.version = (item->>'version')::integer;
    end if;
    get diagnostics n = row_count;
    if n = 0 then raise exception 'conflict:%', item->'card'->>'id' using errcode = 'P0409'; end if;
    ids := ids || (item->'card'->>'id');
  end loop;
  for item in select value from jsonb_array_elements(coalesce(p_remove, '[]'::jsonb)) loop
    delete from public.studio_cards c where c.id = item->>'id' and c.version = (item->>'version')::integer;
    get diagnostics n = row_count;
    if n = 0 and exists (select 1 from public.studio_cards c where c.id = item->>'id') then
      raise exception 'conflict:%', item->>'id' using errcode = 'P0409';
    end if;
  end loop;
  return query select c.id, c.ref, c.version, c.updated_at from public.studio_cards c where c.id = any(ids);
end $$;
revoke all on function public.studio_save_cards(jsonb, jsonb) from public, anon;
grant execute on function public.studio_save_cards(jsonb, jsonb) to authenticated;

-- ---- 3. API credentials, limits, retries and activity -----------------------------------------------------

create table if not exists public.studio_api_credentials (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  scope text not null check (scope in ('read', 'write')),
  token_hash text not null unique,
  token_hint text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  replaces uuid references public.studio_api_credentials(id)
);

-- Requests per credential per minute (rate limit).
create table if not exists public.studio_api_rate (
  credential_id uuid not null references public.studio_api_credentials(id) on delete cascade,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (credential_id, window_start)
);

-- Retry safety: the same Idempotency-Key with the same request returns the first result instead of writing twice.
create table if not exists public.studio_api_idempotency (
  credential_id uuid not null references public.studio_api_credentials(id) on delete cascade,
  key text not null,
  request_hash text not null,
  result jsonb,
  created_at timestamptz not null default now(),
  primary key (credential_id, key)
);

-- Who changed what through the API. Field names only, never the creative text itself.
create table if not exists public.studio_api_activity (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id uuid not null,
  credential_id uuid not null,
  integration text not null,
  action text not null,
  card_id text not null,
  ref text,
  fields text[] not null default '{}'
);
create index if not exists studio_api_activity_at_idx on public.studio_api_activity (at desc);

alter table public.studio_api_credentials enable row level security;
alter table public.studio_api_rate enable row level security;
alter table public.studio_api_idempotency enable row level security;
alter table public.studio_api_activity enable row level security;
revoke all on public.studio_api_credentials, public.studio_api_rate, public.studio_api_idempotency, public.studio_api_activity from anon, authenticated;
-- The studio admin may read the activity log (for a future page); nothing else is reachable through the API.
grant select on public.studio_api_activity to authenticated;
drop policy if exists "Studio admins read activity" on public.studio_api_activity;
create policy "Studio admins read activity" on public.studio_api_activity for select to authenticated using (public.is_studio_admin());

-- Same rule as the API code (server/api/fields.mjs dupKey): lower case, trimmed, spaces collapsed.
create or replace function public.studio_norm(p text) returns text
language sql immutable set search_path = public as $$ select regexp_replace(lower(btrim(coalesce(p, ''))), '\s+', ' ', 'g') $$;
-- Two ideas are likely duplicates when their title and destination match. Platforms aren't part of it: one idea covers
-- every platform it's for. (Also in studio-platforms.sql, to update an existing database.)
create or replace function public.studio_dup_key(p_data jsonb) returns text
language sql immutable set search_path = public as $$
  select public.studio_norm(p_data->>'title') || '|' || public.studio_norm(p_data->>'destination')
$$;

-- --- Token management: SQL editor only (not callable through the API) ---

create or replace function public.studio_api_create_credential(p_email text, p_name text, p_scope text, p_days integer default 90)
returns table (credential_id uuid, token text, expires_at timestamptz)
language plpgsql volatile security definer set search_path = public, extensions as $$
declare v_user uuid; v_token text; v_id uuid; v_exp timestamptz;
begin
  select a.user_id into v_user from public.studio_admins a join auth.users u on u.id = a.user_id where lower(u.email) = lower(btrim(p_email));
  if v_user is null then raise exception 'No studio admin has that email.'; end if;
  if p_scope not in ('read', 'write') then raise exception 'Scope must be read or write.'; end if;
  if coalesce(btrim(p_name), '') = '' then raise exception 'Give the credential a name, e.g. ChatGPT.'; end if;
  v_token := 'csk_' || rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
  v_exp := case when p_days is null or p_days <= 0 then null else now() + make_interval(days => p_days) end;
  insert into public.studio_api_credentials (user_id, name, scope, token_hash, token_hint, expires_at)
  values (v_user, btrim(p_name), p_scope, encode(sha256(convert_to(v_token, 'utf8')), 'hex'), right(v_token, 4), v_exp)
  returning id into v_id;
  return query select v_id, v_token, v_exp;
end $$;

create or replace function public.studio_api_revoke_credential(p_id uuid) returns void
language sql volatile security definer set search_path = public as $$
  update public.studio_api_credentials set revoked_at = now() where id = p_id and (revoked_at is null or revoked_at > now())
$$;

-- A new token with the same name, account and scope. The old one stops working after p_grace_minutes (0 = now).
create or replace function public.studio_api_rotate_credential(p_id uuid, p_days integer default 90, p_grace_minutes integer default 0)
returns table (credential_id uuid, token text, expires_at timestamptz)
language plpgsql volatile security definer set search_path = public, extensions as $$
declare v_old public.studio_api_credentials; v_email text; r record;
begin
  select * into v_old from public.studio_api_credentials where id = p_id;
  if v_old.id is null then raise exception 'No credential with that id.'; end if;
  select email into v_email from auth.users where id = v_old.user_id;
  select * into r from public.studio_api_create_credential(v_email, v_old.name, v_old.scope, p_days);
  update public.studio_api_credentials set replaces = v_old.id where id = r.credential_id;
  update public.studio_api_credentials set revoked_at = now() + make_interval(mins => greatest(coalesce(p_grace_minutes, 0), 0)) where id = v_old.id;
  return query select r.credential_id, r.token, r.expires_at;
end $$;

revoke all on function public.studio_api_create_credential(text, text, text, integer) from public, anon, authenticated;
revoke all on function public.studio_api_revoke_credential(uuid) from public, anon, authenticated;
revoke all on function public.studio_api_rotate_credential(uuid, integer, integer) from public, anon, authenticated;

-- --- What the API itself may call (with the public key + the integration's token) ---

-- Checks the token on every call: it exists, isn't revoked or expired, its account is still a studio admin, it may
-- write if writing is asked for, and it's under 120 requests a minute.
create or replace function public.studio_api_check(p_token text, p_write boolean)
returns public.studio_api_credentials
language plpgsql volatile security definer set search_path = public as $$
declare c public.studio_api_credentials; v_hits integer;
begin
  select * into c from public.studio_api_credentials where token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'utf8')), 'hex');
  if c.id is null then raise exception 'invalid credential' using errcode = 'P0401'; end if;
  if c.revoked_at is not null and c.revoked_at <= now() then raise exception 'revoked credential' using errcode = 'P0401'; end if;
  if c.expires_at is not null and c.expires_at <= now() then raise exception 'expired credential' using errcode = 'P0401'; end if;
  if not exists (select 1 from public.studio_admins a where a.user_id = c.user_id) then raise exception 'account has no access' using errcode = 'P0401'; end if;
  if p_write and c.scope <> 'write' then raise exception 'read-only credential' using errcode = 'P0403'; end if;
  insert into public.studio_api_rate as r (credential_id, window_start, hits) values (c.id, date_trunc('minute', now()), 1)
  on conflict (credential_id, window_start) do update set hits = r.hits + 1 returning hits into v_hits;
  if v_hits > 120 then raise exception 'rate limited' using errcode = 'P0429'; end if;
  if c.last_used_at is null or c.last_used_at < now() - interval '5 minutes' then
    update public.studio_api_credentials set last_used_at = now() where id = c.id;
    delete from public.studio_api_rate where window_start < now() - interval '1 hour';
    delete from public.studio_api_idempotency where created_at < now() - interval '7 days';
  end if;
  return c;
end $$;
revoke all on function public.studio_api_check(text, boolean) from public, anon, authenticated;

create or replace function public.studio_api_whoami(p_token text, p_write boolean)
returns table (credential_id uuid, name text, scope text)
language plpgsql volatile security definer set search_path = public as $$
declare c public.studio_api_credentials;
begin
  c := public.studio_api_check(p_token, p_write);
  return query select c.id, c.name, c.scope;
end $$;

-- STUDIO_API_FUNCTIONS_START (the same in studio-accounts.sql)
-- Content ideas, series and social media accounts only (never SEO to-dos or anything else).
create or replace function public.studio_api_read(p_token text)
returns table (id text, ref text, version integer, created_at timestamptz, updated_at timestamptz, data jsonb)
language plpgsql volatile security definer set search_path = public as $$
begin
  perform public.studio_api_check(p_token, false);
  return query select c.id, c.ref, c.version, c.created_at, c.updated_at, c.data from public.studio_cards c
    where c.data->>'kind' in ('content', 'series', 'account') order by c.id limit 5000;
end $$;

-- Applies an approved write, all or nothing. p_ops:
--   { "op": "insert", "card": {...}, "dup_key": "...", "allow_duplicate": false, "fields": [...] }
--   { "op": "update", "card": {...}, "expected_version": 3, "fields": [...] }
--   { "op": "series", "card": {...} }   (returns the existing series if the name is already taken)
--   { "op": "account", "card": {...} }  (a new social media account; refused if its handle is taken on its platform)
-- "update" works on content ideas and accounts, and never changes a card's kind.
create or replace function public.studio_api_write(p_token text, p_action text, p_ops jsonb, p_idem_key text default null, p_idem_hash text default null)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  c public.studio_api_credentials; op jsonb; n integer; r record; v_result jsonb := '[]'::jsonb;
  v_prior public.studio_api_idempotency; v_existing text;
begin
  c := public.studio_api_check(p_token, true);
  if p_idem_key is not null then
    insert into public.studio_api_idempotency (credential_id, key, request_hash) values (c.id, p_idem_key, coalesce(p_idem_hash, ''))
    on conflict (credential_id, key) do nothing;
    get diagnostics n = row_count;
    if n = 0 then
      select * into v_prior from public.studio_api_idempotency where credential_id = c.id and key = p_idem_key;
      if v_prior.request_hash <> coalesce(p_idem_hash, '') then raise exception 'idempotency key reused' using errcode = 'P0410'; end if;
      return jsonb_build_object('replayed', true, 'result', v_prior.result);
    end if;
  end if;

  -- One API write at a time, so duplicate checks and references are safe under concurrent requests.
  perform pg_advisory_xact_lock(hashtext('studio_api_write'));

  for op in select value from jsonb_array_elements(p_ops) loop
    if op->'card'->>'kind' not in ('content', 'series', 'account') then raise exception 'not allowed' using errcode = 'P0403'; end if;

    if op->>'op' = 'series' then
      select x.id into v_existing from public.studio_cards x
        where x.data->>'kind' = 'series' and public.studio_norm(x.data->>'title') = public.studio_norm(op->'card'->>'title') limit 1;
      if v_existing is not null then
        v_result := v_result || jsonb_build_object('id', v_existing, 'existing', true);
        continue;
      end if;
      insert into public.studio_cards (id, data) values (op->'card'->>'id', op->'card')
        returning studio_cards.id, studio_cards.ref, studio_cards.version, studio_cards.created_at, studio_cards.updated_at into r;

    elsif op->>'op' = 'insert' then
      if op->'card'->>'kind' <> 'content' then raise exception 'not allowed' using errcode = 'P0403'; end if;
      if not coalesce((op->>'allow_duplicate')::boolean, false) then
        select x.ref into v_existing from public.studio_cards x
          where x.data->>'kind' = 'content' and public.studio_dup_key(x.data) = op->>'dup_key' limit 1;
        if found then raise exception 'duplicate:%', coalesce(v_existing, '') using errcode = 'P0409'; end if;
      end if;
      insert into public.studio_cards (id, data) values (op->'card'->>'id', op->'card')
        returning studio_cards.id, studio_cards.ref, studio_cards.version, studio_cards.created_at, studio_cards.updated_at into r;

    elsif op->>'op' = 'account' then
      if op->'card'->>'kind' <> 'account' then raise exception 'not allowed' using errcode = 'P0403'; end if;
      if exists (select 1 from public.studio_cards x where x.data->>'kind' = 'account' and x.data->>'platform' = op->'card'->>'platform'
                 and lower(x.data->>'handle') = lower(op->'card'->>'handle')) then
        raise exception 'duplicate_account:%', op->'card'->>'handle' using errcode = 'P0409';
      end if;
      insert into public.studio_cards (id, data) values (op->'card'->>'id', op->'card')
        returning studio_cards.id, studio_cards.ref, studio_cards.version, studio_cards.created_at, studio_cards.updated_at into r;

    elsif op->>'op' = 'update' then
      if op->'card'->>'kind' not in ('content', 'account') then raise exception 'not allowed' using errcode = 'P0403'; end if;
      if op->'card'->>'kind' = 'account' and exists (select 1 from public.studio_cards x where x.data->>'kind' = 'account' and x.id <> op->'card'->>'id'
                 and x.data->>'platform' = op->'card'->>'platform' and lower(x.data->>'handle') = lower(op->'card'->>'handle')) then
        raise exception 'duplicate_account:%', op->'card'->>'handle' using errcode = 'P0409';
      end if;
      update public.studio_cards x set data = op->'card'
        where x.id = op->'card'->>'id' and x.data->>'kind' = op->'card'->>'kind' and x.version = (op->>'expected_version')::integer
        returning x.id, x.ref, x.version, x.created_at, x.updated_at into r;
      if not found then
        if exists (select 1 from public.studio_cards x where x.id = op->'card'->>'id' and x.data->>'kind' = op->'card'->>'kind') then
          raise exception 'stale:%', op->'card'->>'id' using errcode = 'P0409';
        end if;
        raise exception 'missing:%', op->'card'->>'id' using errcode = 'P0404';
      end if;
    else
      raise exception 'unknown operation' using errcode = '22023';
    end if;

    insert into public.studio_api_activity (user_id, credential_id, integration, action, card_id, ref, fields)
    values (c.user_id, c.id, c.name, p_action, r.id, r.ref,
            coalesce((select array_agg(value) from jsonb_array_elements_text(coalesce(op->'fields', '[]'::jsonb))), '{}'));
    v_result := v_result || jsonb_build_object('id', r.id, 'ref', r.ref, 'version', r.version, 'created_at', r.created_at, 'updated_at', r.updated_at, 'existing', false, 'fields', coalesce(op->'fields', '[]'::jsonb));
  end loop;

  if p_idem_key is not null then
    update public.studio_api_idempotency set result = v_result where credential_id = c.id and key = p_idem_key;
  end if;
  return jsonb_build_object('replayed', false, 'result', v_result);
end $$;
-- STUDIO_API_FUNCTIONS_END

revoke all on function public.studio_api_whoami(text, boolean) from public;
revoke all on function public.studio_api_read(text) from public;
revoke all on function public.studio_api_write(text, text, jsonb, text, text) from public;
grant execute on function public.studio_api_whoami(text, boolean) to anon, authenticated;
grant execute on function public.studio_api_read(text) to anon, authenticated;
grant execute on function public.studio_api_write(text, text, jsonb, text, text) to anon, authenticated;
