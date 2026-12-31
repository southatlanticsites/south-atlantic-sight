-- Market listings on the map: one row, readable by SAS admins and active brokers, replaced each morning by the copy script.
-- Run once in the Supabase SQL Editor (safe to run again). Run AFTER vault-sync.sql: it uses the same script password.
-- To close it to brokers again: drop policy team_files_listings_brokers on public.team_files;

-- is_broker() is false for clients and for suspended brokers. Read only, this one row only.
drop policy if exists team_files_listings_brokers on public.team_files;
create policy team_files_listings_brokers on public.team_files for select to authenticated
  using (public.is_broker() and key = 'sas/market-listings');

-- the empty row, on the same private team as the vault row
insert into public.team_files (team_id, key, body)
  select team_id, 'sas/market-listings', '{"v":1,"rows":[],"waiting":[]}'::jsonb from public.team_files where key = 'sas/vault-pins'
  on conflict do nothing;

-- p_body null: return the current copy. Otherwise replace it, unless it looks broken.
create or replace function public.listings_sync(p_token text, p_body jsonb default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare st vault_sync_state; cur jsonb; n_new int; n_old int;
begin
  select * into st from vault_sync_state where id = 1;
  if st.token_hash is null or p_token is null or length(p_token) < 40
     or encode(sha256(convert_to(p_token, 'UTF8')), 'hex') <> st.token_hash then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select body into cur from team_files where key = 'sas/market-listings' for update;
  if cur is null then raise exception 'no listings row to update'; end if;
  if p_body is null then return cur; end if;

  if jsonb_typeof(p_body -> 'rows') is distinct from 'array' or jsonb_typeof(p_body -> 'waiting') is distinct from 'array' then raise exception 'rows missing'; end if;
  if pg_column_size(p_body) > 8000000 then raise exception 'copy too large'; end if;
  n_new := jsonb_array_length(p_body -> 'rows') + jsonb_array_length(p_body -> 'waiting');
  n_old := jsonb_array_length(cur -> 'rows') + jsonb_array_length(cur -> 'waiting');
  if n_new < n_old * 0.8 then raise exception 'refused: % listings would replace %', n_new, n_old; end if;
  if exists (select 1 from jsonb_array_elements(p_body -> 'rows') r
              where jsonb_typeof(r -> 'at') is distinct from 'array' or r ->> 'id' is null) then
    raise exception 'a listing has no place or no id';
  end if;
  update team_files set body = p_body, updated_at = now() where key = 'sas/market-listings';
  return jsonb_build_object('saved', n_new, 'pins', jsonb_array_length(p_body -> 'rows'), 'before', n_old);
end $$;
revoke all on function public.listings_sync(text, jsonb) from public;
grant execute on function public.listings_sync(text, jsonb) to anon, authenticated;
