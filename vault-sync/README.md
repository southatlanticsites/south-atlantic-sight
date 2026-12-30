# Nightly vault copy

`Code.gs` + `appsscript.json` run as an Apps Script project in Mike's Google account, about 2 am Eastern. It reads these
vault folders: Sales Comps, Distress Signals, Development Plans, Zoning Cases and Submarkets (its "TBJ Intel" news). It replaces one row in the map database through `vault_sync()`
(`vault-sync.sql`). It cannot write to the vault or to anything else in the database. No secrets are in this folder:
the script makes its own password and the database only holds its fingerprint.

- `dryRun()` does everything except save. `nightly()` is the real run.
- The database refuses a copy with fewer than 80% of the pins it replaces, and keeps the previous copy.
- Stop it: delete the trigger in Apps Script, or `update vault_sync_state set token_hash = null`.
