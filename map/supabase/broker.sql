-- One-link map: SAS broker logins and Mike's private list.
-- Run once in the Supabase SQL Editor (safe to run again). Run AFTER culvers/supabase/schema.sql and parkway-raleigh/supabase/parkway.sql.
--
-- Brokers (any @southatlanticsites.com login that is not an admin) see the full map, the SAS listings and every
-- team's development territory outline. They do NOT see any client team's pings, notes or site lists.
-- Admins (app_settings.admin_emails, Mike only by default) see everything.

alter table public.profiles add column if not exists is_broker boolean not null default false;

create or replace function public.is_broker() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_broker from profiles where id = auth.uid()), false)
$$;
grant execute on function public.is_broker() to authenticated;

-- new logins on the firm's domain are brokers (unless they are admins)
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare adm boolean;
begin
  adm := lower(new.email) = any (select lower(unnest(admin_emails)) from app_settings where id = 1);
  insert into profiles (id, email, full_name, company, is_admin, is_broker)
  values (
    new.id,
    lower(new.email),
    coalesce(new.raw_user_meta_data ->> 'full_name', ''),
    coalesce(new.raw_user_meta_data ->> 'company', ''),
    adm,
    (not adm) and lower(new.email) like '%@southatlanticsites.com'
  )
  on conflict (id) do nothing;
  return new;
end $$;

-- existing firm logins
update public.profiles set is_broker = true
 where lower(email) like '%@southatlanticsites.com' and not is_admin and not is_broker;

-- people can never change is_broker themselves (only name and company, as before)
revoke update on public.profiles from authenticated;
grant update (full_name, company) on public.profiles to authenticated;

-- brokers read the territory outlines only (key ends in /territory), never site lists
drop policy if exists team_files_broker on public.team_files;
create policy team_files_broker on public.team_files for select to authenticated
  using (public.is_broker() and key like '%/territory');

-- brokers can read teammate names for the territory layer; nothing else changes for them
-- Mike's private list: a team only he belongs to. Clients and brokers never see it.
insert into public.teams (name)
select 'SAS - Mike (private)'
where not exists (select 1 from public.teams where name = 'SAS - Mike (private)');

insert into public.team_members (team_id, user_id)
select t.id, p.id from public.teams t, public.profiles p
where t.name = 'SAS - Mike (private)' and lower(p.email) = 'mike@southatlanticsites.com'
on conflict do nothing;
