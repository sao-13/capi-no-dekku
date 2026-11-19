# Overnight log: backend foundation

Roles: Fable 5.2 is the orchestrator and checker (writes BACKEND_PLAN.md, the brief for every step, and the PASS/FAIL check of every step). Opus 5.5 builds every step from Fable's brief. The main Claude Code session (Opus 5.5) only dispatches: it runs build/tests, scans for secrets, commits and appends to this log. No agent pushes; nothing touches `main`.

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
