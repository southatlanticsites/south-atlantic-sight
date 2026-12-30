-- Nightly vault copy: lets one script replace one row, and nothing else.
-- Run once in the Supabase SQL Editor (safe to run again). Run AFTER map/supabase/co-brokers.sql.
--
-- The script holds a random password that only it knows. The database keeps a fingerprint (SHA-256) of it here.
-- vault_sync() with the right password can read or replace team_files 'sas/vault-pins'. It cannot touch anything else.

create table if not exists public.vault_sync_state (
  id         int primary key default 1 check (id = 1),
  token_hash text,
  prev_body  jsonb,                 -- the copy before the last one, for a quick undo
  updated_at timestamptz
);
insert into public.vault_sync_state (id) values (1) on conflict do nothing;
alter table public.vault_sync_state enable row level security;   -- no policies: nobody reads it through the API
revoke all on public.vault_sync_state from anon, authenticated;

-- An admin (Mike) tells the database which script password to accept, by fingerprint. Setting a new one cuts off the old.
create or replace function public.vault_sync_register(p_hash text) returns text
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'admins only'; end if;
  if p_hash !~ '^[0-9a-f]{64}$' then raise exception 'not a SHA-256 fingerprint'; end if;
  update vault_sync_state set token_hash = p_hash where id = 1;
  return 'ok';
end $$;
revoke all on function public.vault_sync_register(text) from public, anon;
grant execute on function public.vault_sync_register(text) to authenticated;

-- p_body null: return the current copy. Otherwise replace it, unless it looks broken.
create or replace function public.vault_sync(p_token text, p_body jsonb default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare st vault_sync_state; cur jsonb; n_new int; n_old int;
begin
  select * into st from vault_sync_state where id = 1 for update;
  if st.token_hash is null or p_token is null or length(p_token) < 40
     or encode(sha256(convert_to(p_token, 'UTF8')), 'hex') <> st.token_hash then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select body into cur from team_files where key = 'sas/vault-pins';
  if cur is null then raise exception 'no vault row to update'; end if;
  if p_body is null then return cur; end if;

  if jsonb_typeof(p_body -> 'rows') is distinct from 'array' then raise exception 'rows missing'; end if;
  if pg_column_size(p_body) > 8000000 then raise exception 'copy too large'; end if;
  n_new := jsonb_array_length(p_body -> 'rows');
  n_old := jsonb_array_length(cur -> 'rows');
  if n_new < n_old * 0.8 then raise exception 'refused: % pins would replace %', n_new, n_old; end if;
  if exists (select 1 from jsonb_array_elements(p_body -> 'rows') r
              where jsonb_typeof(r -> 'pins') is distinct from 'array' or r ->> 'note' is null) then
    raise exception 'a pin has no place or no note';
  end if;
  update vault_sync_state set prev_body = cur, updated_at = now() where id = 1;
  update team_files set body = p_body, updated_at = now() where key = 'sas/vault-pins';
  return jsonb_build_object('saved', n_new, 'before', n_old);
end $$;
revoke all on function public.vault_sync(text, jsonb) from public;
grant execute on function public.vault_sync(text, jsonb) to anon, authenticated;
