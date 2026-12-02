# Culver's Site Map: one-time setup

The Culver's map lives at `https://southatlanticsites.github.io/south-atlantic-sight/culvers/`.
It is the full South Atlantic Sight map plus sign-in, pings, shared notes and email alerts.
Logins, pings and notes are stored in Supabase; ping emails go out through Resend from southatlanticsites.com.

About 20 minutes, all in the browser. Steps 1 and 8 need Mike; Claude can do the rest in Mike's browser once he is signed in to Supabase.

## 1. Create the Supabase project
1. Sign up at supabase.com (use mike@southatlanticsites.com).
2. New project: name `south-atlantic-sight`, region **East US (North Virginia)**, and a strong database password (save it in your password manager).
3. Plan: **Free**. Supabase pauses free projects after a quiet week; the repo's "Keep the Culver's map database awake"
   GitHub Action (`.github/workflows/supabase-keepalive.yml`) makes a tiny database call every third day to prevent that.
   It starts working by itself once step 8 is done. The free plan has no automatic backups; upgrade to Pro ($25/month)
   when several franchise groups depend on the map.

## 2. Create the database
SQL Editor > New query > paste all of `culvers/supabase/schema.sql` > Run. It is safe to run again later.

## 3. Let the database send ping emails
1. In Resend: API Keys > Create API key, permission **Sending access**, domain **southatlanticsites.com**. Copy it.
2. Back in the Supabase SQL Editor, run (with your key in place of `re_xxx`):
   `select vault.create_secret('re_xxx', 'resend_api_key');`

Every client ping and every client note emails mike@southatlanticsites.com from map@southatlanticsites.com
(Reply-To is the client). These are filed under the Gmail label **Culvers Map** by the filter in step 3b, and the
"Culver's Map Brief" Claude task summarizes them every weekday at 7:44 am. To change the address or stop note emails:
`update app_settings set notify_email = 'someone@southatlanticsites.com', notify_on_notes = false;`

## 3b. Gmail filter (one minute)
Gmail > search box > show search options: **From** `map@southatlanticsites.com` > Create filter >
check **Skip the Inbox (Archive it)** and **Apply the label: Culvers Map** > Create filter.
(The label already exists. Leave "Mark as read" unchecked: the Claude brief looks for unread messages.)

## 4. Sign-in settings
Authentication > Sign In / Providers:
- Email: on. **Allow new users to sign up: off** (invite only).

Authentication > URL Configuration:
- Site URL: `https://southatlanticsites.github.io/south-atlantic-sight/culvers/`
- Redirect URLs: add the same address.

## 5. Send sign-in emails from South Atlantic Sites
Authentication > Emails > SMTP Settings > Enable custom SMTP:
- Host `smtp.resend.com`, port `465`, username `resend`, password = the Resend key from step 3
- Sender email `map@southatlanticsites.com`, sender name `South Atlantic Sites`

(Without this, invitations come from a Supabase address and are limited to a few per hour.)

Optional: Authentication > Emails > Templates > "Invite user": change the subject to
"You're invited to the Culver's Site Map from South Atlantic Sites".

## 6. Add the invite function
Edge Functions > Deploy a new function > Via Editor. Name it `invite-client`, replace the sample code with
`culvers/supabase/functions/invite-client/index.ts`, and Deploy.

## 7. Create Mike's own login
Authentication > Users > Add user > Create new user: mike@southatlanticsites.com, a password, "Auto confirm" on.
The database makes that address an admin automatically. (To add another admin, such as Cameron, run
`update app_settings set admin_emails = admin_emails || 'cameron@southatlanticsites.com';` **before** creating that person's login.)

## 8. Connect the map
Project Settings > API: copy the **Project URL** and the **anon / publishable** key (both are meant to be public;
never use the service_role / secret key here). Put them in `culvers/config.js` and publish.

## 9. Add teams and clients
Sign in at the Culver's map > **Admin** tab:
1. Add one team per franchise group (for example "Apex Ops (Eric Roeske)").
2. Invite each client: name, email, company, team. They get an email, set their name and password, and land on the map.
3. "Send login link" re-sends a set-password email; "Remove" takes someone off a team immediately.

## How it behaves
- Clients see only their own team's pings and notes; admins see every team. This is enforced by the database
  (row-level security), not just hidden in the page.
- Click any spot > "Ping this site" (optional first note). The parcel ID, owner, acres and county are filled in from NC OneMap.
- Every note shows the author's name and the date and time; both are set by the database.
- Anyone on the team can add notes and change a ping's status (New, Under review, Pursuing, Passed).
  People can edit or delete only their own notes; the person who pinged a site (or an admin) can remove the ping.
- New pings and notes appear for everyone on the team within a second or two, without reloading.
- Pings made by admins do not send an email.
