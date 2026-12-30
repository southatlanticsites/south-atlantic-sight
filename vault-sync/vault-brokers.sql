-- Lets SAS brokers read the vault pins (sale comps and distress signals). Read only, that one row only.
-- is_broker() is false for clients and for suspended brokers. Run once after broker-teams.sql; safe to run again.
-- To close it again: drop policy team_files_vault_brokers on public.team_files;
drop policy if exists team_files_vault_brokers on public.team_files;
create policy team_files_vault_brokers on public.team_files for select to authenticated
  using (public.is_broker() and key = 'sas/vault-pins');
