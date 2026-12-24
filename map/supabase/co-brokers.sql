-- Co-brokers on broker teams. Run once in the Supabase SQL Editor after broker-teams.sql. Safe to run again.
-- A broker who owns a team can add other active brokers (with "run teams" on) or a SAS admin as co-brokers,
-- with no approval. Co-brokers see the team, request clients (Mike still approves every client) and remove clients.
-- Suspending a broker cuts them off from every team, shared ones included.

alter table public.team_members add column if not exists role text not null default 'client';
alter table public.team_members drop constraint if exists team_members_role_check;
alter table public.team_members add constraint team_members_role_check check (role in ('client', 'broker'));

-- someone who runs this broker team: the owner, or a co-broker who is still active
create or replace function public.is_team_broker(t uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from teams x where x.id = t and x.broker_team and (
      (x.owner_id = auth.uid() and public.can_run_teams())
      or exists (select 1 from team_members m where m.team_id = x.id and m.user_id = auth.uid() and m.role = 'broker'
                   and (public.can_run_teams() or public.is_admin()))
    )
  )
$$;

create or replace function public.can_see_team(t uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from teams x where x.id = t and (
      (public.is_admin() and not x.broker_team)
      or (x.broker_team and x.owner_id = auth.uid() and public.is_broker())
      or exists (select 1 from team_members m where m.team_id = x.id and m.user_id = auth.uid()
                   and (m.expires_at is null or m.expires_at > now())
                   and (m.role = 'client' or public.is_broker() or public.is_admin()))
    )
  )
$$;

create or replace function public.my_team_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select team_id from team_members where user_id = auth.uid() and (expires_at is null or expires_at > now())
    and (role = 'client' or public.is_broker() or public.is_admin())
  union
  select id from teams where broker_team and owner_id = auth.uid() and public.is_broker()
$$;

-- add a co-broker by email (owner only)
create or replace function public.add_co_broker(t uuid, e text) returns text
language plpgsql security definer set search_path = public as $$
declare x teams; p profiles;
begin
  select * into x from teams where id = t;
  if x.id is null or not x.broker_team or x.owner_id <> auth.uid() or not public.can_run_teams() then
    raise exception 'Only the broker who created this team can add co-brokers.';
  end if;
  select * into p from profiles where lower(email) = lower(btrim(e));
  if p.id is null then raise exception 'No map login for that email.'; end if;
  if p.id = auth.uid() then raise exception 'You already run this team.'; end if;
  if not (p.is_admin or (p.is_broker and p.broker_teams_enabled and not p.broker_suspended)) then
    raise exception 'That person is not a broker who can run teams. Ask Mike to switch "run teams" on for them.';
  end if;
  insert into team_members (team_id, user_id, role, expires_at) values (t, p.id, 'broker', null)
    on conflict (team_id, user_id) do update set role = 'broker', expires_at = null, scope_bounds = null, scope_geojson = null;
  return coalesce(nullif(p.full_name, ''), p.email);
end $$;
grant execute on function public.add_co_broker(uuid, text) to authenticated;

-- removing people: the owner removes anyone; co-brokers remove clients; anyone can leave a team they co-broker
drop policy if exists members_broker_delete on public.team_members;
create policy members_broker_delete on public.team_members for delete to authenticated using (
  (role = 'client' and public.is_team_broker(team_id))
  or exists (select 1 from teams t where t.id = team_id and t.broker_team and t.owner_id = auth.uid() and public.is_broker())
  or (role = 'broker' and user_id = auth.uid())
);

-- co-brokers can request clients too (Mike still approves)
drop policy if exists invite_requests_insert on public.invite_requests;
create policy invite_requests_insert on public.invite_requests for insert to authenticated
  with check (public.can_run_teams() or public.is_admin());
drop policy if exists invite_requests_select on public.invite_requests;
create policy invite_requests_select on public.invite_requests for select to authenticated
  using (requested_by = auth.uid() or public.is_admin() or public.is_team_broker(team_id));

create or replace function public.invite_requests_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare t teams; me profiles;
begin
  select * into me from profiles where id = auth.uid();
  select * into t from teams where id = new.team_id;
  if t.id is null or not public.is_team_broker(t.id) then
    raise exception 'You can only request access for a team you run.';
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

-- alert emails: a broker team's owner and every active co-broker; SAS teams: the notify address
create or replace function public.team_alert_recipients(t uuid) returns setof text
language sql stable security definer set search_path = public as $$
  select p.email from teams x join profiles p on p.id = x.owner_id
   where x.id = t and x.broker_team and p.is_broker and not p.broker_suspended
  union
  select p.email from teams x join team_members m on m.team_id = x.id and m.role = 'broker' join profiles p on p.id = m.user_id
   where x.id = t and x.broker_team and (p.is_admin or (p.is_broker and not p.broker_suspended))
  union
  select s.notify_email from teams x, app_settings s where x.id = t and not x.broker_team and s.id = 1
$$;
revoke all on function public.team_alert_recipients(uuid) from public, anon, authenticated;

create or replace function public.notify_new_ping() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  s app_settings; who profiles; team_name text; link text; gmaps text; body text; bt boolean; owner uuid; rcpt text;
begin
  select * into s from app_settings where id = 1;
  select * into who from profiles where id = new.created_by;
  select name, broker_team, owner_id into team_name, bt, owner from teams where id = new.team_id;
  if not bt and who.is_admin then return new; end if;   -- SAS teams: no email when SAS pings   -- no email when SAS or the owning broker pings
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
  for rcpt in select e from public.team_alert_recipients(new.team_id) e where lower(e) <> lower(coalesce(who.email, '')) loop
    perform send_email(rcpt,
    case when bt then 'Map ping: ' else 'South Atlantic Sight ping: ' end || coalesce(nullif(new.label, ''), 'new site') || ' (' || team_name || ')', body, who.email);
  end loop;
  return new;
exception when others then
  raise warning 'ping email failed: %', sqlerrm;
  return new;
end $$;

create or replace function public.notify_new_note() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  s app_settings; who profiles; p pings; team_name text; link text; bt boolean; owner uuid; rcpt text;
begin
  select * into s from app_settings where id = 1;
  if not s.notify_on_notes then return new; end if;
  select * into who from profiles where id = new.author_id;
  select name, broker_team, owner_id into team_name, bt, owner from teams where id = new.team_id;
  if not bt and who.is_admin then return new; end if;   -- SAS teams: no email when SAS pings
  select * into p from pings where id = new.ping_id;
  link := case when bt then 'https://map.southatlanticsites.com/' else s.map_url end
          || '#c=' || round(p.lat::numeric, 5) || ',' || round(p.lng::numeric, 5) || '&z=17&p=' || p.id;
  for rcpt in select e from public.team_alert_recipients(new.team_id) e where lower(e) <> lower(coalesce(who.email, '')) loop
    perform send_email(rcpt,
    case when bt then 'Map note: ' else 'South Atlantic Sight note: ' end || coalesce(nullif(p.label, ''), 'pinged site') || ' (' || team_name || ')',
    '<div style="font-family:Arial,sans-serif;font-size:15px;color:#0B1A33;line-height:1.5"><p><b>' || h(new.author_name) ||
    '</b> added a note on <b>' || h(coalesce(nullif(p.label, ''), 'a pinged site')) || '</b>:</p><blockquote style="border-left:3px solid #C9A249;margin:0;padding:4px 12px">' ||
    replace(h(new.body), chr(10), '<br>') || '</blockquote><p><a href="' || h(link) || '">Open on the map</a></p></div>',
    who.email);
  end loop;
  return new;
exception when others then
  raise warning 'note email failed: %', sqlerrm;
  return new;
end $$;

-- people on a shared team can see the name of the broker who owns it
drop policy if exists profiles_select_team_owner on public.profiles;
create policy profiles_select_team_owner on public.profiles for select to authenticated using (
  exists (select 1 from teams x where x.owner_id = profiles.id and x.id in (select public.my_team_ids()))
);
