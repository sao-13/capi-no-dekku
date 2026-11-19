# Step 6 brief: auth and guest

Builder: Opus. Starts after step 5 is committed. Read first: `CLAUDE.md`, `docs/BACKEND_PLAN.md` section 6, `docs/CODE_STYLE.md`, `docs/SECURITY.md`, `docs/API.md` (incl. step 5's sync section), `docs/briefs/step5.md`, and the actual code: `src/lib/sync/index.ts` (the seam), `src/lib/backend.ts`, `src/lib/store.ts`, `src/main.tsx`, `src/components/Layout.tsx` + `Layout.css`, `StreakChip.tsx` + `Streaks.css` (the style to match), `StorageNotice.tsx`, `src/pages/Customize.tsx` + its CSS, `src/styles/tokens.css`, `ui.css`, `nofluff.css`, `src/lib/settings.ts` (`fluffOn`), `src/lib/toast.ts`, and `supabase/migrations/20261119000100_base_profiles.sql` (`profiles`, `handle_new_user` reads `raw_user_meta_data.display_name`).

**Do not change the look of existing UI, study behavior or scheduling.** New UI reuses existing classes (`.section`, `.section-head`, `.field`, `.field-label`, `.field-hint`, `.field-error`, `.input`, `.btn`, `.btn-primary`, `.btn-sm`, `.btn-quiet`, `.icon-btn`, `.notice`, `.muted`, `.visually-hidden`); tokens only; no new visual language. Don't start a dev server or browser. Run `npm run build` and `npm test` (from PowerShell) before handing back. Don't commit. Don't edit `docs/OVERNIGHT_LOG.md`, `CLAUDE.md` (propose lines in your report), `supabase/migrations/**`, package files, `vite.config.ts`, or step 5's sync internals (use only the `sync/index.ts` API; if a seam is missing, add the smallest export and report it).

## Goal
1. Guest mode: a local profile with only a display name. Everything works with no account and no network.
2. Email magic-link sign-in (supabase-js). Google sign-in only as a hidden, disabled button behind a flag.
3. First sign-in claims the guest's data for the account and merges it with the cloud (step 5's `linkAccount` via `setSyncAccount`). Signing out keeps local data.
4. A small sync-status indicator in the existing style.
5. A "Sign in to use this" gate for later social features.
6. Fully testable with `VITE_BACKEND=fake` (FakeServer + fake auth, no network).

## File ownership
Create:
- `src/lib/profile.ts`: guest profile store.
- `src/lib/auth.ts`: account state store, `initAuth()`, sign-in/out, gate helper.
- `src/lib/authClients.ts`: `AuthClient` interface, `SupabaseAuthClient`, `FakeAuthClient`.
- `src/components/AccountSection.tsx` (+ `.css` only if existing classes can't do it).
- `src/components/SyncStatus.tsx` + `SyncStatus.css`.
- `src/components/SignInGate.tsx`.
- Tests: `src/lib/profile.test.ts`, `src/lib/auth.test.ts`.

Change:
- `src/main.tsx`: one line after the render: `void initAuth()`. Nothing awaits it; first paint never waits for auth or network.
- `src/components/Layout.tsx`: mount `<SyncStatus />` in `.side-foot` (above the Customizations link) and `<SyncStatus compact />` in `.topbar-actions` (before the Customizations icon). `FocusLayout` (study and quiz) gets nothing.
- `src/pages/Customize.tsx`: mount `<AccountSection />` as the first section after `.page-head`, `id="account"`.
- `src/styles/nofluff.css`: the syncing icon doesn't spin in No fluff mode.
- Docs: `docs/API.md` (Auth section), `docs/SECURITY.md` (session storage, PKCE, what is sent at sign-up), `docs/DATABASE.md` (new localStorage keys), `docs/SUPABASE_SETUP.md` (Auth settings checklist below).

## 1. Guest profile (`profile.ts`)
- localStorage `margin:profile`: `{ displayName: string }`. Synchronous like settings (the plan's `meta.profile` in Dexie is overridden: a name must render without an async load). Read in try/catch; missing or bad -> `{ displayName: '' }`, shown as "Learner" (the server's default).
- `useProfile()`, `getProfile()`, `setDisplayName(name): { ok: true } | { ok: false; message }`. Rules (same as the server's `name_allowed` minus the word list, which step 7 adds to a shared helper): trimmed, 1-40 characters, no control characters. Messages: "Use 1 to 40 characters." / "Use letters, numbers and spaces only." (control characters).
- The name never leaves the browser for guests. It is sent once, as sign-up metadata (`display_name`), when a guest first signs in.

## 2. Auth clients (`authClients.ts`)
```ts
interface AuthUser { userId: string; email: string }
interface AuthClient {
  getUser(): Promise<AuthUser | null>;              // from the stored session; no network needed
  onChange(cb: (user: AuthUser | null, event: string) => void): () => void;
  sendMagicLink(email: string, opts: { redirectTo: string; displayName?: string }): Promise<{ ok: true } | { ok: false; reason: 'offline' | 'rate_limited' | 'invalid_email' | 'other' }>;
  signOut(): Promise<void>;
  getDisplayName(): Promise<string | null>;         // own profiles row
  updateDisplayName(name: string): Promise<{ ok: true } | { ok: false; reason: 'offline' | 'rejected' | 'other' }>;
}
```
- `SupabaseAuthClient(client)`: client from `getSupabase()` (step 5, dynamic import, PKCE). `sendMagicLink` -> `auth.signInWithOtp({ email, options: { emailRedirectTo: redirectTo, shouldCreateUser: true, data: { display_name } } })`. Map errors: `navigator.onLine === false` or fetch failure -> `offline`; HTTP 429 or `over_email_send_rate_limit` -> `rate_limited`; `validation_failed`/bad email -> `invalid_email`. `onChange` wraps `auth.onAuthStateChange`; **never await a supabase call inside that callback** (known supabase-js deadlock): defer with `setTimeout(..., 0)`. `signOut` -> `auth.signOut({ scope: 'local' })` (this browser only; works offline). `getDisplayName` -> `from('profiles').select('display_name').eq('id', userId).single()` (name the column). `updateDisplayName` -> `from('profiles').update({ display_name }).eq('id', userId)`; `23514` -> `rejected`.
- `FakeAuthClient(server: FakeServer, opts?: { persistKey?: string })`: `sendMagicLink` signs in at once (as if the link were clicked) with a user id stable per email (kept in the FakeServer's user map), keeps a profile row with the display name. Optional persistence of the session in localStorage `margin:fake-session`. No network.

## 3. Account state (`auth.ts`)
```ts
type Account =
  | { status: 'unavailable' }                       // no backend in this build
  | { status: 'guest' }
  | { status: 'signed-in'; userId: string; email: string };
useAccount(): Account; getAccount(): Account
initAuth(): Promise<void>
sendSignInLink(email: string): Promise<...>          // validates the email shape first
signOut(): Promise<void>
requireAccount(): { allowed: true } | { allowed: false; reason: 'guest' | 'unavailable' | 'offline' }
```
- Which client: `BACKEND === 'supabase'` and `getSupabase()` non-null -> `SupabaseAuthClient`. `BACKEND === 'fake'` and `import.meta.env.DEV` -> `FakeAuthClient` over a FakeServer with `persistKey: 'margin:fake-remote'` (session `margin:fake-session`), registered with sync via step 5's `configureFakeRemote`. Otherwise (the default production build, or supabase without env) -> `unavailable`: no sign-in UI that pretends to work. Tests construct clients directly.
- Synchronous first state: localStorage `margin:account` caches `{ userId, email }` on sign-in and is removed on sign-out, so the first render already knows "signed in" (offline boot included) without waiting for supabase-js. `initAuth()` then reconciles with `client.getUser()`: no session -> guest (clear the cache); a session -> signed in. A token refresh failing because of the network must **not** sign the person out; only an explicit `SIGNED_OUT` event (or no stored session) does.
- On every change to signed-in (including `TOKEN_REFRESHED`): `setSyncAccount({ userId })`. On guest: `setSyncAccount(null)`. Step 5 does the rest: first sign-in links the account (compare-and-set owner), queues every local record, claims guest history once, pushes and pulls (union by UUID, LWW). A different account than the linked one gives sync status `blocked`.
- After sign-in: `getDisplayName()`; if it returns a name, store it in `margin:profile` so the UI shows the account's name (online only; failures are ignored).
- Magic link return: supabase-js (`detectSessionInUrl`) exchanges `?code=` itself. After `initAuth()` settles, remove `code`, `error`, `error_code`, `error_description` from the URL with `history.replaceState` (keep the path). If `error_description` was present, `showToast("That sign-in link didn't work. It may have expired or been opened in a different browser. Send a new one.", { tone: 'error' })`.
- `redirectTo` = `window.location.origin` (root, no path): no new callback route, the service worker's navigation fallback serves it, and Auth already allows the 5173 and 4173 origins.
- `requireAccount()`: `unavailable` when no backend, `guest` when not signed in, `offline` when signed in but `navigator.onLine === false`, else allowed.

## 4. Account section (`AccountSection.tsx`, top of Customize, `id="account"`)
Heading "Account". Keep copy short and plain (many learners are under 18).
- **Unavailable**: display-name field (guest profile) and one line: "Accounts aren't switched on in this version, so everything stays in this browser."
- **Guest**: "You're studying as a guest. Your decks stay in this browser." Display-name field (label "Your name", hint "Only shown to friends once you sign in."). Then "Sign in to back up and sync your decks": email field (label "Email", `type="email"`, `autocomplete="email"`) and a primary button "Email me a sign-in link". After sending: a `.notice` "Check your email for a link from Capi's Deck. Open it in this browser." plus `.muted` "On a phone, open the link in the same browser you're using now." Errors under the field (`.field-error`, `aria-describedby`): offline "You're offline. Connect to the internet to get a sign-in link."; rate limited "Too many links were sent just now. Wait a minute and try again."; bad email "Check the email address."; other "Couldn't send the link. Try again in a moment." The button shows "Sending..." and is disabled while sending.
- **Google**: a `const SHOW_GOOGLE = false` flag in `AccountSection.tsx`; when false nothing renders. When true it renders a disabled `.btn` "Continue with Google" with `.muted` "Coming later". No OAuth code.
- **Signed in**: "Signed in as {email}." Display-name field saves to the server (`updateDisplayName`; offline -> "You're offline. Your name will stay as it is until you're back online."; rejected -> "Try a different name."). Sync details from `useSyncStatus()`: state line (same words as the indicator), "Last synced {relative time}" when known, "{n} changes waiting" when `pending > 0`, and when `held > 0` "{n} items can't sync" with up to 5 `getHeldItems()` labels and reasons ("too long", "not accepted", "limit reached", "belongs to another account"). Buttons: "Sync now" (`syncNow()`, disabled while syncing or offline) and "Sign out" (`.btn-quiet`), with the hint "Signing out keeps your decks in this browser."
- **Blocked** (sync status `blocked`): a `.notice is-error` "This browser's decks are linked to a different account. Sign out, then sign in with that account to keep syncing." Nothing else is offered tonight.
- Inputs are real `<label>`s, buttons are `<button type="button|submit">`, the form submits on Enter, focus rings come from existing styles.

## 5. Sync indicator (`SyncStatus.tsx`)
- Renders **nothing** for `unavailable` and `guest` (guests see no change to the sidebar) and for sync state `off`.
- Signed in, five states with lucide icons (check the names exist in `node_modules/lucide-react`; fall back to `CircleAlert` / `Check`):
  | state | icon | sidebar text |
  |---|---|---|
  | `synced` | `CloudCheck` (or `Cloud`) | "Synced" |
  | `syncing` | `RefreshCw` | "Syncing..." |
  | `offline` | `CloudOff` | "Offline. Changes are saved here." |
  | `error` | `CloudAlert` (or `CircleAlert`) | "Sync problem" (`auth`: "Sign in again to sync") |
  | `blocked` | `CloudAlert` | "Linked to another account" |
- Sidebar: a `Link` to `/customize` styled like `.streak-chip` (icon + small text, `--fs-sm`, `--muted` text, icon `--accent-ink`; error/blocked use `--danger`, which is defined per theme; check 4.5:1 against `--sidebar` in light, dark and midnight). Compact (top bar): an `.icon-btn` `Link` with `aria-label` and `title` set to the full text.
- Announcements: one `visually-hidden` `aria-live="polite"` region that speaks only on transitions **into** `offline`, `error` or `blocked`, and back to `synced` after one of those. Never on routine syncing.
- Motion: `RefreshCw` spins (`1s linear infinite`) only under `prefers-reduced-motion: no-preference` and not in No fluff (`nofluff.css`). Otherwise static. No other animation.

## 6. Gate (`SignInGate.tsx`)
`<SignInGate feature="Friends">{children}</SignInGate>`: when `requireAccount()` is allowed it renders children; otherwise a `.notice` with "Sign in to use this" (exact words) and a line by reason: guest -> link "Sign in on the Customizations page" (`/customize`); offline -> "You're offline. This needs the internet."; unavailable -> "Accounts aren't switched on in this version." Step 7 uses it; don't change the Friends page in this step.

## 7. Supabase settings (docs only, `SUPABASE_SETUP.md` morning checklist)
- Auth > URL configuration: Site URL and Redirect URLs include `http://localhost:5173` and `http://localhost:4173` (already done; add the production origin when deployed).
- Email provider on, "Confirm email" on; Anonymous sign-ins **off** (anonymous users get the `authenticated` role).
- The built-in email sender is rate-limited (a few emails per hour); for real use set custom SMTP.
- PKCE links only work in the browser that asked for them (the UI says so). Optional later: add `{{ .Token }}` to the magic-link template and a code field.
- Then set `VITE_BACKEND=supabase` in `.env.local` and restart the dev server.

## 8. Tests (vitest, node; FakeServer + FakeAuthClient; `src/test/devices.ts` from step 5)
1. Profile: default "Learner" display, trim, 1-40 and control-character rules, persistence across a fresh module instance, bad JSON tolerated.
2. Guest: no account -> `requireAccount()` is `guest`; commits enqueue nothing; the FakeServer receives nothing.
3. First sign-in: guest with decks, cards and reviews signs in via `FakeAuthClient` -> sync linked, server has every record and the claimed days, `guestClaim` done; signing up sends the guest name as `display_name`.
4. Merge: the account already has cloud decks from device A -> after B signs in, B has both sets, A gets B's after syncing; no duplicates.
5. Sign-out keeps local data: Dexie and the store snapshot unchanged, `margin:account` removed, sync status `off`; edits made while signed out are pushed after signing back in with the same account.
6. Different account on the same browser -> sync status `blocked`, the second account's server data untouched, local data untouched.
7. Offline boot with a cached account -> first state is signed in, status `offline`, no sign-out.
8. Magic link (`SupabaseAuthClient` with a stub client object): `emailRedirectTo === location.origin`, `shouldCreateUser: true`, `data.display_name` set; 429 -> `rate_limited`; `signOut` uses `scope: 'local'`.
9. URL cleanup: `?code=...&error_description=...` removed after `initAuth()` (stub `history` and `location`), error toast shown.
10. `initAuth()` with `BACKEND` fake outside DEV -> `unavailable`, supabase-js never imported.
11. `statusText(status)` mapping for the indicator (pure function exported from `SyncStatus.tsx` or a small lib helper).

## Acceptance
- `npm run build` and `npm test` pass; no new dependencies.
- First paint never waits for auth; study and quiz screens show no indicator and never wait on the network.
- Default build (`VITE_BACKEND` unset): no network calls, no working fake sign-in in production, the sidebar looks exactly as before for guests.
- No keys or emails logged; the only new localStorage keys are `margin:profile`, `margin:account` and (DEV fake only) `margin:fake-remote`, `margin:fake-session`, plus supabase-js's own `sb-<ref>-auth-token` (and its PKCE verifier) in supabase mode; document them in `DATABASE.md` and `SECURITY.md`.
- Every new string is plain and short; No fluff respected; keyboard and screen-reader paths work (labels, live region, focus rings).
- Report: files changed, decisions, open items, the lines you propose for `CLAUDE.md` (Layout, Customize, Storage keys, Features).
