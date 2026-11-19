# Overnight report: backend foundation

Branch `overnight/backend-foundation`, 8 steps committed, nothing pushed, `main` untouched. The full record is `docs/OVERNIGHT_LOG.md`. Tests run with `npm test` from PowerShell.

## What is done
| Step | What you get | Tests | Checked in a browser |
|---|---|---|---|
| 1 Data layer | Decks, cards, reviews and quizzes move to IndexedDB (UUID ids, soft delete). Your old data is copied once, checked, then flagged; the old key is never changed, and there is a rollback. Two open tabs stay in step. | 36 | Old data copied exactly, rollback works, two tabs don't overwrite each other |
| 2 PWA | Installable app, works offline, "new version" toast, a title per page. Icons scaled from the favicon. | 42 | Offline reload, offline study, 10 page titles |
| 3 Import/export | JSON backup of everything; CSV/TSV/plain text import (Anki "Notes in Plain Text", Quizlet copied text); duplicates skipped. | 75 | Export, clear, import offline; re-import adds 0 |
| 4 Supabase schema | 5 migrations (a 6th added in step 8) plus a policy test file. RLS on every table; server-side streak/level/EXP; caps on daily numbers. | (SQL) | Verified on PGlite only (see below) |
| 5 Sync | Outbox, push/pull, last-write-wins, deletes, retries with backoff, FakeRemote for tests. | 107 | Fake build loads, guest sends nothing |
| 6 Auth and guest | Guest name, email magic-link sign-in, guest data claimed on first sign-in, sign-out keeps data, small sync indicator. | 132 | Fake sign-in/out, 390px, light/dark |
| 7 Social | Friends page: friend code, invite link, optional username search, requests, block, stats by privacy toggles, circles, share-a-deck links, reports, name filter. | 237 | Two fake users end to end, offline notice, 390px, light/dark |
| 8 Review | Fresh security review. Fixed a friend-request rate-limit bypass (new migration 6). | 237 | Final check on a clean copy of the finished branch (default build): online load, then offline reload, create a deck, study it straight from `/decks/<id>/study`, still studied after reload; Friends shows the old text; no outside requests, no console errors |

Every step: `npm run build` passed and all tests passed before commit.

## Skipped, and why
- **Anki .apkg import**: needs a ~1 MB SQLite WASM, and newer Anki files use zstd that our zip library can't read. The import dialog tells people to use Anki > Export > Notes in Plain Text.
- **Migrations not applied to your test project**: the `apply_migration` permission prompt was declined, so I treated that as your decision. The live RLS test and the Supabase security advisor have **not** run. The schema is verified on PGlite (local Postgres 16) only.

## Model-routing caveat
Agents launched as "Fable 5.2" reported `claude-opus-5-5` as the model sent to the API (seen in a rate-limit error). So the planner and checker roles probably ran on Opus 5.5. Builders and checkers were still separate agents. Two commit messages (622b29b, 277d8b5) say "(Fable)"; history was not rewritten, so read that as "planner/checker agent".

## Decisions made
- The store stays synchronous: data loads from IndexedDB before first paint, writes go through in the background.
- Migration flag `margin:storage`; `margin:data:v1` is frozen, never deleted.
- Sync sends each card's current state plus daily totals per device, never single reviews (free tier).
- Last-write-wins in two parts per card: content and schedule.
- Daily stats: normal pushes only 7 days back to tomorrow, capped per day across devices; one capped guest-history claim per device (max 5).
- All social writes go through server functions; other people's ids and emails never reach the browser.
- Fake sign-in and fake social exist only in `npm run dev`. The default build has no sign-in and loads no Supabase code.
- Backup restores keep their ids; text imports and shared decks get fresh ids.
- The Friends page replaced the placeholder; `messages.ts` untouched.

## Known issues and open items
- Step 8, medium: blocking someone hides their pending request from them (reveals the block); wrong friend-code guesses aren't throttled; `claim_guest_history` skips the cross-device daily cap.
- Step 8, low: picking a taken username confirms it exists; a share shows the live, unfiltered deck name.
- A backup made by **another** account keeps that account's ids, so those rows stay local and are listed as "can't sync".
- Deleted items stay as small tombstones (no hard purge); occlusion images are kept.
- The "storage full" notice suggests deleting a deck, which no longer frees much space.
- Pomodoro and Studio still write localStorage directly (older code).
- Reviews stay local, so EXP shown on two devices can differ.
- No cancel for outgoing friend requests, no unblock; share links live until revoked; tokens show in URLs and history.
- The production bundle still includes unused fake code.
- **`.mcp.json` on `main` (commit e3acf71, unpushed) contains your real project ref. Remove it before pushing.**

## Morning checklist
1. Review the branch: `git log --oneline main..overnight/backend-foundation` and the diff.
2. Apply the 6 migrations in order (`docs/SUPABASE_SETUP.md`), or allow `apply_migration` and ask Claude to do it.
3. Run `supabase/tests/rls_policies.sql` in the SQL editor. No error (it ends with `ALL RLS TESTS PASSED`) means pass. Then run the Supabase security advisor.
4. Keep **Anonymous sign-ins OFF** in Supabase Auth.
5. Add `VITE_BACKEND=supabase` to `.env.local`.
6. If you used the dev fake sign-in, clear site data for localhost first.
7. `npm run build` and `npm test` (from PowerShell; vitest under Git Bash's `/c/` path can't find the tests).
8. Manual tests:
   - First open migrates your real data (decks and progress all there).
   - Study offline (DevTools > Network > Offline).
   - Export all, clear, import: everything comes back.
   - Magic-link sign-in on http://localhost:5173.
   - Two browsers or devices on one account: edits and deletes sync both ways.
   - Two accounts: friend request, accept, stats, circles, share a deck.
9. Decide what to do with the uncommitted Pomodoro/PomoClock, favicon/icons, Today.tsx and CLAUDE.md edits from your other session (never part of these commits). That session shares this folder, so it is now on `overnight/backend-foundation`, not `main`: if it commits, the commit lands on this branch. Stash or move that work to its own branch first if you want it separate.
10. Push only when ready (and after removing `.mcp.json`).
