# Step 2 brief: installable, offline PWA

Builder: Opus. Read first: `CLAUDE.md`, `docs/BACKEND_PLAN.md` (sections 1 and 7), `docs/CODE_STYLE.md`, `docs/SECURITY.md`, and `vite.config.ts`, `index.html`, `src/App.tsx`, `src/lib/toast.ts`, `src/components/Toasts.tsx`, `src/components/Pomodoro.tsx` (the title effect near line 215), `src/styles/tokens.css`, `public/favicon.svg`, `scripts/make_wallpapers.py` (its stdlib PNG writer, lines ~95-105), and the plugin's own types: `node_modules/vite-plugin-pwa/dist/index.d.ts`, `react.d.ts`, `client.d.ts`.

**Do not change the look, study behavior or scheduling.** Do not start a dev server or browser (builders never do; a checker does it after you). Run `npm run build` and `npm test` before handing back. Don't commit (the dispatcher does). Don't edit `docs/OVERNIGHT_LOG.md` or `CLAUDE.md`: put files changed, decisions, open points and the lines you propose for `CLAUDE.md` in your handback report.

## Goal
The built app (`npm run build` then `npm run preview`, port 4173) installs as a PWA named "Capi’s Deck", opens with the network off (including deep links such as `/decks/<id>/study`), lets a deck be studied offline, tells the learner when a new version is ready, and gives every route its own document title. `npm run dev` (5173) registers no service worker.

Already installed (no new dependencies): `vite-plugin-pwa` 2.x (peer range covers Vite 8) and `workbox-window`.

## File ownership (step 3 runs in parallel)
Step 2 owns and may edit only:
- `vite.config.ts`, `index.html`
- `public/icons/*` (new PNGs), `scripts/make_icons.py` (new)
- `src/pwa.d.ts` (new)
- `src/App.tsx`
- `src/lib/toast.ts`, `src/components/Toasts.tsx` (only if needed for the persistent toast)
- `src/components/Pomodoro.tsx` (title effect only)
- `src/lib/documentTitle.ts` (new), `src/lib/useRouteTitle.ts` (new), `src/components/PwaUpdates.tsx` (new)
- tests for the new lib files (`src/lib/documentTitle.test.ts`)

Do **not** touch step 1's files: `src/lib/types.ts`, `store.ts`, `storage.ts`, `notes.ts`, `src/lib/repo/*`, `src/main.tsx`, `vitest.config.ts`, `src/test/*`, `tsconfig.json`, `docs/DATABASE.md`, `docs/API.md`. Do **not** touch step 3's files: `src/pages/Decks.tsx`, `src/pages/DeckDetail.tsx`, `src/lib/importExport*.ts`, new import/export components. No package files (`package.json`, lockfile). No `Layout.tsx`/`FocusLayout.tsx` edits are needed; avoid them.

## 1. Icons (from existing art only)
Source: `public/favicon.svg`, a 24x24 grid of `<rect x y width height fill>` (Capi sitting under a lightbulb, `shape-rendering="crispEdges"`). Do not draw anything new and do not change the favicon.

Write `scripts/make_icons.py` (pure stdlib, run as `python -I scripts/make_icons.py public/favicon.svg public/icons`):
- Parse the rects with `xml.etree.ElementTree` (namespace `http://www.w3.org/2000/svg`) into a 24x24 RGBA grid (unpainted = transparent).
- Scale nearest-neighbour by **integer factors only**, centre on the canvas, write RGBA PNGs (colour type 6) with the same `struct`/`zlib` chunk writer as `make_wallpapers.py` (copy the small `chunk()` helper; don't import that script).
- Outputs:

| File | Size | Scale | Background | Manifest `purpose` |
|---|---|---|---|---|
| `icon-192.png` | 192 | 8x (192, edge to edge) | transparent | `any` |
| `icon-512.png` | 512 | 21x (504, 4px margin) | transparent | `any` |
| `icon-maskable-512.png` | 512 | see below | opaque `#f1ecdf` | `maskable` |
| `icon-maskable-192.png` | 192 | same rule at 192 | opaque `#f1ecdf` | `maskable` |
| `apple-touch-icon.png` | 180 | 7x (168) | opaque `#f1ecdf` | (link tag, not manifest) |

- Maskable scale: the safe zone is the centred circle of radius `0.4 * size`. The script picks the **largest integer scale** at which every opaque pixel's outer corners lie inside that circle, ignoring the four single sparkle pixels of colour `#e3b93c` (the bulb's rays; clipping them is fine). Print the chosen scales. Expect about 13x at 512 and 4-5x at 192.
- `#f1ecdf` is the light theme `--bg` in `tokens.css` (keep a comment saying so).
- Run it and commit the five PNGs (the dispatcher commits; just leave them in `public/icons/`). Add the run line to your handback for CLAUDE.md's "Run" section.

## 2. Manifest and `index.html`
In `vite.config.ts` via `VitePWA({ manifest: {...} })`:
- `name` and `short_name`: `Capi’s Deck` (typographic apostrophe, same as the existing `<title>`), `description`: the existing meta description text, `id: '/'`, `start_url: '/'`, `scope: '/'`, `display: 'standalone'`, `lang: 'en'`.
- `theme_color: '#e9e5d6'` (light `--sidebar`, the colour of the mobile top bar), `background_color: '#f1ecdf'` (light `--bg`). Comment: keep in sync with `tokens.css`.
- `icons`: the four manifest icons above with correct `sizes`, `type: 'image/png'`, `purpose`.

In `index.html`:
- `<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />`.
- `<meta name="theme-color" content="#e9e5d6" media="(prefers-color-scheme: light)" />` and `<meta name="theme-color" content="#191612" media="(prefers-color-scheme: dark)" />` (dark `--sidebar`). Do not change the inline theme script.
- Let the plugin inject the manifest link (`manifest` option); don't hand-write it.

## 3. Service worker (generateSW)
Plugin options (names verified against `vite-plugin-pwa` 2.x types; re-check them in `dist/index.d.ts`):
- `registerType: 'prompt'`, `injectRegister: false` (we register from React with `virtual:pwa-register/react`), `devOptions: { enabled: false }` (no SW in `npm run dev`).
- `workbox`:
  - `globPatterns: ['**/*.{js,mjs,css,html,svg,png,woff2}']`. `mjs` is needed for the pdf.js worker (`assets/pdf.worker.min-*.mjs`, 1.26 MB, used by Studio's PDF viewer and text extraction), which the default pattern misses.
  - `globIgnores: ['**/og.png', '**/zen-maru-gothic-[0-9]*', '**/dotgothic16-[0-9]*']`. Measured on the current build: those numbered CJK font subsets are 337 woff2 files, 4.8 MB. All other woff2 (54 files, about 1.0 MB, including latin and latin-ext of every font and the 19 KaTeX woff2 at 256 KB) are precached. `.woff` and `.ttf` are not precached: every `@font-face` lists woff2 first and every browser with service workers supports it.
  - `runtimeCaching`: one route for the ignored CJK subsets, `urlPattern: ({ url }) => url.origin === self.location.origin && /\/assets\/(zen-maru-gothic|dotgothic16)-\d+-.*\.woff2$/.test(url.pathname)`, `handler: 'CacheFirst'`, `options: { cacheName: 'cjk-fonts', expiration: { maxEntries: 400 } }`. Trade-off (write it in your report): Japanese glyphs the learner has already seen online work offline; glyphs never loaded fall back to the system font offline. No other runtime routes: never cache cross-origin requests (Supabase comes later and must never be cached by the SW).
  - `navigateFallback: 'index.html'` so every in-app URL opens offline. No denylist is needed today (no server routes); add a comment that any future `/api` or auth callback path must go in `navigateFallbackDenylist`.
  - `maximumFileSizeToCacheInBytes: 3 * 1024 * 1024` (largest file is the pdf worker, 1.26 MB; main JS ~0.72 MB).
  - `cleanupOutdatedCaches: true`, `clientsClaim: true`. **Not** `skipWaiting` (the prompt decides when the new version takes over).
- Expected precache: roughly 4-5 MB. Check the `vite build` output: no "will not be precached" warnings, and report the precache entry count and size.
- Wallpapers (`public/wallpapers/*.png`, 8 files, ~93 KB) are precached by the png glob; the custom wallpaper lives in IndexedDB and needs nothing.

Types: create `src/pwa.d.ts` with `/// <reference types="vite-plugin-pwa/react" />` and `/// <reference types="vite-plugin-pwa/info" />` if needed. Do **not** edit `tsconfig.json` (step 1 may add `vitest.config.ts` to its `include`). `src` is already included, so the `.d.ts` is picked up.

## 4. Update prompt
- New `src/components/PwaUpdates.tsx`, a component that renders `null`, mounted **once** in `App.tsx` inside `<BrowserRouter>` and outside `<Routes>` (mounting in Layout/FocusLayout would re-register on every switch between them). `main.tsx` belongs to step 1; don't touch it.
- It calls `useRegisterSW()` from `virtual:pwa-register/react`. Confirm by reading the plugin source that with `devOptions.enabled: false` the virtual module does nothing in dev; if it would still register, guard on `import.meta.env.PROD` inside the hook's options (hooks can't be called conditionally).
- When `needRefresh` turns true, show one toast through the existing toast store: message `A new version of Capi’s Deck is ready.`, action `{ label: 'Reload', onClick: () => updateServiceWorker() }`, persistent (below). The toast's existing X dismisses it; after that, don't show it again this session (the waiting worker activates on the next full load once all tabs close, which is normal).
- When `offlineReady` turns true (first install), show a normal 4 s toast: `Capi’s Deck now works offline.`
- `src/lib/toast.ts`: add a persistent option. `showToast(msg, { duration: 0 })` means no auto-dismiss. **Don't** pass `Infinity` or a huge number: `setTimeout` overflows at 2^31-1 ms and fires immediately. Today the list keeps the last 3 toasts (`toasts.slice(-2)` plus the new one); change trimming so it drops the oldest **non-persistent** toasts first, so the update toast isn't pushed out by Undo toasts. Keep every existing call working unchanged.
- Toasts already render in both Layout and FocusLayout, in `.toast-region` (`role="status"`, `aria-live="polite"`), with real buttons and focus rings. No new styles. This is information, not fluff, so it shows in No fluff mode too. Reloading is the learner's choice; nothing interrupts a study session.
- Known limitation (report it): other open tabs keep the old code until reloaded; if such a tab lazily loads a chunk that the new SW removed, that load can fail offline.

## 5. Per-route document titles
`Pomodoro.tsx` writes `document.title` itself, and its effect cleanup resets it to `'Capi’s Deck'` on every tick and when the timer ends, which would wipe any route title. So titles go through one tiny store:
- `src/lib/documentTitle.ts` (no JSX, no React needed): `setRouteTitle(title: string)`, `setTimerTitle(title: string | null)`, and an internal `apply()` that sets `document.title = timerTitle ?? routeTitle` (guard `typeof document`). `BASE = 'Capi’s Deck'`, and a helper `pageTitle(part?: string) => part ? `${part} – ${BASE}` : BASE` (en dash with spaces, the same separator Pomodoro uses).
- `src/lib/useRouteTitle.ts`: hook using `useLocation()`, `matchPath` and `useData()` (deck names); calls `setRouteTitle` in an effect. Call it from a small effects component in `App.tsx` (the same one as `PwaUpdates`, or next to it), not from each page.
- Titles (static ones match each page's `h1` or nav label; verify against the pages):

| Path | Title |
|---|---|
| `/` | `Capi’s Deck` |
| `/decks` | `My decks – Capi’s Deck` |
| `/decks/:deckId` | `<deck name> – Capi’s Deck` |
| `/decks/:deckId/study` | `Study: <deck name> – Capi’s Deck` |
| `/study` | `Study – Capi’s Deck` |
| `/decks/:deckId/quiz` | `Quiz: <deck name> – Capi’s Deck` |
| `/studio` | `Card studio – Capi’s Deck` |
| `/progress` | `Progress – Capi’s Deck` |
| `/friends` | `Friends – Capi’s Deck` |
| `/customize` | `Customizations – Capi’s Deck` |
| unknown deck id | `Deck not found – Capi’s Deck` |
| anything else | `Page not found – Capi’s Deck` |

  Renaming a deck updates the title (the hook depends on the deck's name).
- `Pomodoro.tsx`: replace its three `document.title = ...` writes with `setTimerTitle(...)` using **exactly** the same strings it produces today (`` `${formatClock(remaining)} focus – Capi’s Deck` ``, `Time for a break – Capi’s Deck`, `Break’s over – Capi’s Deck`, etc.), and the cleanup with `setTimerTitle(null)`. While the timer shows, its title wins; afterwards the route title comes back. Change nothing else in Pomodoro.
- Test `src/lib/documentTitle.test.ts` (node env; stub `globalThis.document = { title: '' }` in the test): route title applied; timer title wins; clearing the timer restores the route title; `pageTitle()` strings.

## Self-check without a browser (builders)
After `npm run build`:
- `dist/manifest.webmanifest` exists with the fields above, and every icon path in it exists under `dist/`.
- `dist/sw.js` (and its `workbox-*.js`) exist. Grep `dist/sw.js` for `index.html`, `wallpapers/cottage.png`, a `KaTeX_Main-Regular-*.woff2`, a `zen-maru-gothic-latin-400-*.woff2`, `pdf.worker.min-*.mjs`; confirm it has **no** `.woff"`/`.ttf"` entries, no `og.png`, and no `zen-maru-gothic-<digits>-` entries.
- `dist/index.html` has the manifest link, apple-touch-icon and both theme-color metas, and does **not** contain an injected `registerSW.js` script (`injectRegister: false`).
- `npm test` passes, and `npm run build` shows no new warnings beyond chunk-size ones that existed before.

## Checker procedure (dispatcher's checker, headless Chrome on 9223 against `npm run preview`, 4173)
1. Clear site data for `localhost:4173`. Load `/`, create a deck with 3 basic cards (or use "Try a sample deck"), note its id.
2. Wait until `navigator.serviceWorker.controller` is set (reload once if needed) and `caches.keys()` lists the workbox precache.
3. Go offline (CDP `Network.emulateNetworkConditions` offline: true).
4. Hard-navigate to `/`: the app renders, no failed app-shell requests. Hard-navigate to `/decks/<id>/study`: the card shows; flip it and answer with Space/1; the next card appears. Navigate to `/decks` and `/customize` (wallpaper images load).
5. Check titles per the table on a few routes, and that the Pomodoro title still counts down.
6. Online again: rebuild with a trivial change, reload: the "A new version" toast appears, "Reload" activates the new SW and reloads. Console: no errors.
7. Note: 4173 and 5173 are different origins, so the preview SW never controls the dev server; still confirm `npm run dev` registers none (`navigator.serviceWorker.getRegistrations()` is empty on 5173).

## Acceptance criteria
- `npm run build` and `npm test` pass; no new dependencies; no changes outside the owned files.
- Manifest, five icons generated by `scripts/make_icons.py` from `favicon.svg` only, theme colours from `tokens.css` values.
- Precache as specified, offline navigation fallback, CJK runtime cache, no SW in dev, no caching of cross-origin requests.
- Update prompt through a persistent toast, accessible, existing styles only.
- Per-route titles through `documentTitle.ts`; Pomodoro titles unchanged in wording.
- The checker procedure passes: the app opens offline and a deck can be studied.

## Out of scope
Push notifications, background sync, share target, install button UI, offline page variants, changing `main.tsx`, any data-layer or import/export work.
