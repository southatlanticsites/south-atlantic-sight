-- Alert email subjects: every team's emails said "Culver's map ping/note" (left over from the first map).
-- Edits only that phrase in the live functions and leaves the rest as it is.
do $$
declare f text; d text; n int := 0;
begin
  foreach f in array array['notify_new_ping', 'notify_new_note'] loop
    d := pg_get_functiondef(('public.' || f)::regproc);
    if position('Culver''''s map ' in d) > 0 then
      execute replace(replace(d, 'Culver''''s map ping: ', 'South Atlantic Sight ping: '), 'Culver''''s map note: ', 'South Atlantic Sight note: ');
      n := n + 1;
    end if;
  end loop;
  raise notice '% functions updated', n;
end $$;
select p.proname, position('Culver' in pg_get_functiondef(p.oid)) > 0 as still_old, position('South Atlantic Sight' in pg_get_functiondef(p.oid)) > 0 as has_new,
       (select map_url from app_settings where id = 1) as link_base
from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname like 'notify_new_%';
