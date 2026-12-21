-- Ideas for several platforms (December 2026). Run once in the Supabase SQL editor, after deploying the code that
-- supports them. Safe to run again.
--
-- Changes nothing in your ideas: existing platforms are carried over by the code as each idea is read (an idea's old
-- "platform" becomes its "platforms" list) and saved in the new shape the next time it's changed.
--
-- The one database change: the API's duplicate check now ignores platforms, so a new idea with the same title and
-- destination as an existing one is flagged whatever its platforms. (The same as in studio-api.sql.)

create or replace function public.studio_dup_key(p_data jsonb) returns text
language sql immutable set search_path = public as $$
  select public.studio_norm(p_data->>'title') || '|' || public.studio_norm(p_data->>'destination')
$$;
