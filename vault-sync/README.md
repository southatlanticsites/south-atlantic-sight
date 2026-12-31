# Nightly vault copy

`Code.gs` + `appsscript.json` run as an Apps Script project in Mike's Google account, about 2 am Eastern. It reads these
vault folders: Sales Comps, Distress Signals, Development Plans, Zoning Cases and Submarkets (its "TBJ Intel" news). It replaces one row in the map database through `vault_sync()`
(`vault-sync.sql`). It cannot write to the vault or to anything else in the database. No secrets are in this folder:
the script makes its own password and the database only holds its fingerprint.

- `dryRun()` does everything except save. `nightly()` is the real run.
- The database refuses a copy with fewer than 80% of the pins it replaces, and keeps the previous copy.
- Stop it: delete the trigger in Apps Script, or `update vault_sync_state set token_hash = null`.

## Market listings

`Listings.gs` sits in the same Apps Script project and runs between 7 and 8 am, after the 6:15 am task that fills the
"Market Listings - All Brokerages" Sheet. It copies the Sheet to one row, `sas/market-listings`, through `listings_sync()`
(`listings-sync.sql`), with the same script password. Admins and active brokers can read that row; clients cannot.
- `listingsDryRun()` does everything except save. A copy with under 80% of the listings it replaces is refused.
- Stop it: delete the `listings` trigger in Apps Script. Hide it from brokers: drop policy `team_files_listings_brokers`.
