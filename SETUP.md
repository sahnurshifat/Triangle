# Triangle: setup and updates

The database, security rules and push server are already live in your Supabase project "Triangle".
Logins: Liam (view-only for finance), Shifat and Sajjad (full finance). Bookings, reminders and notices work the same for all three.

## First time
1. Supabase > Authentication > Users: make sure the three logins exist (they already do).
2. Put the app online with GitHub Pages: push this folder to `main`, then Settings > Pages > Deploy from a branch > `main` / root.
3. Supabase > Authentication > URL Configuration: set Site URL to your GitHub Pages address.
4. On each iPhone (iOS 16.4 or newer): open the address in Safari > Share > Add to Home Screen, open Triangle from the Home Screen icon, then More > Settings > Turn on alerts.

## Updating the app (this release)
1. Replace the files in your repo with the files in this folder and push.
2. `sw.js` already says `triangle-v2`. For every later update change that number (v3, v4, ...) before pushing so phones fetch the new code.
3. On each phone, close Triangle fully and open it again (once or twice) to get the new version.
4. No SQL needs to be run. The database changes in `supabase/migrations/20261217_finance_v2.sql` are already applied to your project.

## How finance works now
- Add menu: Money Received, Add Expense, Internal Transfer, Cash Given, Cash Returned.
- Cash Given starts a cash session. Cash Returned asks "Where was the remaining amount spent?" and the spending you enter counts as the real expenses. A session is completed only when given = returned + spent.
- Delete keeps history (the entry is hidden from totals, and the Activity log shows who deleted it). Deleting a Cash Given also deletes its returns and spending.
- Transfers, cash given and cash returned are never counted as expenses or income.

## Backup and recovery
- More > Settings > Download backup saves all your data as one file. Do this monthly.
- A copy of the data from before this release is kept in the private database schema `backup_20261216` (not visible to the app). You can delete it later.
- `supabase/schema.sql` then `supabase/migrations/*.sql` rebuild the database in a new project. `supabase/functions/send-push` is the push server.
- Never put the Supabase service_role key or the VAPID private key in any file in this folder.
