-- Social media accounts (Account Analytics, December 2026). Run once in the Supabase SQL editor, after deploying the
-- code that supports them. Safe to run again.
--
-- Changes nothing in your ideas or tables. It replaces two of the API's functions (the same as in studio-api.sql) so
-- outside apps like ChatGPT can read your accounts, add and edit them with your approval, and link publications to
-- them. The website works without this; only the API needs it.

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
