# Supabase setup

How to create the server side of Capi's Deck on a Supabase project. The app works without any of this: `VITE_BACKEND=fake` (the default) never touches the network. Use a **test** project first.

No real project refs, URLs or keys belong in this repo. Placeholders below: `your-project-ref`, `sb_publishable_...`.

## 1. Apply the migrations

The files in `supabase/migrations/` are forward-only and must run **in this order**, each once:

1. `20261119000100_base_profiles.sql`: schema `private`, name filter, shared triggers, `profiles` and the signup trigger on `auth.users`
2. `20261119000200_content.sql`: `decks`, `cards`, `card_progress`, per-user caps, `sync_push`
3. `20261119000300_daily_stats.sql`: `daily_stats`, `guest_claims`, `push_daily_stats`, `claim_guest_history`, `get_my_stats`
4. `20261119000400_social.sql`: `friendships`, `circles`, `circle_members` and the friend and circle RPCs
5. `20261119000500_shares_reports.sql`: `deck_shares`, `reports` and their RPCs
6. `20261119000600_friend_request_log.sql`: `private.friend_request_log`, and `send_friend_request` counts its rate limit there (declines no longer free it up)
7. `20261123000100_friends_board.sql`: `profiles.accessory`, `get_circle_board` (circle streak, today count, weekly cards), `circle_decks` with `list_circle_decks` / `share_deck_to_circle` / `unshare_circle_deck` / `get_circle_deck`, and the `circle_deck` report kind
8. `20261128000100_circle_style.sql`: `circles.color` and `circles.mascot`, `create_circle(p_name, p_color, p_mascot)` (replaces the one-argument version) and `update_circle` for owners
9. `20261205000100_deck_plan.sql`: `decks.plan` (study plans) and `sync_push` taking it. Apply it before deploying the study plans build: that build's sync pulls `decks.plan` by name, and the pull fails without the column.

**SQL editor:** Dashboard > SQL Editor > New query. Paste the whole of file 1, run it, then file 2, and so on. Each file should finish with "Success. No rows returned".

**CLI (alternative):** with the Supabase CLI linked to the project (`supabase link --project-ref your-project-ref`), run `supabase db push`. It applies the files in `supabase/migrations/` in name order and records them.

Re-running a file that already ran is not supported. Later changes go in new files.

## 2. Run the policy tests

`supabase/tests/rls_policies.sql` checks row level security and every RPC. It creates throwaway users and data inside one transaction and ends with `rollback`, so it leaves nothing behind.

**Pass = the script runs to the end with no error.** A failure stops at the first error whose message starts with `FAIL` and names the check. The row `ALL RLS TESTS PASSED` is selected just before the final `rollback`. psql and clients that show every result display it, but the SQL editor (and tools that return only the last statement's result) may show only the empty result of `rollback`. That is still a pass.

- **SQL editor:** paste the whole file and run it. Check the error panel, not just the grid.
- **psql:** `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls_policies.sql` (connection string from the dashboard, never committed). Without `ON_ERROR_STOP=1` psql keeps going after a failed check.
- Don't run it with `supabase test db`: that command expects pgTAP files.

Run it as the role that applied the migrations (the editor's default `postgres` role). It switches to the `authenticated` and `anon` roles itself.

## 3. Auth settings

Dashboard > Authentication:

- **Sign In / Providers:** Email enabled, magic link (OTP) sign-in on. **Google** on, with the Client ID and Client Secret of a Google Cloud OAuth client (type "Web application", Authorized redirect URI `https://<project-ref>.supabase.co/auth/v1/callback`, the callback shown on the Google provider page). The app's "Continue with Google" button needs this before deploying; without it the button opens an error page. Add the same Client ID under the Google provider's **Client IDs** (authorized client ids), and leave **Skip nonce checks** off: the app sends a nonce with every ID token. Google sign-up sends no display name, so the app uploads the guest's name after sign-in while the profile still says `Learner`. Keep the client secret out of this repo.
- **Google's own button (Google Identity Services):** in Google Cloud > Credentials, on the same Web OAuth client, list `https://capis-deck.vercel.app`, `http://localhost:5173` and `http://localhost` under **Authorized JavaScript origins**. Put the Client ID (public, not a secret) in `VITE_GOOGLE_CLIENT_ID`, both in Vercel's environment variables and in `.env.local`. Without it, or when Google's script can't load, the card falls back to the redirect button above. Google only accepts listed origins, so test the button on port 5173.
- **URL Configuration:** Site URL = the app origin, for example `http://localhost:5173` while developing, later the deployed origin. Add every origin the app runs on to Redirect URLs, for example `http://localhost:5173/**` and `http://localhost:4173/**` (preview).
- **Custom SMTP (required for real users):** without it Supabase only delivers to the project team's addresses, rate-limits heavily, sends as "Supabase Auth", and new free projects can't edit templates. Under Authentication > Emails > SMTP Settings, enter a provider's host, port, user and password (Resend or Brevo with a domain you own), and set the sender name to `Capi's Deck`. Keep the SMTP password out of this repo.
- **Email templates:** paste `supabase/templates/sign-in.html` into **both** "Magic Link" (returning users) and "Confirm signup" (first sign-in), with the subject `Your Capi's Deck sign-in link`. Its picture loads from the Site URL, so it only shows once that is the deployed origin. Keep it free of tracking links (turn click tracking off at the SMTP provider).

Before switching the app to Supabase (morning checklist for step 6):

- [ ] **URL Configuration:** Site URL and Redirect URLs include `http://localhost:5173` and `http://localhost:4173` (already done). Add the production origin when the app is deployed, as Site URL and as `https://your-domain/**` in Redirect URLs. The magic link usually returns to the site root; signing in from a circle invite returns to `/join/<token>`, which only works when the `/**` pattern is listed (otherwise Supabase sends people to the Site URL, and Friends offers the invite from `margin:social:pending`).
- [ ] **Email provider** on, **Confirm email** on.
- [ ] **Anonymous sign-ins off.** Anonymous users get the `authenticated` role, so they would pass every `to authenticated` policy.
- [ ] **SMTP:** the built-in email sender is rate-limited (a few emails per hour, which shows up in the app as "Too many links were sent just now"). Set up custom SMTP before real use.
- [ ] Know that PKCE links only work in the browser that asked for them (the app says so under the email field). Optional later: add `{{ .Token }}` to the magic link template and a code field in the app.
- [ ] Then set `VITE_BACKEND=supabase` in `.env.local` (section 4) and restart the dev server.
- [ ] Try the DEV fake sign-in (`npm run dev` without `VITE_BACKEND=supabase`) only in a throwaway browser profile. It links this browser's decks to a fake user id (Dexie `meta.syncOwner`), and signing out keeps that link, so a later real sign-in on the same origin would show "Linked to another account".

New users get a `profiles` row from the `capi_deck_on_auth_user_created` trigger. A `display_name` in the sign-up metadata is used when it passes the name filter, otherwise the name is "Learner".

## 4. Point the app at Supabase

Create `.env.local` in the repo root (git-ignored, never commit it or paste its values anywhere):

```
VITE_BACKEND=supabase
VITE_SUPABASE_URL=https://your-project-ref.supabase.co
VITE_SUPABASE_ANON_KEY=sb_publishable_...
VITE_GOOGLE_CLIENT_ID=1234567890-abc.apps.googleusercontent.com
```

`VITE_GOOGLE_CLIENT_ID` is optional (Google's own sign-in button; see section 3). Only the project URL and the public publishable (anon) key go here. The app never uses a secret key. Restart `npm run dev` after changing it. Set `VITE_BACKEND=fake` (or remove the line) to go back to local-only mode.

## 5. Checklist

- [ ] Six migrations applied in order without errors
- [ ] `rls_policies.sql` returns `ALL RLS TESTS PASSED`
- [ ] Database > Advisors (security) shows no "RLS disabled" or "function search_path mutable" findings for these tables and functions. Expect informational notes about security definer functions in `public`: they are intentional (see `docs/SECURITY.md`).
- [ ] Magic link sign-in works from the app origin
- [ ] `.env.local` has `VITE_BACKEND=supabase` and the two public values
