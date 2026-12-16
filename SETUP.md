# Triangle: setup

The database, security rules and push server are already live in your Supabase project "Triangle".
What is left is creating the logins and putting the app online.

## 1. Create the three logins (Supabase dashboard)
Authentication > Users > Add user > Create new user. Choose your own password for each and tick "Auto Confirm User":
- sahnurshifat9@gmail.com  (Shifat)
- staffbeaconofficial@gmail.com  (Sazzad)
- liamquigley@live.com  (Liam, Boss)

The emails must match exactly. Anyone else gets no access. Public sign-up is already off.

## 2. Put the app online (GitHub Pages)
1. Create a repo and push everything in this folder to the `main` branch.
2. Repo Settings > Pages > Deploy from a branch > `main` / root.
3. Your address will be `https://<your-username>.github.io/<repo-name>/`.
4. Supabase > Authentication > URL Configuration: set Site URL to that address.

## 3. Install on each iPhone (needs iOS 16.4 or newer)
1. Open the address in Safari, tap Share, then Add to Home Screen.
2. Open Triangle from the Home Screen icon (not from Safari) and sign in.
3. More > Settings > Turn on alerts > Allow.

Do step 3 on all three phones. Alerts only work after this.

## 4. After every code update
Change `VERSION` at the top of `sw.js` (for example `triangle-v2`) before you push, so phones fetch the new code.

## How alerts work
When anything new happens (money, booking, shared reminder, notice) the database writes a notification for the other two people and the `send-push` function sends it to their phones. A reminder alert goes out about a minute after its time. Tapping an alert opens the right page.

## Backup and recovery
- More > Settings > Download backup saves all your data as one file. Do this monthly.
- `supabase/schema.sql` rebuilds the database structure in a new project. `supabase/functions/send-push` is the push server.
- Never put the Supabase service_role key or the VAPID private key in any file in this folder.
