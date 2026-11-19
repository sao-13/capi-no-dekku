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
