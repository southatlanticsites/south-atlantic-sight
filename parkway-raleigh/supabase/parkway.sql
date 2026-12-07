-- Parkway downtown Raleigh parking map: private data and shared notes.
-- Add-on to ../../culvers/supabase/schema.sql (same Supabase project, same logins and teams).
-- Run once in the Supabase SQL Editor (safe to run again).
--
-- Who sees what (enforced by the database):
--   * team_files: the map's site list. Only members of the owning team (and SAS admins) can read it.
--   * site_notes: notes on a site. Team members and admins read them; anyone on the team can add
--     notes; people edit or delete only their own notes (admins can remove any).
--   * A note from a client (not an admin) emails app_settings.notify_email.

create table if not exists public.team_files (
  team_id    uuid not null references public.teams (id) on delete cascade,
  key        text not null,
  body       jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (team_id, key)
);

create table if not exists public.site_notes (
  id          uuid primary key default gen_random_uuid(),
  team_id     uuid not null references public.teams (id) on delete cascade,
  map_key     text not null,                    -- e.g. 'parkway-raleigh'
  site_id     text not null,                    -- the site's id in that map's site list
  author_id   uuid references public.profiles (id) on delete set null,
  author_name text not null default '',
  note_date   text not null default '',         -- date the note is about (for imported history)
  source      text not null default '',         -- Email, Drive, Map
  title       text not null default '',
  body        text not null check (length(btrim(body)) between 1 and 5000),
  created_at  timestamptz not null default now(),
  edited_at   timestamptz
);
create index if not exists site_notes_site on public.site_notes (map_key, site_id, created_at);

-- author, name and date come from the database, not the browser (admins may import history)
create or replace function public.site_notes_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    new.author_id := auth.uid();
    new.author_name := coalesce((select nullif(full_name, '') from profiles where id = auth.uid()),
                                (select email from profiles where id = auth.uid()), '');
    new.created_at := now();
    if not public.is_admin() then
      new.source := 'Map';
      new.note_date := to_char(now() at time zone 'America/New_York', 'YYYY-MM-DD');
      new.title := '';
    end if;
  end if;
  new.edited_at := null;
  new.body := btrim(new.body);
  return new;
end $$;
drop trigger if exists site_notes_bi on public.site_notes;
create trigger site_notes_bi before insert on public.site_notes
  for each row execute function public.site_notes_before_insert();

create or replace function public.site_notes_before_update() returns trigger
language plpgsql as $$
begin
  new.edited_at := now();
  new.body := btrim(new.body);
  return new;
end $$;
drop trigger if exists site_notes_bu on public.site_notes;
create trigger site_notes_bu before update on public.site_notes
  for each row execute function public.site_notes_before_update();

-- email SAS when a client adds a note
create or replace function public.notify_site_note() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  s app_settings;
  who profiles;
  team_name text;
  site_name text;
  link text;
begin
  select * into s from app_settings where id = 1;
  select * into who from profiles where id = new.author_id;
  if who.id is null or who.is_admin then return new; end if;
  select name into team_name from teams where id = new.team_id;
  select coalesce(x ->> 'name', 'a site') into site_name
    from team_files f, jsonb_array_elements(f.body) x
    where f.team_id = new.team_id and f.key = new.map_key || '/sites' and x ->> 'id' = new.site_id
    limit 1;
  link := 'https://southatlanticsites.github.io/south-atlantic-sight/' || new.map_key || '/#s=' || new.site_id;
  perform send_email(s.notify_email,
    'Map note: ' || coalesce(site_name, 'site') || ' (' || team_name || ')',
    '<div style="font-family:Arial,sans-serif;font-size:15px;color:#14202a;line-height:1.5"><p><b>' || h(new.author_name) ||
    '</b> added a note on <b>' || h(coalesce(site_name, 'a site')) || '</b>:</p><blockquote style="border-left:3px solid #7a3db8;margin:0;padding:4px 12px">' ||
    replace(h(new.body), chr(10), '<br>') || '</blockquote><p><a href="' || h(link) || '">Open on the map</a></p></div>',
    who.email);
  return new;
exception when others then
  raise warning 'site note email failed: %', sqlerrm;
  return new;
end $$;
drop trigger if exists site_notes_notify on public.site_notes;
create trigger site_notes_notify after insert on public.site_notes
  for each row execute function public.notify_site_note();

-- ---------------------------------------------------------------- access
grant select, insert, update, delete on public.team_files, public.site_notes to authenticated;
revoke all on public.team_files, public.site_notes from anon;
alter table public.team_files enable row level security;
alter table public.site_notes enable row level security;

drop policy if exists team_files_select on public.team_files;
create policy team_files_select on public.team_files for select to authenticated using (public.can_see_team(team_id));
drop policy if exists team_files_admin on public.team_files;
create policy team_files_admin on public.team_files for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists site_notes_select on public.site_notes;
create policy site_notes_select on public.site_notes for select to authenticated using (public.can_see_team(team_id));
drop policy if exists site_notes_insert on public.site_notes;
create policy site_notes_insert on public.site_notes for insert to authenticated with check (public.can_see_team(team_id));
drop policy if exists site_notes_update on public.site_notes;
create policy site_notes_update on public.site_notes for update to authenticated
  using (author_id = auth.uid() or public.is_admin()) with check (author_id = auth.uid() or public.is_admin());
drop policy if exists site_notes_delete on public.site_notes;
create policy site_notes_delete on public.site_notes for delete to authenticated using (author_id = auth.uid() or public.is_admin());

-- live updates for notes
do $$ begin
  alter publication supabase_realtime add table public.site_notes;
exception when duplicate_object then null; end $$;

-- the Parkway team
insert into public.teams (name) values ('Parkway Corporation') on conflict (name) do nothing;
