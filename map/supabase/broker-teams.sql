-- Broker teams: brokers create and run their own client teams; Mike (admin) cannot see those teams' pings or notes.
-- Every client needs Mike's approval and a signed agreement (link, signed date, expiry, geographic scope).
-- Run once in the Supabase SQL Editor after schema.sql, parkway.sql and broker.sql. Safe to run again.

-- ------------------------------------------------------------ columns
alter table public.profiles    add column if not exists broker_suspended boolean not null default false;
alter table public.profiles    add column if not exists broker_teams_enabled boolean not null default false;   -- Mike switches this on per broker
alter table public.teams       add column if not exists owner_id uuid references public.profiles (id) on delete set null;
alter table public.teams       add column if not exists broker_team boolean not null default false;
alter table public.team_members add column if not exists expires_at timestamptz;          -- access ends (agreement expiry)
alter table public.team_members add column if not exists scope_bounds jsonb;              -- [west, south, east, north] the client may see
alter table public.team_members add column if not exists scope_label text;
alter table public.team_members add column if not exists scope_geojson jsonb;            -- exact county shapes (Polygon/MultiPolygon) the client may use
alter table public.team_members add column if not exists agreement_url text;
alter table public.team_members add column if not exists agreement_signed_on date;
alter table public.team_members add column if not exists agreement_expires_on date;

-- ------------------------------------------------------------ who is an (active) broker
create or replace function public.is_broker() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_broker and not broker_suspended from profiles where id = auth.uid()), false)
$$;

create or replace function public.can_run_teams() returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_broker() and coalesce((select broker_teams_enabled from profiles where id = auth.uid()), false)
$$;

-- ------------------------------------------------------------ who can see a team
-- SAS admins see only SAS-owned teams. A broker's team is visible to that broker and to the
-- client members whose access has not expired. Nobody else, including admins.
create or replace function public.can_see_team(t uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from teams x where x.id = t and (
      (public.is_admin() and not x.broker_team)
      or (x.broker_team and x.owner_id = auth.uid() and public.is_broker())
      or exists (select 1 from team_members m where m.team_id = x.id and m.user_id = auth.uid()
                   and (m.expires_at is null or m.expires_at > now()))
    )
  )
$$;

create or replace function public.my_team_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select team_id from team_members where user_id = auth.uid() and (expires_at is null or expires_at > now())
  union
  select id from teams where broker_team and owner_id = auth.uid() and public.is_broker()
$$;

-- ------------------------------------------------------------ teams
create or replace function public.teams_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.is_admin() then
    new.owner_id := null; new.broker_team := false;
  elsif public.can_run_teams() then
    new.owner_id := auth.uid(); new.broker_team := true;
  else
    raise exception 'Only SAS admins and brokers can create teams.';
  end if;
  new.name := btrim(new.name);
  return new;
end $$;
drop trigger if exists teams_bi on public.teams;
create trigger teams_bi before insert on public.teams for each row execute function public.teams_before_insert();

drop policy if exists teams_admin on public.teams;
create policy teams_admin on public.teams for all to authenticated
  using (public.is_admin() and not broker_team) with check (public.is_admin() and not broker_team);
drop policy if exists teams_broker_insert on public.teams;
create policy teams_broker_insert on public.teams for insert to authenticated with check (public.can_run_teams());
drop policy if exists teams_broker_write on public.teams;
create policy teams_broker_write on public.teams for update to authenticated
  using (broker_team and owner_id = auth.uid() and public.is_broker())
  with check (broker_team and owner_id = auth.uid() and public.is_broker());
drop policy if exists teams_broker_delete on public.teams;
create policy teams_broker_delete on public.teams for delete to authenticated
  using (broker_team and owner_id = auth.uid() and public.is_broker());
-- people can rename; ownership can never be changed from the browser
revoke update on public.teams from authenticated;
grant update (name) on public.teams to authenticated;

-- ------------------------------------------------------------ team members
drop policy if exists members_admin on public.team_members;
create policy members_admin on public.team_members for all to authenticated
  using (public.is_admin() and exists (select 1 from teams t where t.id = team_id and not t.broker_team))
  with check (public.is_admin() and exists (select 1 from teams t where t.id = team_id and not t.broker_team));
-- a broker can remove people from their own teams; adding people only happens through an approved request
drop policy if exists members_broker_delete on public.team_members;
create policy members_broker_delete on public.team_members for delete to authenticated
  using (exists (select 1 from teams t where t.id = team_id and t.broker_team and t.owner_id = auth.uid() and public.is_broker()));

-- ------------------------------------------------------------ pings and notes: admins lose the blanket delete right
drop policy if exists pings_delete on public.pings;
create policy pings_delete on public.pings for delete to authenticated using (
  public.can_see_team(team_id) and (created_by = auth.uid() or public.is_admin()
    or exists (select 1 from teams t where t.id = team_id and t.owner_id = auth.uid()))
);
drop policy if exists notes_update on public.notes;
create policy notes_update on public.notes for update to authenticated
  using (public.can_see_team(team_id) and (author_id = auth.uid() or public.is_admin()))
  with check (public.can_see_team(team_id) and (author_id = auth.uid() or public.is_admin()));
drop policy if exists notes_delete on public.notes;
create policy notes_delete on public.notes for delete to authenticated using (
  public.can_see_team(team_id) and (author_id = auth.uid() or public.is_admin()
    or exists (select 1 from teams t where t.id = team_id and t.owner_id = auth.uid()))
);

-- team files (site lists, territory outlines): admins write only SAS teams; everyone with a role can read territory outlines
drop policy if exists team_files_admin on public.team_files;
create policy team_files_admin on public.team_files for all to authenticated
  using (public.is_admin() and exists (select 1 from teams t where t.id = team_id and not t.broker_team))
  with check (public.is_admin() and exists (select 1 from teams t where t.id = team_id and not t.broker_team));
drop policy if exists team_files_admin_territory on public.team_files;
create policy team_files_admin_territory on public.team_files for select to authenticated
  using (public.is_admin() and key like '%/territory');

-- true when (lng, lat) is inside a GeoJSON Polygon or MultiPolygon (holes respected)
create or replace function public.point_in_geojson(g jsonb, x float8, y float8) returns boolean
language plpgsql immutable as $$
declare
  polys jsonb; poly jsonb; ring jsonb; i int; j int; n int; inside boolean; hit boolean; a jsonb; b jsonb; r int;
begin
  if g ->> 'type' = 'Polygon' then polys := jsonb_build_array(g -> 'coordinates');
  elsif g ->> 'type' = 'MultiPolygon' then polys := g -> 'coordinates';
  else return false; end if;
  for p in 0 .. jsonb_array_length(polys) - 1 loop
    poly := polys -> p; hit := false;
    for r in 0 .. jsonb_array_length(poly) - 1 loop
      ring := poly -> r; n := jsonb_array_length(ring); inside := false; j := n - 1;
      for i in 0 .. n - 1 loop
        a := ring -> i; b := ring -> j;
        if ((a ->> 1)::float8 > y) <> ((b ->> 1)::float8 > y)
           and x < ((b ->> 0)::float8 - (a ->> 0)::float8) * (y - (a ->> 1)::float8) / ((b ->> 1)::float8 - (a ->> 1)::float8) + (a ->> 0)::float8 then
          inside := not inside;
        end if;
        j := i;
      end loop;
      if inside then hit := not hit; end if;   -- even-odd across outer ring and holes
    end loop;
    if hit then return true; end if;
  end loop;
  return false;
end $$;

-- ------------------------------------------------------------ pings must stay inside the client's agreed area
create or replace function public.pings_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare sc jsonb; gj jsonb;
begin
  new.created_by := auth.uid();
  new.created_by_name := coalesce((select nullif(full_name, '') from profiles where id = auth.uid()),
                                  (select email from profiles where id = auth.uid()), '');
  new.status := 'new';
  new.created_at := now();
  new.updated_at := now();
  select scope_bounds, scope_geojson into sc, gj from team_members
   where team_id = new.team_id and user_id = auth.uid() and (expires_at is null or expires_at > now());
  if (sc is not null or gj is not null) and not public.is_admin() and not exists (select 1 from teams t where t.id = new.team_id and t.owner_id = auth.uid()) then
    if not (case when gj is not null then public.point_in_geojson(gj, new.lng, new.lat)
                 else new.lng between (sc ->> 0)::float8 and (sc ->> 2)::float8 and new.lat between (sc ->> 1)::float8 and (sc ->> 3)::float8 end) then
      raise exception 'That spot is outside the area covered by your agreement with South Atlantic Sites.';
    end if;
  end if;
  return new;
end $$;

-- ------------------------------------------------------------ alerts go to the broker who owns the team
create or replace function public.team_alert_email(t uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select p.email from teams x join profiles p on p.id = x.owner_id where x.id = t and x.broker_team),
                  (select notify_email from app_settings where id = 1))
$$;
revoke all on function public.team_alert_email(uuid) from public, anon, authenticated;

create or replace function public.notify_new_ping() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  s app_settings; who profiles; team_name text; link text; gmaps text; body text; bt boolean; owner uuid;
begin
  select * into s from app_settings where id = 1;
  select * into who from profiles where id = new.created_by;
  select name, broker_team, owner_id into team_name, bt, owner from teams where id = new.team_id;
  if who.is_admin or who.id = owner then return new; end if;   -- no email when SAS or the owning broker pings
  link := case when bt then 'https://map.southatlanticsites.com/' else s.map_url end
          || '#c=' || round(new.lat::numeric, 5) || ',' || round(new.lng::numeric, 5) || '&z=17&p=' || new.id;
  gmaps := 'https://www.google.com/maps/search/?api=1&query=' || round(new.lat::numeric, 6) || ',' || round(new.lng::numeric, 6);
  body :=
    '<div style="font-family:Arial,sans-serif;font-size:15px;color:#0B1A33;line-height:1.5">' ||
    '<p><b>' || h(new.created_by_name) || '</b> (' || h(team_name) || ') pinged a site on the map.</p>' ||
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
  perform send_email(public.team_alert_email(new.team_id),
    case when bt then 'Map ping: ' else 'South Atlantic Sight ping: ' end || coalesce(nullif(new.label, ''), 'new site') || ' (' || team_name || ')', body, who.email);
  return new;
exception when others then
  raise warning 'ping email failed: %', sqlerrm;
  return new;
end $$;

create or replace function public.notify_new_note() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  s app_settings; who profiles; p pings; team_name text; link text; bt boolean; owner uuid;
begin
  select * into s from app_settings where id = 1;
  if not s.notify_on_notes then return new; end if;
  select * into who from profiles where id = new.author_id;
  select name, broker_team, owner_id into team_name, bt, owner from teams where id = new.team_id;
  if who.is_admin or who.id = owner then return new; end if;
  select * into p from pings where id = new.ping_id;
  link := case when bt then 'https://map.southatlanticsites.com/' else s.map_url end
          || '#c=' || round(p.lat::numeric, 5) || ',' || round(p.lng::numeric, 5) || '&z=17&p=' || p.id;
  perform send_email(public.team_alert_email(new.team_id),
    case when bt then 'Map note: ' else 'South Atlantic Sight note: ' end || coalesce(nullif(p.label, ''), 'pinged site') || ' (' || team_name || ')',
    '<div style="font-family:Arial,sans-serif;font-size:15px;color:#0B1A33;line-height:1.5"><p><b>' || h(new.author_name) ||
    '</b> added a note on <b>' || h(coalesce(nullif(p.label, ''), 'a pinged site')) || '</b>:</p><blockquote style="border-left:3px solid #C9A249;margin:0;padding:4px 12px">' ||
    replace(h(new.body), chr(10), '<br>') || '</blockquote><p><a href="' || h(link) || '">Open on the map</a></p></div>',
    who.email);
  return new;
exception when others then
  raise warning 'note email failed: %', sqlerrm;
  return new;
end $$;

-- ------------------------------------------------------------ access requests (broker asks, Mike approves)
create table if not exists public.invite_requests (
  id                   uuid primary key default gen_random_uuid(),
  requested_by         uuid not null references public.profiles (id) on delete cascade,
  requester_name       text not null default '',
  requester_email      text not null default '',
  team_id              uuid not null references public.teams (id) on delete cascade,
  team_name            text not null default '',
  client_name          text not null check (length(btrim(client_name)) between 1 and 120),
  client_email         text not null check (client_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  client_company       text not null default '',
  agreement_url        text not null check (agreement_url ~* '^https://'),
  agreement_signed_on  date not null,
  agreement_expires_on date not null,
  scope_areas          text[] not null check (array_length(scope_areas, 1) between 1 and 40),   -- e.g. county:37183, place:3755000, msa:39580, csa:450
  scope_label          text not null default '',
  scope_bounds         jsonb,
  status               text not null default 'pending' check (status in ('pending', 'approved', 'denied', 'cancelled')),
  decision_note        text not null default '',
  decided_at           timestamptz,
  created_at           timestamptz not null default now()
);
create index if not exists invite_requests_status on public.invite_requests (status, created_at desc);

create or replace function public.invite_requests_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare t teams; me profiles;
begin
  select * into me from profiles where id = auth.uid();
  select * into t from teams where id = new.team_id;
  if not public.can_run_teams() or t.id is null or not t.broker_team or t.owner_id <> auth.uid() then
    raise exception 'You can only request access for a team you own.';
  end if;
  if new.agreement_expires_on <= new.agreement_signed_on then raise exception 'The agreement must expire after it was signed.'; end if;
  if new.agreement_expires_on <= current_date then raise exception 'That agreement has already expired.'; end if;
  if exists (select 1 from unnest(new.scope_areas) c where c !~ '^(county|place|msa|csa):[0-9]{2,7}$') then raise exception 'Unknown area.'; end if;
  new.requested_by := auth.uid();
  new.requester_name := coalesce(nullif(me.full_name, ''), me.email);
  new.requester_email := me.email;
  new.team_name := t.name;
  new.client_email := lower(btrim(new.client_email));
  new.status := 'pending'; new.decision_note := ''; new.decided_at := null; new.created_at := now();
  return new;
end $$;
drop trigger if exists invite_requests_bi on public.invite_requests;
create trigger invite_requests_bi before insert on public.invite_requests for each row execute function public.invite_requests_before_insert();

-- email Mike when a request arrives
create or replace function public.invite_requests_notify() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform send_email((select notify_email from app_settings where id = 1),
    'Client access request: ' || new.client_name || ' (from ' || new.requester_name || ')',
    '<div style="font-family:Arial,sans-serif;font-size:15px;color:#0B1A33;line-height:1.5"><p><b>' || h(new.requester_name) ||
    '</b> asks to give <b>' || h(new.client_name) || '</b> (' || h(new.client_email) || ') access to the map.</p>' ||
    '<p>Agreement signed ' || new.agreement_signed_on || ', expires ' || new.agreement_expires_on || '. Area: ' || h(new.scope_label) || '.</p>' ||
    '<p><a href="' || h(new.agreement_url) || '">Signed agreement</a> &middot; <a href="https://map.southatlanticsites.com/">Approve or deny in the map (Admin)</a></p></div>',
    new.requester_email);
  return new;
exception when others then
  raise warning 'request email failed: %', sqlerrm;
  return new;
end $$;
drop trigger if exists invite_requests_ai on public.invite_requests;
create trigger invite_requests_ai after insert on public.invite_requests for each row execute function public.invite_requests_notify();

alter table public.invite_requests enable row level security;
grant select, insert, delete on public.invite_requests to authenticated;
grant update (status, decision_note) on public.invite_requests to authenticated;
revoke all on public.invite_requests from anon;
drop policy if exists invite_requests_select on public.invite_requests;
create policy invite_requests_select on public.invite_requests for select to authenticated
  using (requested_by = auth.uid() or public.is_admin());
drop policy if exists invite_requests_insert on public.invite_requests;
create policy invite_requests_insert on public.invite_requests for insert to authenticated with check (public.can_run_teams());
drop policy if exists invite_requests_decide on public.invite_requests;
create policy invite_requests_decide on public.invite_requests for update to authenticated using (public.is_admin() and status = 'pending') with check (public.is_admin());
drop policy if exists invite_requests_delete on public.invite_requests;
create policy invite_requests_delete on public.invite_requests for delete to authenticated
  using (requested_by = auth.uid() and status = 'pending');

-- tell the broker how Mike decided
create or replace function public.invite_requests_decided() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.status = 'pending' and new.status in ('approved', 'denied') then
    perform send_email(new.requester_email,
      case when new.status = 'approved' then 'Approved: ' else 'Not approved: ' end || new.client_name,
      '<div style="font-family:Arial,sans-serif;font-size:15px"><p>Your request to give <b>' || h(new.client_name) || '</b> access to the map was <b>' || new.status || '</b>.' ||
      case when new.status = 'approved' then ' They have been emailed a sign-in link. Access ends ' || new.agreement_expires_on || '.' else '' end ||
      case when new.decision_note <> '' then ' Note: ' || h(new.decision_note) else '' end || '</p></div>');
  end if;
  return new;
exception when others then
  raise warning 'decision email failed: %', sqlerrm;
  return new;
end $$;
drop trigger if exists invite_requests_au on public.invite_requests;
create trigger invite_requests_au after update on public.invite_requests for each row execute function public.invite_requests_decided();

-- ------------------------------------------------------------ suspend / reinstate a broker (admin only)
create or replace function public.set_broker_flags(u uuid, suspended boolean, teams boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  update profiles set broker_suspended = suspended, broker_teams_enabled = teams where id = u and is_broker and not is_admin;
end $$;
grant execute on function public.set_broker_flags(uuid, boolean, boolean) to authenticated;

grant select, insert, update, delete on public.invite_requests to service_role;
