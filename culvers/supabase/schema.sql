-- South Atlantic Sight for Culver's: logins, teams, pings and notes.
-- Run this whole file once in the Supabase SQL Editor (it is safe to run again).
--
-- Who sees what (enforced by the database, not the web page):
--   * A client sees only the teams they belong to, and only those teams' pings and notes.
--   * Admins (South Atlantic Sites) see and manage everything.
--   * Each note carries its author's name and date, filled in by the database so it can't be faked.
--   * A new ping emails the address in app_settings.notify_email through Resend.

create extension if not exists pg_net;

-- ---------------------------------------------------------------- settings
create table if not exists public.app_settings (
  id              int primary key default 1 check (id = 1),
  notify_email    text not null default 'mike@southatlanticsites.com',
  from_email      text not null default 'South Atlantic Sight <map@southatlanticsites.com>',
  map_url         text not null default 'https://southatlanticsites.github.io/south-atlantic-sight/culvers/',
  -- note emails are on: map emails are filed under a Gmail label (skipping the inbox) and read by a Claude brief
  notify_on_notes boolean not null default true,
  -- people who become admins automatically when their account is created
  admin_emails    text[] not null default array['mike@southatlanticsites.com']
);
insert into public.app_settings (id) values (1) on conflict (id) do nothing;
alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon, authenticated;

-- ---------------------------------------------------------------- people and teams
create table if not exists public.profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  email      text not null,
  full_name  text not null default '',
  company    text not null default '',
  is_admin   boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.teams (
  id         uuid primary key default gen_random_uuid(),
  name       text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists public.team_members (
  team_id  uuid not null references public.teams (id) on delete cascade,
  user_id  uuid not null references public.profiles (id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (team_id, user_id)
);
create index if not exists team_members_user on public.team_members (user_id);

-- ---------------------------------------------------------------- pings and notes
create table if not exists public.pings (
  id              uuid primary key default gen_random_uuid(),
  team_id         uuid not null references public.teams (id) on delete cascade,
  lat             double precision not null check (lat between 33 and 37.5),
  lng             double precision not null check (lng between -85 and -75),
  label           text not null default '',        -- street address or place name
  parcel_pin      text not null default '',
  parcel_owner    text not null default '',
  parcel_acres    numeric,
  county          text not null default '',
  status          text not null default 'new' check (status in ('new', 'reviewing', 'pursuing', 'passed')),
  created_by      uuid references public.profiles (id) on delete set null,
  created_by_name text not null default '',
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists pings_team on public.pings (team_id, created_at desc);

create table if not exists public.notes (
  id          uuid primary key default gen_random_uuid(),
  ping_id     uuid not null references public.pings (id) on delete cascade,
  team_id     uuid not null references public.teams (id) on delete cascade,
  author_id   uuid references public.profiles (id) on delete set null,
  author_name text not null default '',
  body        text not null check (length(btrim(body)) between 1 and 5000),
  created_at  timestamptz not null default now(),
  edited_at   timestamptz
);
create index if not exists notes_ping on public.notes (ping_id, created_at);

-- ---------------------------------------------------------------- helper functions
-- security definer so the row-level rules below can look up membership without recursion
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from profiles where id = auth.uid()), false)
$$;

create or replace function public.my_team_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select team_id from team_members where user_id = auth.uid()
$$;

create or replace function public.can_see_team(t uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin() or exists (select 1 from team_members where team_id = t and user_id = auth.uid())
$$;

-- profile row for every new login; admins are recognized by email
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, email, full_name, company, is_admin)
  values (
    new.id,
    lower(new.email),
    coalesce(new.raw_user_meta_data ->> 'full_name', ''),
    coalesce(new.raw_user_meta_data ->> 'company', ''),
    lower(new.email) = any (select lower(unnest(admin_emails)) from app_settings where id = 1)
  )
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- pings: who made it is set by the database, not by the browser
create or replace function public.pings_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.created_by := auth.uid();
  new.created_by_name := coalesce((select nullif(full_name, '') from profiles where id = auth.uid()),
                                  (select email from profiles where id = auth.uid()), '');
  new.status := 'new';
  new.created_at := now();
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists pings_bi on public.pings;
create trigger pings_bi before insert on public.pings
  for each row execute function public.pings_before_insert();

create or replace function public.pings_before_update() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists pings_bu on public.pings;
create trigger pings_bu before update on public.pings
  for each row execute function public.pings_before_update();

-- notes: author, name, date and team are set by the database
create or replace function public.notes_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.author_id := auth.uid();
  new.author_name := coalesce((select nullif(full_name, '') from profiles where id = auth.uid()),
                              (select email from profiles where id = auth.uid()), '');
  new.team_id := (select team_id from pings where id = new.ping_id);
  new.created_at := now();
  new.edited_at := null;
  new.body := btrim(new.body);
  return new;
end $$;
drop trigger if exists notes_bi on public.notes;
create trigger notes_bi before insert on public.notes
  for each row execute function public.notes_before_insert();

create or replace function public.notes_before_update() returns trigger
language plpgsql as $$
begin
  new.edited_at := now();
  new.body := btrim(new.body);
  return new;
end $$;
drop trigger if exists notes_bu on public.notes;
create trigger notes_bu before update on public.notes
  for each row execute function public.notes_before_update();

-- a note counts as activity on its ping (keeps the Pings list sorted by latest activity)
create or replace function public.notes_touch_ping() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update pings set updated_at = now() where id = new.ping_id;
  return new;
end $$;
drop trigger if exists notes_ai_touch on public.notes;
create trigger notes_ai_touch after insert on public.notes
  for each row execute function public.notes_touch_ping();

-- ---------------------------------------------------------------- email alerts (Resend)
-- The Resend API key is kept in Supabase Vault under the name 'resend_api_key'.
create or replace function public.send_email(to_addr text, subject text, html text, reply_to text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  k text;
  s app_settings;
  payload jsonb;
begin
  select decrypted_secret into k from vault.decrypted_secrets where name = 'resend_api_key' limit 1;
  if k is null then
    raise warning 'resend_api_key is not in Vault; email not sent';
    return;
  end if;
  select * into s from app_settings where id = 1;
  payload := jsonb_build_object('from', s.from_email, 'to', jsonb_build_array(to_addr), 'subject', subject, 'html', html);
  if reply_to is not null and reply_to <> '' then
    payload := payload || jsonb_build_object('reply_to', reply_to);
  end if;
  perform net.http_post(
    url := 'https://api.resend.com/emails',
    body := payload,
    headers := jsonb_build_object('Authorization', 'Bearer ' || k, 'Content-Type', 'application/json')
  );
end $$;
revoke all on function public.send_email(text, text, text, text) from public, anon, authenticated;

create or replace function public.h(t text) returns text language sql immutable as $$
  select replace(replace(replace(replace(coalesce(t, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '"', '&quot;')
$$;

create or replace function public.notify_new_ping() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  s app_settings;
  who profiles;
  team_name text;
  link text;
  gmaps text;
  body text;
begin
  select * into s from app_settings where id = 1;
  select * into who from profiles where id = new.created_by;
  if who.is_admin then return new; end if;         -- no email when SAS pings its own sites
  select name into team_name from teams where id = new.team_id;
  link := s.map_url || '#c=' || round(new.lat::numeric, 5) || ',' || round(new.lng::numeric, 5) || '&z=17&p=' || new.id;
  gmaps := 'https://www.google.com/maps/search/?api=1&query=' || round(new.lat::numeric, 6) || ',' || round(new.lng::numeric, 6);
  body :=
    '<div style="font-family:Arial,sans-serif;font-size:15px;color:#0B1A33;line-height:1.5">' ||
    '<p><b>' || h(new.created_by_name) || '</b> (' || h(team_name) || ') pinged a site on the Culver''s map.</p>' ||
    '<table style="border-collapse:collapse;font-size:14px">' ||
    '<tr><td style="padding:2px 14px 2px 0;color:#667">Site</td><td><b>' || h(coalesce(nullif(new.label, ''), 'Unnamed spot')) || '</b></td></tr>' ||
    case when new.parcel_pin <> '' then '<tr><td style="padding:2px 14px 2px 0;color:#667">Parcel ID</td><td>' || h(new.parcel_pin) || '</td></tr>' else '' end ||
    case when new.parcel_owner <> '' then '<tr><td style="padding:2px 14px 2px 0;color:#667">Owner</td><td>' || h(new.parcel_owner) || '</td></tr>' else '' end ||
    case when new.parcel_acres is not null then '<tr><td style="padding:2px 14px 2px 0;color:#667">Acres</td><td>' || round(new.parcel_acres, 2) || '</td></tr>' else '' end ||
    case when new.county <> '' then '<tr><td style="padding:2px 14px 2px 0;color:#667">County</td><td>' || h(new.county) || '</td></tr>' else '' end ||
    '<tr><td style="padding:2px 14px 2px 0;color:#667">Pinged by</td><td>' || h(new.created_by_name) || ' &lt;' || h(who.email) || '&gt;</td></tr>' ||
    '</table>' ||
    '<p><a href="' || h(link) || '" style="background:#0B1A33;color:#fff;padding:9px 16px;border-radius:5px;text-decoration:none;display:inline-block">Open on the map</a>' ||
    ' &nbsp; <a href="' || h(gmaps) || '">Google Maps</a></p>' ||
    '<p style="color:#667;font-size:12px">Reply to this email to answer ' || h(new.created_by_name) || ' directly.</p></div>';
  perform send_email(s.notify_email, 'South Atlantic Sight ping: ' || coalesce(nullif(new.label, ''), 'new site') || ' (' || team_name || ')', body, who.email);
  return new;
exception when others then
  raise warning 'ping email failed: %', sqlerrm;   -- never block the ping because of email
  return new;
end $$;
drop trigger if exists pings_notify on public.pings;
create trigger pings_notify after insert on public.pings
  for each row execute function public.notify_new_ping();

-- email on every client note too (turn off with: update app_settings set notify_on_notes = false;)
create or replace function public.notify_new_note() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  s app_settings;
  who profiles;
  p pings;
  team_name text;
  link text;
begin
  select * into s from app_settings where id = 1;
  if not s.notify_on_notes then return new; end if;
  select * into who from profiles where id = new.author_id;
  if who.is_admin then return new; end if;
  select * into p from pings where id = new.ping_id;
  select name into team_name from teams where id = new.team_id;
  link := s.map_url || '#c=' || round(p.lat::numeric, 5) || ',' || round(p.lng::numeric, 5) || '&z=17&p=' || p.id;
  perform send_email(s.notify_email,
    'South Atlantic Sight note: ' || coalesce(nullif(p.label, ''), 'pinged site') || ' (' || team_name || ')',
    '<div style="font-family:Arial,sans-serif;font-size:15px;color:#0B1A33;line-height:1.5"><p><b>' || h(new.author_name) ||
    '</b> added a note on <b>' || h(coalesce(nullif(p.label, ''), 'a pinged site')) || '</b>:</p><blockquote style="border-left:3px solid #C9A249;margin:0;padding:4px 12px">' ||
    replace(h(new.body), chr(10), '<br>') || '</blockquote><p><a href="' || h(link) || '">Open on the map</a></p></div>',
    who.email);
  return new;
exception when others then
  raise warning 'note email failed: %', sqlerrm;
  return new;
end $$;
drop trigger if exists notes_notify on public.notes;
create trigger notes_notify after insert on public.notes
  for each row execute function public.notify_new_note();

-- ---------------------------------------------------------------- table access
-- Granted explicitly (new Supabase projects may not expose tables automatically).
-- Row-level security below still decides which rows each person can touch.
grant usage on schema public to anon, authenticated;
-- Edge Functions use service_role. Supabase normally grants it table access by default, but this
-- project was created with automatic API grants off, so grant it explicitly (2026-12-07 fix:
-- invite-client returned 403 because it could not read profiles).
grant usage on schema public to service_role;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
alter default privileges in schema public grant select, insert, update, delete on tables to service_role;
alter default privileges in schema public grant usage, select on sequences to service_role;
grant select, insert, update, delete on public.profiles, public.teams, public.team_members, public.pings, public.notes to authenticated;
grant execute on function public.is_admin(), public.my_team_ids(), public.can_see_team(uuid) to authenticated;

-- ---------------------------------------------------------------- row-level security
alter table public.profiles     enable row level security;
alter table public.teams        enable row level security;
alter table public.team_members enable row level security;
alter table public.pings        enable row level security;
alter table public.notes        enable row level security;

-- profiles: yourself, your teammates, or everyone if admin
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated using (
  id = auth.uid() or public.is_admin()
  or exists (select 1 from team_members m where m.user_id = profiles.id and m.team_id in (select public.my_team_ids()))
);
drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles for update to authenticated
  using (id = auth.uid() or public.is_admin()) with check (id = auth.uid() or public.is_admin());
-- people may change their own name and company, never is_admin or email
revoke update on public.profiles from authenticated;
grant update (full_name, company) on public.profiles to authenticated;

-- teams
drop policy if exists teams_select on public.teams;
create policy teams_select on public.teams for select to authenticated using (public.can_see_team(id));
drop policy if exists teams_admin on public.teams;
create policy teams_admin on public.teams for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- team members
drop policy if exists members_select on public.team_members;
create policy members_select on public.team_members for select to authenticated using (public.can_see_team(team_id));
drop policy if exists members_admin on public.team_members;
create policy members_admin on public.team_members for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- pings: team members see and add; anyone on the team can change the status or label;
-- only the person who pinged it (or an admin) can delete it
drop policy if exists pings_select on public.pings;
create policy pings_select on public.pings for select to authenticated using (public.can_see_team(team_id));
drop policy if exists pings_insert on public.pings;
create policy pings_insert on public.pings for insert to authenticated with check (public.can_see_team(team_id));
drop policy if exists pings_update on public.pings;
create policy pings_update on public.pings for update to authenticated
  using (public.can_see_team(team_id)) with check (public.can_see_team(team_id));
drop policy if exists pings_delete on public.pings;
create policy pings_delete on public.pings for delete to authenticated using (created_by = auth.uid() or public.is_admin());
revoke update on public.pings from authenticated;
grant update (status, label) on public.pings to authenticated;

-- notes: everyone on the team reads them; you edit or delete your own (admins any)
drop policy if exists notes_select on public.notes;
create policy notes_select on public.notes for select to authenticated using (public.can_see_team(team_id));
drop policy if exists notes_insert on public.notes;
create policy notes_insert on public.notes for insert to authenticated with check (
  exists (select 1 from pings p where p.id = ping_id and public.can_see_team(p.team_id))
);
drop policy if exists notes_update on public.notes;
create policy notes_update on public.notes for update to authenticated
  using (author_id = auth.uid() or public.is_admin()) with check (author_id = auth.uid() or public.is_admin());
drop policy if exists notes_delete on public.notes;
create policy notes_delete on public.notes for delete to authenticated using (author_id = auth.uid() or public.is_admin());
revoke update on public.notes from authenticated;
grant update (body) on public.notes to authenticated;

-- nobody signed out gets anything
revoke all on public.profiles, public.teams, public.team_members, public.pings, public.notes from anon;

-- ---------------------------------------------------------------- keep-awake
-- Supabase pauses free projects after a quiet week. A scheduled GitHub Action calls this every
-- few days (it reads nothing private and works without signing in).
create or replace function public.keepalive() returns timestamptz
language sql stable as $$ select now() $$;
grant execute on function public.keepalive() to anon, authenticated;

-- ---------------------------------------------------------------- live updates
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table public.pings; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.notes; exception when duplicate_object then null; end;
  end if;
end $$;
