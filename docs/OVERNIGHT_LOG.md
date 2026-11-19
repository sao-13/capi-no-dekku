# Overnight log: backend foundation

Roles: planner/checker agents (launched with `model: fable`, intended as Fable 5.2) wrote BACKEND_PLAN.md, the brief for every step, and the PASS/FAIL check of every step; separate Opus 5.5 agents built every step from those briefs. Caveat: rate-limit errors for the `fable` agents reported `claude-opus-5-5` as the model sent to the API, so the planner/checker roles most likely ran on Opus 5.5 (see Incidents). Where this log or a commit message says "Fable", read "the planner/checker agent". The main Claude Code session (Opus 5.5) only dispatches: it runs build/tests, scans for secrets, commits and appends to this log. No agent pushes; nothing touches `main`.

Branch: `overnight/backend-foundation` (from `main` at e3acf71). Supabase: test project only (the one in `.env.local`); migrations are applied via the Supabase MCP and logged below. Project refs and keys are never written to this repo.

## Step 0: setup (2026-11-19)
- Verified `.env.local` exists and is git-ignored (`.gitignore: .env.*`). Its values were never printed. Supabase MCP confirmed pointing at the test project; public schema was empty, no migrations.
- `docs/` did not exist, so SECURITY.md, CODE_STYLE.md, DATABASE.md and API.md were missing. They are written as part of the plan step.
- No test runner existed. Added one (see dependencies).
- `.env.example`: added `VITE_BACKEND=fake` (the app defaults to `fake` when unset).

### Dependencies
| Change | Reason |
|---|---|
| removed `@supabase/ssr` | Was installed but unused; it is for SSR frameworks (Next.js etc.), this is a Vite SPA. |
| kept `@supabase/supabase-js` | Supabase client (already installed). |
| added `dexie` | IndexedDB wrapper for the local repository (step 1). |
| added dev `vite-plugin-pwa`, `workbox-window` | Manifest + precaching service worker + update prompt (step 2). Peer range includes Vite 8. |
| added dev `vitest` | Test runner (`npm test`). |
| added dev `fake-indexeddb` | Lets Dexie run in Node tests. |

`npm audit --omit=dev`: 0 vulnerabilities. Full audit: 4 moderate (glob/minimatch inside workbox-build, build-time only, never shipped); the only "fix" is downgrading vite-plugin-pwa, so left as is.

## Plan (Fable 5.2)
- docs/BACKEND_PLAN.md plus initial SECURITY.md, CODE_STYLE.md, DATABASE.md, API.md, and briefs for steps 1 and 4.
- Verified: ids are UUIDs only where `crypto.randomUUID` exists (fallback in `uid()` is base36), so migration remaps only non-UUID ids, with an old->new map in Dexie `meta`. `margin:data:v1` holds decks, cards, reviews and quizzes. `margin:settings`, notes, notebook, pomodoro, studio keys stay in localStorage.
- Decisions: synchronous in-memory snapshot hydrated from Dexie before render; BroadcastChannel cross-tab reload; cards get `updatedAt` (content) and `progressUpdatedAt` (schedule) for LWW; migration flag `margin:storage`; `daily_stats` keyed by (user, day, device); normal daily writes limited to 7 days back..tomorrow with caps, one-time capped guest-history claim per device (max 5 devices); social writes via RPC only; Friends page replaced per the user's request, messages.ts verbatim.

## Step 1: data layer (Opus built, Fable checked: PASS)
- IndexedDB (Dexie) repository in `src/lib/repo/`; store stays synchronous (hydrated before render, write-through, merge-guarded LWW). UUID ids, `createdAt/updatedAt/deletedAt` (soft delete), cards also `progressUpdatedAt`.
- Migration: reads `margin:data:v1` only, one transaction, remaps non-UUID ids (deck/parent/card/review/quiz refs) with an id map, copies note keys (old keys kept), verifies, then sets flag `margin:storage`. Rollback: `setStorageBackend('legacy')`; unpin re-merges.
- Two tabs: BroadcastChannel `margin:data` reload.
- Build OK; tests 36/36 (run from PowerShell; vitest under Git Bash's /c/ path fails to find suites).
- Checker browser run (fresh profile, preview build, 32/32): old key byte-identical after migration, ids remapped and references consistent, notes copied, study persists, two tabs see each other's answers without overwrites, rollback shows old data, unpin returns with no duplicates, no console errors. Limitation: the user's own browser data can't be reached from here; it migrates on first open.
- Open (not blocking): Pomodoro.tsx/Studio.tsx write localStorage directly (pre-existing); quota notice "Delete a deck" no longer frees space because tombstones remain (revisit with sync tombstone cleanup); a tab with a failed save defers other-tab reloads until the save succeeds.

## Incidents
- All three running agents (steps 2, 3, 4) stalled at the same moment ("no progress for 600s"); resumed from their transcripts.
- Then all agents hit the account's 5-hour rate limit (reset 17:30 Asia/Manila); resumed after the reset.
- **Model routing:** the rate-limit error for the step 2 checker (launched with `model: fable`) reported the model sent to the API as `claude-opus-5-5`. So the `fable` override appears to fall back to Opus 5.5 on this account; the plan, briefs and checks labelled "Fable" may have run on Opus. Kept going with the same split (separate planner/checker agents from builders) and flagged it for the user.

## Step 2: PWA (Opus built, checker: PASS)
- vite-plugin-pwa: manifest (theme `#e9e5d6`, background `#f1ecdf` from tokens; dark theme-color meta), icons 192/512/maskable/apple-touch scaled from `public/favicon.svg` by `scripts/make_icons.py` (stdlib), precache 78 entries / 4316 KiB (app, pdf worker, KaTeX, wallpapers; CJK font subsets cached on first use), SPA navigation fallback, no SW in dev.
- Update toast ("A new version of Capi’s Deck is ready." + Reload, sticky via `duration: 0`), first-install toast. Per-route titles via `lib/documentTitle.ts`; the Pomodoro title wins while running.
- Build OK, tests 42/42. Checker browser run: SW active, 78 precached, offline reload renders, direct `/decks/<id>/study` offline works, study persists offline, 10 route titles correct, no console errors. Not exercised: the real update flow (needs a second build); live Pomodoro title.
- Testing note: Chrome profiles in the scratchpad folder couldn't write the HTTP cache; use a profile under %LOCALAPPDATA%\Temp.

## Step 4: Supabase schema (Opus built, checker: PASS after one fix)
- 5 migrations in `supabase/migrations/` (base_profiles, content, daily_stats, social, shares_reports), `supabase/tests/rls_policies.sql` (fully inside begin/rollback), `docs/SUPABASE_SETUP.md`.
- RLS on every table; policies `to authenticated` with `(select auth.uid())`; anon has no grants; column grants hide other users' UUIDs and invite tokens; all definer functions `search_path=''`, execute revoked from public/anon/authenticated and re-granted only for client RPCs. Only core `gen_random_uuid()` (no pgcrypto).
- Verified on PGlite (Postgres 16, superuser, stand-in auth schema): all migrations apply, re-apply idempotently, RLS test passes, no rows left. Builder caught a NULL-username bug that would have failed every signup.
- Checker fix: `push_daily_stats` capped per device but device ids were unlimited, so EXP was unbounded; now locks the profile row and caps per-day totals across devices (5000 cards, 500 quizzes). Test added.
- Accepted by design: guest claims can still inflate EXP (5 devices x 3650 days, capped); friend-code guesses aren't rate limited (40-bit codes); no unblock; soft-deleted rows count toward caps. Keep Anonymous sign-ins OFF in Supabase Auth (anonymous users get the `authenticated` role).
- Note for step 5: `server_updated_at = now()` is transaction start time; pull with a few seconds of cursor overlap.

## Applying migrations to the test project: NOT applied (permission declined)
- Confirmed the MCP points at the test project and it was still empty (no tables, no migrations).
- `apply_migration` for `20261119000100_base_profiles` returned "declined" at the permission prompt. Nothing ran. Treated as a user decision: no retry, no workaround via `execute_sql`, migrations 2-5 not attempted.
- So the live RLS test and Supabase advisors have NOT been run; the schema is verified only on PGlite. Moved to the morning checklist (paste via docs/SUPABASE_SETUP.md, or allow `apply_migration` and ask for it). Note before approving: migration 1 creates a `private` schema and a trigger on `auth.users` (profile row per signup).
- Steps 5-7 continue against the fake backend (`VITE_BACKEND=fake`).

## Step 3: import/export (Opus built, checker: PASS with 3 small fixes)
- `lib/textImport.ts` (CSV/TSV/plain text, Anki "Notes in Plain Text" headers/quoting/HTML/cloze/MathJax, Quizlet custom separators, BOM/CRLF), `lib/importExport.ts` (JSON v1 backup with images as data URLs; excludes reviews, quizzes, notes, settings, timestamps, tombstones), `ImportDialog` with plain-text preview. One `importData` store commit. UI: My decks header Import + Export all (and Import in the empty state); deck page Import cards + Export deck.
- Duplicate rule: text imports skip type + normalised front/back (+ mcq wrong answers) matches. Checker decision: backup restores keep exact ids, so two identical cards with their own ids both come back; re-import stays idempotent because matching ids are skipped.
- Build OK, tests 75/75. Checker browser run: paste TSV + Quizlet text import, re-import adds 0, Export all -> clear -> import offline restores decks/sub deck/cards across reload, keyboard (Escape, focus return), light/dark, 390px, no console errors.
- Skipped: Anki .apkg (needs sql.js ~1 MB WASM; newer Anki uses zstd that fflate can't read). Workaround shown in the dialog: Anki > Export > Notes in Plain Text.
- Minor: "Keep study progress" checkbox reuses `.check` styled in Customize.css; a hand-made backup with non-UUID ids re-adds on each import.

## Briefs for steps 5 and 6 (planner)
- Step 5: Dexie outbox keyed `table:id` written in the same transaction as the record (only once an account is linked); pull with 30 s cursor overlap; tombstones keep a small stub (content cleared) so deleting frees space; rows over server caps held back client-side.
- Step 6: email magic link (PKCE) to site root; cached auth state so first paint never waits; sync indicator in sidebar/topbar, hidden for guests; Account section at the top of Customize; fake auth only in dev builds.
- Known issue (decision: accept for now): a backup imported from ANOTHER user's export keeps that user's UUIDs, which the server's `sync_push` skips. Step 5 retries twice, then marks those rows "can't sync" and shows them; they stay local, nothing is lost. Proper fix (fresh ids for foreign backups, or `sync_push` returning skipped ids and the client re-keying) is left for the morning.
- Second 5-hour rate limit hit during step 5 build and the step 7 brief (reset 22:30 Asia/Manila); both resumed after the reset. A server error also interrupted the step 5/6 and step 7 brief agents once each; resumed.

## Step 5: sync engine (Opus built, checker: PASS after 2 small fixes)
- `lib/backend.ts` (VITE_BACKEND, supabase-js loaded only via guarded dynamic import when `supabase`; the default build contains no supabase-js), `lib/sync/*`: Dexie v2 `outbox` written in the same transaction as records (only once `meta.syncOwner` is set), ack only if `rev` unchanged, push via `sync_push`, pull by `server_updated_at` keyset cursor with 30 s overlap saved in the page's transaction, LWW per field group (content vs progress; ties keep local), tombstone stubs keep the schedule, full-jitter backoff capped at 300 s, daily_stats from local reviews per device, guest claim once at link. RemoteStore with SupabaseRemote + FakeRemote; `src/test/devices.ts` simulates multiple devices.
- Build OK, tests 107/107 (12 files): offline edits then reconnect, two devices same card, delete propagation, interrupted sync resumes, sign-in merge union by UUID, idempotent retries, foreign ids, stub upgrade, mapping, dailyStats.
- Checker fixes: a refused (foreign-id) parent deck/card is now held and listed by name instead of silently acked; a card's own retry counter was being reset by its progress row.
- Browser smoke (fake build): app loads, `outbox` store exists, guest outbox stays empty, no requests off localhost, no console errors.
- Limitations: no hard purge (occlusion blobs kept); study days older than the 7-day push window are only uploaded by the one-time guest claim; pulled data can show late while local writes are pending (display only).
- Uncommitted edits from another of the user's sessions (Pomodoro timer window, PomoClock, new favicon/icons, CLAUDE.md lines, Today.tsx) are in the working tree; deliberately left out of all overnight commits and untouched.

## Step 6: auth and guest (Opus built, checker: PASS with 1 fix)
- `lib/profile.ts` (guest name, local only), `lib/auth.ts` + `authClients.ts` (email magic link with PKCE to `location.origin`; first state from the `margin:account` cache so first paint never waits; offline session read keeps the cached state; sign-in calls `setSyncAccount` which claims guest history and merges; sign-out is local scope, keeps all data, stops sync), `AccountSection` first on Customize, `SyncStatus` in the sidebar foot and compact in the phone top bar (signed-in only, never on study/quiz), `SignInGate` ("Sign in to use this"). Google button hidden (`SHOW_GOOGLE=false`). Fake auth only in `npm run dev`; preview/production with `VITE_BACKEND=fake` shows accounts as unavailable.
- Build OK, tests 132/132 (14 files). Checker browser runs: preview guest flow (account section unavailable, study works, no off-localhost requests); dev fake flow (sign-in, "Synced", 390px top bar fits, sign-out keeps decks, magic-link error URL cleaned + toast); light/dark match the existing look; error red contrast 5.58/7.59/7.55.
- Checker fix: the supabase-js chunk is now named `assets/supabase-[hash].js` and excluded from the precache unless `VITE_BACKEND=supabase` (default build back to 78 entries).
- Known: fake sign-in links the browser to a fake id; clear site data before switching to real auth. The default build still bundles the (unused) FakeServer.

## Step 7: social (Opus built, checker: PASS, no changes)
- `lib/social/*` (SocialApi with SupabaseSocial + FakeSocial, exact RPC names/params from the SQL; SQL error codes checked before HTTP status because PostgREST returns 500 for P0002/54000), `lib/nameFilter.ts` (mirrors `name_allowed`, same word list, code-point lengths; also applied to the account display name), Friends page rewritten: unavailable = the two old strings only; guest = "Sign in to use this"; signed in = friend code + invite link, request by code or username search, requests, accept/block, friends with stats allowed by their show_* flags, circles (create, invite link, join, leave, owner removes), privacy toggles (searchable off by default), share links, report buttons. Offline = cached read-only list with an "as of" line. `/share/:token` previews and imports a fresh-id copy. Cache `margin:social:cache` holds no other users' ids/emails/tokens and is cleared at sign-out.
- Build OK, tests 237/237 (19 files). Checker browser run (dev fake backend): guest gate, all sections, streak toggle persists, username search, circle create/join via `?join=`, filter rejects "F.u_c-k club", request -> accept between two users, share -> preview -> copy with new ids and fresh schedule, report dialog, offline notice, 390px, light/dark, no console errors; preview build shows the two old strings and no Share button.
- Also fixed a date-dependent test (`importExport.test.ts` used a hard-coded '2026-11-19' and failed after midnight).
- Open: no cancel for outgoing requests, no unblock; tokens appear in URLs/history; shares live until revoked; a guest's pending invite link isn't cleared at sign-out (expires in 24 h); the production bundle includes unused fake code.

## Step 8: fresh security review (independent reviewer agent)
- Fixed (serious): `send_friend_request` counted its 30/day limit from `friendships` rows, but declining/removing hard-deletes them, so send -> decline -> send had no limit (probe: 35 rounds, none refused). New forward migration `20261119000600_friend_request_log.sql` (`private.friend_request_log`, RLS on, no client access; the function locks the caller's profile, prunes >1 day, checks, logs, then looks up the target; every call that finds a learner counts, blocked targets included, so the limit doesn't reveal blocks). Test added (31st send must fail with 54000; verified it fails against the old function). Docs updated.
- Not fixed (medium): after A blocks B, B's pending outgoing request disappears from B's lists (reveals the block); wrong friend-code guesses aren't throttled (a miss raises P0002 and rolls back the log row); `claim_guest_history` skips the cross-device daily cap (5 devices x 5000 cards/day back to 2020; documented).
- Not fixed (low): setting your username to a taken one fails with 23505, which confirms that a private username exists; `get_shared_deck` returns the live, unfiltered deck name (only the share title is filtered); KaTeX is the only HTML sink and is safe while `trust` stays off.
- Pre-existing, not from this branch: `.mcp.json` (committed on main in e3acf71, not pushed) contains the real Supabase project ref. Remove it before pushing main.
- Clean: RLS on every table, `search_path=''` on every definer function, nothing granted to anon; `sync_push` can't overwrite another user's rows; full-history secret scan clean; `dist` and `.env.local` never committed; magic link always returns to the site root; imports get fresh ids and render as text.
- Results: PGlite harness "ALL RLS TESTS PASSED" (no rows left), build OK, tests 237/237. Offline run (a leftover supabase-mode dist from the step 6 check): online load, then offline reload, create deck + card, study, export, reload all worked; no requests off localhost.

## Finish
- docs/OVERNIGHT_REPORT.md written; DATABASE.md, SECURITY.md, API.md, SUPABASE_SETUP.md refreshed (six migrations, all storage keys, PWA section).
- CLAUDE.md: added a "Backend and offline" section, `npm test` run line, refreshed Storage keys and Not built yet, intro and Friends lines. Committed against the HEAD version only; the other session's uncommitted CLAUDE.md lines (Pomodoro timer window, favicon) were kept in the working copy and NOT committed.
- Verified the committed HEAD in a clean detached worktree (without the other session's edits): build OK, 237/237 tests.
- Final offline check on the finished branch (HEAD a0a83a6, clean detached worktree, default fake build, fresh Chrome profile): 78 precache entries; service worker controls the page; created a deck + 2 cards through the UI; offline reload renders; offline `/decks/<id>/study` flip + grade, still "1 studied" after reload; `/friends` shows only the two old strings; no Share button; no requests off localhost; no console errors. This replaces the step 8 offline run, which had used a leftover pre-step-7 supabase-mode build.
