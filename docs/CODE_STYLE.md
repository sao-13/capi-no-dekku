# Code style

`CLAUDE.md` is the source of truth; this is the short version for builders, plus backend rules.

## General
- TypeScript strict, no `any` unless a library forces it (then narrow right away). `noUnusedLocals`/`noUnusedParameters` are on.
- React 19 function components. State lives in `useSyncExternalStore` stores in `src/lib` (no Redux, no context for data). Pages stay synchronous: they read from in-memory snapshots and never await storage or network.
- `src/lib` holds logic and stores, no JSX. Components have a sibling `.css`.
- Only add comments for non-obvious reasons. No new abstractions beyond the task. No new dependencies without a logged reason.
- Make store changes through `lib/store.ts` or `lib/settings.ts` (or the new repo/sync modules), never write storage directly from components.
- Keep storage keys and the `margin` prefix (renaming wipes users' data).
- Wording in `src/content/messages.ts` stays verbatim.

## Look and feel (unchanged by backend work)
- Colours, fonts, spacing only from CSS variables in `tokens.css`; text contrast at least 4.5:1 in every theme.
- 8px grid; motion 150-200ms (450ms only for the two card flips); every animation has a `prefers-reduced-motion` fallback.
- No purple/blue gradients, no glassmorphism, no emoji icons (lucide or pixel sprites).
- New fluff is hidden in No fluff mode (`nofluff.css` or `fluffOn()`).
- Accessible: real buttons, labels, focus rings, keyboard paths.
- New UI (sync indicator, sign-in, Friends) reuses existing classes (`.sheet`, buttons, `.page-head`, pills); no new visual language.

## Backend code
- Ids: `uid()` from `lib/store.ts` (always a UUID v4). Timestamps locally are epoch ms numbers; the server uses `timestamptz`.
- Every synced record has `createdAt`, `updatedAt`, `deletedAt`. Deletes are soft; tombstones never reach pages.
- Network code only in `src/lib/sync/` and `src/lib/auth.ts`/`social.ts`, behind interfaces (`RemoteStore`), with a `FakeRemote` for tests. `VITE_BACKEND` defaults to `fake`.
- Errors from storage and network are caught and mapped to existing notices; never throw into a render.

## Tests
- `npm test` (vitest, node environment). Test files `src/**/*.test.ts`, typed with explicit `import { describe, it, expect } from 'vitest'`.
- Setup file provides `fake-indexeddb/auto` and an in-memory `localStorage`. Tests never import `lib/settings.ts` (it touches `window`/`document` at load).
- Use `vi.resetModules()` + dynamic import to get a fresh store or a second "tab".

## SQL
- Lower-case keywords, snake_case names, one migration per concern, forward-only. See `docs/SECURITY.md` for RLS and security-definer rules and `docs/DATABASE.md` for the schema.

## Process
- Builders: never start dev servers or browsers. Run `npm run build` and `npm test`.
- Checkers: headless Chrome on port 9223 against `npm run preview` (4173), look for console errors.
