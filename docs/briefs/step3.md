# Step 3 brief: import and export

Builder: Opus. Read first: `CLAUDE.md`, `docs/BACKEND_PLAN.md` (sections 0-2), `docs/CODE_STYLE.md`, `docs/SECURITY.md`, `docs/API.md`, `docs/briefs/step1.md`, and the **actual step 1 implementation** (it exists by now and wins over the plan wherever they differ): `src/lib/store.ts` (`commit`, `uid`, mutators), `src/lib/repo/*` (`stampChanges`, `sortForDisplay`, `mergeRecord`), `src/lib/types.ts`, `src/test/setup.ts`, existing tests. Also `src/lib/images.ts`, `markup.ts`, `deckStats.ts`, `srs.ts`, `src/components/Dialog.tsx`, `DeckFormDialog.tsx`, `src/pages/Decks.tsx`, `DeckDetail.tsx`, `src/styles/ui.css`.

**Do not change the look, study behavior or scheduling.** Everything runs client-side and offline: no network, no server, no new dependency. Do not start a dev server or browser. Run `npm run build` and `npm test` before handing back. Don't commit. Don't edit `docs/OVERNIGHT_LOG.md` or `CLAUDE.md`: put files changed, decisions, open points and the lines you propose for `CLAUDE.md` in your handback report.

## Goal
1. Export all decks (or one deck with its sub decks) to a versioned JSON file, and import it back with nothing lost.
2. Import cards from CSV, TSV and plain text with chosen separators, covering Anki "Notes in Plain Text" exports and Quizlet's copied/exported text.
3. Show a preview before anything is added. Imports create new cards and skip duplicates (rule below).
4. Test the round trip: export, clear, import.

## File ownership (step 2 runs in parallel)
Step 3 owns and may edit only:
- New: `src/lib/textImport.ts` (pure text parsing), `src/lib/importExport.ts` (JSON format, planning, images, download), their tests `src/lib/textImport.test.ts`, `src/lib/importExport.test.ts`
- New: `src/components/ImportDialog.tsx` (+ `ImportDialog.css` only if existing classes truly can't do it)
- `src/lib/store.ts`: **one** added mutator (`importData`) and, if needed, an exported re-sort call; nothing else changes
- `src/lib/repo/*`: only to export `sortForDisplay` if it isn't exported yet
- `src/pages/Decks.tsx`, `src/pages/DeckDetail.tsx` (buttons and dialog mounting)
- `docs/API.md` (document the new mutator and the export format)

Do **not** touch step 2's files: `vite.config.ts`, `index.html`, `public/**`, `scripts/**`, `src/App.tsx`, `src/lib/toast.ts`, `src/components/Toasts.tsx`, `src/components/Pomodoro.tsx`, `src/lib/documentTitle.ts`, `src/lib/useRouteTitle.ts`, `src/components/PwaUpdates.tsx`, `src/pwa.d.ts`. Don't touch `Layout.tsx`, `FocusLayout.tsx`, `main.tsx`, `tsconfig.json`, `vitest.config.ts`, `src/test/setup.ts` (add test helpers inside your own test files), package files, `supabase/**`. No new routes (`App.tsx` is step 2's; `/import` already redirects to `/studio`, leave it).

## 1. JSON export format (version 1)

```jsonc
{
  "format": "capis-deck",
  "version": 1,
  "exportedAt": "2026-11-19T22:10:00.000Z",
  "app": "Capi’s Deck",
  "decks": [ { "id", "name", "description", "parentId"?, "createdAt" } ],
  "cards": [ { "id", "deckId", "type", "front", "back", "occlusion"?, "wrong"?, "createdAt", "srs", "variantSrs"? } ],
  "images": { "<imageId>": "data:image/png;base64,..." }
}
```
- Decks in display order, top-level and sub decks together (`parentId` links them). Cards in display order. `type` is always written (missing means `basic`).
- **Included:** decks, sub decks, all six card types with their schedules (`srs`, `variantSrs`), and occlusion images.
- **Excluded, on purpose:** `updatedAt`, `progressUpdatedAt`, `deletedAt` (local bookkeeping; the import is a new local change and step 1's stamping sets them), tombstones, reviews and quizzes (importing someone else's file must not inflate EXP, streak or the activity grid, which later feed `daily_stats`; history moves between devices by sync, step 5), card notes, deck notes, settings. Say so in the dialog's hint text in one plain sentence.
- **Images (decision: include as data URLs).** An occlusion card is useless without its image, and one self-contained file is the only kind a learner can safely keep or move. `prepareImage` already downscales images, so size stays reasonable. For each `occlusion.imageId` in scope, `getImage(id)`; if present, encode as a data URL (encode from `await blob.arrayBuffer()` with a chunked `btoa`, not `FileReader`, so tests run in node); if missing, leave it out (the card still exports and shows "missing", as today). `imageId` is never remapped (plan 0a).
- Scope: "Export all" = every live deck; "Export deck" = the deck plus its sub decks (`deckFamilyIds`) and their own cards.
- File name: `capis-deck-YYYY-MM-DD.json` or `capis-deck-<slug of deck name>-YYYY-MM-DD.json` (local date via `todayKey()`). Pretty-print with 2 spaces.
- Download: `downloadFile(name, blob)` in `importExport.ts` (object URL, temporary `<a download>`, revoke afterwards). Guard `typeof document`.
- Then `showToast('Exported N decks and M cards.')`.

## 2. JSON import
Validation (pure, in `importExport.ts`, `parseBackup(text): { ok: true; backup } | { ok: false; message }`):
- File size up to 50 MB (check before reading). `JSON.parse` errors, a missing or different `format`, or `version` > 1 give a plain message: "This file isn't a Capi’s Deck backup." / "This backup is from a newer version of Capi’s Deck."
- Each record is validated on its own; a bad record is skipped and counted, never fatal. Caps match the server (step 4): deck `name` 1-200 chars after trim, `description` up to 2000; card `type` one of the six; `front`/`back` strings up to 20000; `mcq` needs `wrong` of exactly 3 strings, each up to 2000; `occlusion` needs `imageId`, numeric `width`/`height`, `masks` array of `{id,x,y,w,h}` numbers, `mode` `hide-one|hide-all`; `srs` needs the five fields with the right types (else reset to `newSrs(today)` instead of skipping). Unknown extra fields are dropped.
- Image values must match `^data:image/(png|jpeg|webp|gif);base64,` and be under 10 MB decoded; others are skipped and counted.

Ids (decision):
- UUIDs from the file are **kept**, so re-importing the same backup is idempotent and a restore keeps ids that sync will later know. Ids failing the UUID regex (same regex as step 1) get a fresh `uid()`, with references (`parentId`, `deckId`) remapped through one map.
- Deck id already live: **merge** into the existing deck (keep the live name and description); its cards go there.
- Card id already live: **skip** it (counted as "already in your decks").
- Card whose `deckId` is neither in the file nor live: skip, counted as unreadable.
- `parentId` missing from file and live data, or pointing at a deck that is itself a sub deck: the deck becomes top-level (the same rule as `parentOf`/`createDeck`).
- A card id that exists only as a tombstone (deleted earlier) is imported as a live record; step 1's stamping and last-write-wins make the import win (a restore undeletes it). That is intended.

Progress: option **"Keep study progress"** (checkbox, on by default). Off: every imported card gets `newSrs(today)` and no `variantSrs`. Categories of imported studied cards come from local review history, which isn't in the file, so they fall back as on a second device (plan 0b, documented limitation, not changed).

Images are written **before** the cards are committed: for each valid image, `getImage(id)`; `putImage(id, blob)` only if absent. A failed image write doesn't block the cards (count it, mention it in the result).

## 3. Text import (pure, `src/lib/textImport.ts`, no DOM)
API sketch (adjust names, keep it pure and tested):
```ts
interface TextOptions {
  termSep: 'tab' | 'comma' | 'semicolon' | { custom: string };
  cardSep: 'newline' | 'semicolon' | 'blankline' | { custom: string };
}
interface ParsedRow { line: number; front: string; back: string; type: 'basic' | 'cloze' }
interface TextParse {
  rows: ParsedRow[];
  unreadable: { line: number; reason: 'empty-front' | 'empty-back' | 'too-long' | 'too-many' }[];
  detected: TextOptions;           // what auto-detection chose
  anki: { html: boolean; deckName?: string; mediaDropped: number } | null;
}
function detectOptions(text: string, fileName?: string): TextOptions;
function parseText(text: string, options: TextOptions): TextParse;
```
Rules:
- Strip a leading BOM. Normalise `\r\n` and `\r` to `\n`.
- **Anki headers** (only consecutive lines at the very top that match `^#([a-z ]+):(.*)$`): `#separator:` with `tab`, `comma`, `semicolon`, `space`, `pipe`, `colon` or a literal single character; `#html:true|false`; `#tags column:N`, `#guid column:N`, `#notetype column:N`, `#deck column:N` (1-based). Ignore other `#key:` lines. With headers present, cards are separated by newlines and the term separator comes from `#separator` (default tab).
- **Quoted fields** (RFC 4180 style, as Anki and CSV tools write them) when the card separator is a newline and the term separator is a single character: a field starting with `"` runs to the closing `"`, `""` is a literal quote, and the field may contain the separator and newlines.
- **Columns:** drop the guid, notetype, deck and tags columns; of the rest, the first is the front and the second the back; extra columns are ignored (count them once for the preview note). If a deck column exists, the first row's deck name (after the last `::`) is offered as the new deck's name.
- **Custom separators** (Quizlet: "Between term and definition" and "Between rows" can be anything, e.g. ` - ` and `;` or a blank line): no quoting. Split cards on the card separator, then split each card on the **first** occurrence of the term separator (definitions may contain it). `blankline` means one or more empty lines.
- Newline mode skips empty lines silently. Trim every field.
- **Anki HTML** (`#html:true`, or no headers and a field matching `/<(br|div|p|b|i|u|strong|em|span)\b[^>]*>/i`): `<br>`, `</div>`, `</p>` become `\n`; `<b>`/`<strong>` become `**`, `<i>`/`<em>` become `*`, `<u>` become `__`; `<img ...>` and `[sound:...]` are removed and counted as `mediaDropped`; all other tags are stripped; entities are decoded (`&amp; &lt; &gt; &quot; &#39; &apos; &nbsp;` and numeric `&#N;`/`&#xN;`). Collapse 3+ newlines to 2.
- **Dollar signs:** the app reads `$...$` as math, so escape every bare `$` as `\$` in imported text (prices would otherwise render as math). Then, in Anki mode only, convert MathJax `\(...\)` to `$...$` and `\[...\]` to `$$...$$` (after escaping, so these stay math). Other markup characters (`*`, `__`, `==`) are left as they are (the markup has no escape for them); note it in the report.
- **Cloze:** a front containing `{{c<digits>::` becomes a `cloze` card; its back (Anki "Back Extra") may be empty. Every other row is `basic`.
- Unreadable: empty front, empty back (non-cloze), a field over 20000 chars, or rows past **10,000** per import (`too-many`). Each is counted with its line number.
- `detectOptions`: Anki headers win; else a tab anywhere means tab + newline; else a `.csv` file name means comma + newline; else tab + newline. The preview updates live when the learner changes the separators.
- Text input limit: 10 MB (file) and the same for pasted text.

## 4. Duplicates (exact rule)
A new row or card is a duplicate, and is skipped, if a card with the **same key** already exists **in the target deck's own live cards** (not its sub decks) or appeared **earlier in the same import** for that deck.
- Key = `type` + `\u0000` + `norm(front)` + `\u0000` + `norm(back)`, plus `\u0000` + `wrong.map(norm).join('\u0001')` for `mcq`.
- `norm(s)` = `s.normalize('NFC')`, every whitespace run (spaces, tabs, newlines) collapsed to one space, trimmed. Case-sensitive, markup kept as written (so `**a**` and `a` differ).
- Occlusion cards are deduplicated by card id only (their text is often empty).
- In JSON import the id rules (section 2) run first, then this content rule for cards whose id is new.
- Consequence to test: importing the same text or the same JSON twice adds 0 cards the second time.

## 5. Store mutator (one commit)
Add to `src/lib/store.ts`:
```ts
export function importData(plan: ImportPlan): ImportResult
```
- `ImportPlan` comes from a pure planner in `importExport.ts`: `planBackupImport(data: AppData, backup, { keepProgress, today, now })` and `planTextImport(data, rows, target: { deckId } | { newDeck: { name, parentId? } }, { today, now })`. Each returns `{ decks: Deck[]; cards: Card[]; counts: { decks, cards, duplicates, alreadyThere, unreadable } }`.
- The mutator **re-plans against the current snapshot inside `commit`** (data may have changed while the preview was open), adds the new decks and cards in one `commit`, bumps `updatedAt` of every live deck that received cards, and returns the final counts. Everything goes through `commit`, so step 1's stamping, write queue, tab broadcast and last-write-wins apply. Never write the repository directly.
- New text-imported cards: `id: uid()`, `createdAt: now + i` (like `addCards`), `srs: newSrs(today)`. New deck from text: like `createDeck` (`createdAt = updatedAt = now`).
- Backup imports keep `createdAt` from the file. Because memory order must equal what a reload shows, re-sort decks and cards with step 1's `sortForDisplay` after adding them (export it from `lib/repo` if needed). Check that a fresh `hydrate()` afterwards gives the same order (test).
- Fill the stamp fields the way step 1's types require (stamping overwrites them on commit anyway).

## 6. UI (existing components and classes only)
- **My decks page** (`Decks.tsx`): in the header `.btn-row`, add `Import` (lucide `Upload`) and `Export all` (lucide `Download`) as `.btn`, before "New deck". In the empty state, add an `Import` button next to "Try a sample deck" (restoring a backup into an empty browser is the main use).
- **Deck page** (`DeckDetail.tsx`): in `.deck-admin`, quiet buttons `Import cards` (`Upload`) and `Export deck` (`Download`), after "Add sub deck". For a new empty deck, keep the two big tiles as they are; the header buttons are enough.
- **`ImportDialog`** on the shared `Dialog` (title "Import cards"), using `.dialog-form`, `.field`, `.field-label`, `.field-hint`, `.field-error`, `.input`, `.textarea`, `.select`, `.segmented`, `.btn`, `.dialog-actions`. No new visual language; if a little CSS is unavoidable (preview table scroll), use tokens only.
  - Source: `.segmented` "File" / "Paste text". File input (`accept=".json,.txt,.csv,.tsv"`, real `<label>`), or a `.textarea` labelled "Paste your cards".
  - A `.json` file that parses as a backup switches to backup mode: shows "Keep study progress" (checkbox) and the decks it contains; no separator or destination fields. Opened from a deck page, a backup still restores its own decks; say so in the hint.
  - Text mode: "Between term and definition" (`.segmented` Tab / Comma / Semicolon / Custom, Custom reveals an `.input`) and "Between cards" (New line / Semicolon / Blank line / Custom). Defaults from `detectOptions`. Destination: on a deck page, that deck (shown as text); on My decks, a `.select` with "New deck" (plus a name `.input`, prefilled from the Anki deck column or the file name without extension) and every live deck by `deckPath`.
  - **Preview** (live, debounced ~150 ms): a summary line like "24 new cards, 3 duplicates skipped, 1 row couldn't be read (line 17: no answer)." plus notes for dropped media and ignored columns; then a simple table (Front / Back, first 20 rows) rendered as **plain text** with `plainText()` from `markup.ts`. Never render imported HTML; no `dangerouslySetInnerHTML`.
  - Primary button `Import N cards` (`.btn btn-primary`), disabled at 0; Cancel. Errors go in `.field-error` with `aria-describedby`, focus stays in the dialog, Escape closes it.
  - After import: `showToast('Added N cards. Skipped D duplicates.')` (omit the second sentence at 0). Text import into a new deck navigates to that deck; otherwise stay put.
- No sounds, pop-ups or Capi reactions, so nothing new for No fluff mode.
- Wording: plain and short, in the voice of the existing UI. Don't touch `src/content/messages.ts`.

## 7. Tests (`npm test`, vitest node env, fake-indexeddb)
`src/lib/textImport.test.ts`:
1. Tab + newline; comma CSV with quoted fields containing commas, `""` and newlines; semicolon.
2. Quizlet custom separators: ` - ` between term and definition and `;` between cards; blank-line card separator; a definition containing the term separator is kept whole.
3. Anki export with `#separator:tab`, `#html:true`, `#guid column:1`, `#notetype column:2`, `#deck column:3`, `#tags column:6`: right columns picked, deck name offered, `<br>` to newline, `<b>` to `**`, entities decoded, `<img>`/`[sound:]` dropped and counted.
4. Cloze rows become `cloze`; MathJax `\(x^2\)` becomes `$x^2$`; a plain `$5` becomes `\$5`.
5. BOM and CRLF; empty lines skipped; empty front/back and over-long fields reported with line numbers; the 10,000-row cap.
6. `detectOptions` for each case.

`src/lib/importExport.test.ts` (fresh store per test via `vi.resetModules()` + dynamic import, and a fresh IndexedDB and `localStorage` as `src/test/setup.ts` provides):
7. **Round trip:** with store mutators make a deck, a sub deck, cards of all six types (one occlusion card whose image is put into `margin-images`), some studied (`answerStudy`) with `variantSrs`. Export to a string. "Clear" = new module instance on a fresh IndexedDB and fresh `localStorage` (not `deleteDeck`, which leaves tombstones), `hydrate()`, import the string. Decks and cards deep-equal the originals (ignoring `updatedAt`, `progressUpdatedAt`), **including order**, and the image bytes are equal. Then a further fresh instance's `hydrate()` gives the same data and order.
8. Re-importing the same backup adds 0; "Keep study progress" off resets schedules; non-UUID ids are remapped consistently; a deck id that is live merges; a missing parent becomes top-level; bad records and bad image data URLs are counted, not fatal; a newer `version` is refused.
9. Text import: duplicates against the deck's own cards and within the file (whitespace and NFC variants count as duplicates; case does not); importing the same text twice adds 0; `importData` re-plans against the current snapshot.
10. `srs.ts` untouched: run the existing step 1 regression test unchanged.

## 8. Anki `.apkg` (stretch, decision: skip)
`.apkg` is a zip (fflate can open it) holding an SQLite database, which needs `sql.js` (a new ~1 MB WASM dependency). Newer Anki versions also write `collection.anki21b`, compressed with zstd, which fflate can't read. Skip it, and write two lines in your handback for the dispatcher to log: the reason, and the workaround (in Anki, File > Export > "Notes in Plain Text", which this step imports). Optionally, if a `.apkg` file is picked, show: "Anki packages can't be opened yet. In Anki, export your deck as Notes in Plain Text and import that file."

## Acceptance criteria
- `npm run build` and `npm test` pass; no new dependencies; only the owned files changed.
- Export all and Export deck produce version 1 JSON with images; import restores it exactly (test 7) and is idempotent.
- Text import handles Anki plain-text exports (headers, quoting, HTML, cloze, MathJax), CSV/TSV and Quizlet custom separators, with a live preview and the exact duplicate rule.
- All imports go through one `importData` commit; no direct repository or `localStorage` writes from components.
- No imported HTML is ever rendered; preview is plain text.
- UI uses `Dialog` and existing classes, is keyboard and screen-reader usable, and nothing changes elsewhere in the look.
- `docs/API.md` documents `importData`, the planners and the export format.

## Out of scope
`.apkg` import, importing reviews/quizzes/notes/settings, cloud backup, sharing by link (step 7), drag-and-drop of backup files onto the page (Studio's FileDrop stays as it is).
