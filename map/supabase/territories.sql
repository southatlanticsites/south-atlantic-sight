-- Development territories are for a team's own members only (Mike, 2026-12-31). Safe to run again.
-- Brokers lose the read-every-outline rule. Members, brokers on a team included, still read their own through team_files_select.
-- To undo: create policy team_files_broker on public.team_files for select to authenticated
--            using (public.is_broker() and key like '%/territory');
drop policy if exists team_files_broker on public.team_files;
