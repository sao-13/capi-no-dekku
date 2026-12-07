# Capi’s Deck: landing page brief

You are helping me design a landing page for **Capi’s Deck** (the product name is written with a typographic apostrophe). You can't see the code, so everything you need is here. We are discussing design first. Ask before assuming anything listed under "Open questions", and don't invent features, numbers, prices or testimonials.

## The product

A flashcard study web app, inspired by Gizmo but original. It has a Japanese cutesy retro-pixel look, a capybara pet named Capi who roams the page, and spaced repetition. It works offline: data lives in the browser, and no account is needed to start.

Tech (in case we write code): Vite, React, TypeScript, plain CSS with variables. No Tailwind or UI kit. Deployed on Vercel.

## What a learner gets

- **Decks and sub decks** (one level of nesting).
- **A tutorial deck:** with no decks yet, the app offers "Tutorial Cards | Chemistry", made on the first click. It has one card of each type, and Capi gives a tip on each.
- **Six card types:** Basic, Reversed (asked both ways), Cloze (fill in the blank), Image occlusion (draw boxes over a picture and guess what's under each), Multiple Choice, and Type-in (type the answer; small typos are forgiven).
- **Formatting:** bold, italic, underline, highlight and math.
- **Spaced repetition:** after flipping a card you rate it "Understood well", "Almost" or "Didn't understand", and that decides when it comes back.
- **Card studio:** open a PDF, Word file, image or text file beside the card editor, highlight text and send it into a card.
- **Quiz mode** with unlimited hearts. Hints in study are free and unlimited.
- **Sticky notes:** a retro note window for the current card or deck.
- **Pomodoro timer:** a pixel tomato opens a retro timer window with a twin-bell alarm clock.
- **Progress:** streaks, a study activity calendar, accuracy and per-deck stats, EXP and levels.
- **Capi:** a pixel capybara who walks, naps and cheers. You can pick him up and throw him.
- **Customizations:** light, dark and midnight themes (or match the device), 10 wallpapers (two of them moving: falling snow and a windy meadow) or your own image, a glass sidebar, three font styles (Storybook, Arcade, Soft), and a panel see-through slider.
- **No fluff mode:** one switch hides wallpapers, Capi, pop-ups, EXP, doodles and sounds.
- **Offline and installable** (a progressive web app).
- **Import and export:** import CSV, TSV, plain text, Anki plain-text exports and Quizlet; export a backup.
- **Files stay on your device:** documents opened in Card studio are read in the browser and not uploaded.

### Built, but confirm it is live before advertising
Email sign-in, sync across devices, friends and friend codes, study circles, and share links for decks. The server setup may not be applied yet.

### Not built (never promise these)
Leaderboard, Anki `.apkg` import, Capi's room (clicker, squishies).

## Voice

There are two registers.

**Calm product voice** (explaining things):
- "Capi’s Deck is a quiet place to make flashcards, review them on a schedule, and see how your studying adds up."
- "Make flashcards, review them on a schedule, and study alongside Capi the capybara."

**Capi's voice** (lowercase, cute, playful; used in speech bubbles and pop-ups). Real lines from the app:
- "ten down! ur doing great!"
- "NICE! capi is proud of u"
- "halfway there!!"
- "all finished! treat yourself ^^"
- "hey im sleeping!"
- "study time, not poke time"
- "use the pomodoro timer! >w<"

**Japanese touches:** おつかれさま！ ("good work"), よくできました！ ("well done"). The Japanese name appears two ways: **capiのデッキ** in the app's wordmark and **カピのデッキ** on the share image.

If you quote the app's lines, quote them exactly. Capi is "he". New landing copy should be plain and specific, with Capi's voice used sparingly.

## Visual system

**Mood:** cozy study desk, storybook, retro pixel art, classic Mac (System 1-6) and Windows 3.1 controls.

### Colours

Light is the app's default. All themes are warm.

| Token | Light | Dark | Midnight |
|---|---|---|---|
| Background | #f1ecdf | #1f1b16 | #0d0b09 |
| Surface | #e9e3d2 | #2a251f | #15120f |
| Raised surface | #ddd5bf | #332d26 | #1d1915 |
| Text | #2b2620 | #f2ebdd | #e6dccb |
| Muted text | #625a4f | #a89f91 | #9b9182 |
| Accent fill (rust) | #a9553a | #c8694a | #c26a4a |
| Accent as text | #8f442b | #d98466 | #cf7f60 |
| Text on accent | #fbf8f2 | #1f1b16 | #0d0b09 |
| Title bar (dusty blue) | #4d6580 | #44596e | #2f3f4f |
| Title bar text | #f1ecdf | #f2ebdd | #e6dccb |
| Success | #415f26 | #a3b67f | #a3b67f |
| Danger | #9e342c | #ec8f86 | #e0877d |
| Sunken field shade | #bab3a6 | #0f0c09 | #000000 |

"Ink" (control borders, hard shadows, focus ring) is `color-mix(in srgb, text 88%, background)`.

Decorative deck colours (light), flat bands with no text on them: #c0714f, #c9a03e, #8fa37a, #7b93a8, #957088, #c48c86, #8f8d52, #739894.

### Type
- **Source Serif 4:** headings.
- **IBM Plex Sans:** body text and controls.
- **Pixelify Sans and DotGothic16:** pixel and cute accents (bubbles, badges, labels).
- **Zen Maru Gothic:** the Japanese name.
- Scale: major third from 16px (13, 14, 16, 20, 25, 31, 39, 49).

### Components
- Controls have a crisp 2px "ink" border (text colour softened toward the background), a hard 2px offset shadow in the same ink, and 3px corners.
- A press moves the button into its shadow instantly.
- Text fields look sunken: a darker line on the top and left inside edge.
- Focus is a dotted ring. Disabled controls keep readable text and get a dotted border.
- Retro windows have a dusty-blue title bar and a hard shadow. Sticky notes have ruled paper.

### Rules
- 8px spacing grid.
- Motion 150-200ms. Card flips (450ms) are the notable exception.
- Every animation needs a reduced-motion fallback.
- Text contrast at least 4.5:1 in every theme.
- Real buttons, labels, visible focus and keyboard access.
- Desktop first, with a proper mobile layout (breakpoint 860px).
- **Never:** purple or blue gradients, glassmorphism, soft shadows or blur on controls, emoji as icons (use line icons or pixel sprites).

## Existing art
- **Share image (1200x630):** pixel Capi in round glasses reading at a wooden desk, with a tomato, mug, pencil cup, wall clock, stacked books, a plant and a window with blossoms, plus a retro name plate.
- **Favicon:** a pixel capybara reading a blue book.
- **Wallpapers (pixel art):** autumn (default), cottage, night, seaside, ivy, sakura, scroll, lane.
- **Sprites:** Capi (24x16, shown at 4x), a pixel tomato, a pixel alarm clock.

## What the landing page should do
Help a student understand within a few seconds what Capi's Deck is, feel its personality, and start studying. It should be useful rather than decorative: show the real product, not generic marketing blocks.

## Open questions (discuss these with me)
1. **Where does it live?** The app currently owns the home address `/`. Saved data is tied to the exact domain, so **moving the app to another domain or subdomain would leave existing users' decks behind.** A separate path on the same domain (for example `/welcome`) is safe. Showing the landing at `/` only to first-time visitors is another option. Either way it needs care in code: the installed app opens at `/`, and the offline service worker serves the app for every page address, so the landing must be a route inside the app or be excluded from that.
2. **Main button:** "Start studying" straight into the app with no sign-up (perhaps straight to the tutorial deck), or something else?
3. **Audience:** which students? (School, university, language learners, exam takers.)
4. **Price:** is it free? Don't claim so until I confirm.
5. **What to show:** screenshots, a live flippable demo card, a wandering Capi, a theme switcher?
6. **Language:** English with Japanese accents, or fully bilingual?
7. **Japanese name:** capiのデッキ or カピのデッキ on the landing page?
