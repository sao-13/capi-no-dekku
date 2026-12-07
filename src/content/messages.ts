/**
 * ✏️  EDIT YOUR POP-UP MESSAGES HERE.
 *
 * Every list below is a pool. Each time the page loads (or reloads), one line is picked at
 * random from each pool and used until the next reload. Add, remove or reword lines freely:
 * keep each one inside quotes and end it with a comma. A pool needs at least one line.
 */

/** (1) The note under the pomodoro tomato on the home page. */
export const TOMATO_NOTES = [
  'use the pomodoro timer! >w<',
  'click me for a study timer ^^',
];

/** (2) Pops up after every ten cards or questions answered in a session. */
export const EVERY_TEN = [
  'ten down! ur doing great!',
  'we got einstein here',
  'ten more in the brain bank!',
  'lfg! 10 cards done',
  'NICE! capi is proud of u',
];

/** (3) Pops up when the progress bar reaches the halfway point of a session. */
export const PROGRESS_HALFWAY = [
  'halfway there!!',
  'the bar is half full babyyy',
  'past the middle, almost done!',
];

/** (4) Pops up after three wrong answers in a row. */
export const THREE_WRONG = [
  'take a breather',
  'u got this!',
  'lock in!!',
];

/** Pops up after five wrong answers in a row. */
export const FIVE_WRONG = ['einstein made mistakes too', 'u gotta lock in!'];

/** (5) Pops up after ten right answers in a row. */
export const TEN_RIGHT = [
  '10 in a row!! ur on fire!!',
  'perfect streak of 10 ✧',
  'unstoppable~ 10 correct!',
];

/** (6) Shown when a deck session or quiz is finished. */
export const DECK_FINISHED = [
  'all finished! treat yourself ^^',
  'yay! that’s the whole deck ✿',
];

/** Shown big on the card that flips when a deck session or quiz is finished. */
export const DECK_FINISHED_JA = ['おつかれさま！', 'よくできました！'];

/** Shown when a hint is asked for with no keys left. */
export const OUT_OF_KEYS = ['oops! ask @ssen.zo for more keys.'];

/** Shown when the level goes up. "{level}" is replaced with the new level. */
export const LEVEL_UP = ['level up! now Lv {level} ✧', 'Lv {level}!! sugoi~'];

/**
 * Capi the capybara. Unlike the pools above, Capi picks a fresh line every time you interact,
 * so he doesn't repeat himself within one visit.
 */

/** When you click Capi while he's asleep (he's startled first, with "!!"). */
export const CAPI_WOKEN = ['hey im sleeping!', 'what? go focus on ur cards', 'five more minutes…', 'huh?? oh. hi.'];

/** When you click Capi while he's awake. */
export const CAPI_POKED = ['!!', 'what? go focus on ur cards', 'hehe', 'study time, not poke time', '…yes?'];

/** Mid-air, when Capi is thrown hard. */
export const CAPI_THROWN = ['AAAAAA', 'wheeeee!!', 'i can fly!!', 'NOT AGAIN'];

/** After a big throw, once Capi has landed. */
export const CAPI_LANDED = ['@_@ dizzy…', 'ok that was kinda fun', 'my bones…', 'again! again!', 'why would u do that'];

/** When you drop Capi somewhere after dragging him. */
export const CAPI_DROPPED = ['wheee', 'new spot, nice', 'put me down gently!!', 'ok i live here now'];

/** Landing page: what Capi says on "Coming from another app?". */
export const CAPI_IMPORT = 'you can import cards from other apps yk!';

/** Capi on the page-not-found screen. */
export const CAPI_LOST = 'huh?? nothing here. i looked everywhere!!';

/**
 * Capi's tips in the "Tutorial Cards | Chemistry" deck, one entry per card in the order they come
 * up: Basic, Reversed, Cloze, Multiple Choice, Type-in, Image. Each pair is
 * [before you answer, after you answer]. Cards asked more than once (Reversed asks both ways,
 * the Image card asks each box) have one pair per time.
 */
export const CAPI_TUTORIAL: [string, string][][] = [
  [
    [
      'hi cutie! i’m Capi ^^ this is a Basic card. think of the answer, then press Space (or Show answer) to flip it!',
      'nice! now rate it: 1 if u knew it, 2 if almost, 3 if not. be honest, i won’t tell~',
    ],
  ],
  [
    ['ooh, a Reversed card! what element is Na? flip it when ur ready~', 'good job! rate it just like before ^^'],
    [
      'see? same card, other way round! reversed cards ask both ways. now u give the symbol',
      'yay! that’s how u learn both directions at once',
    ],
  ],
  [
    [
      'this is a Cloze card: fill in the blank in ur head! stuck? press H for a free hint',
      'nice! cloze cards are great for definitions. rate it and keep going~',
    ],
  ],
  [
    [
      'Multiple Choice time! click an answer or press 1-4. press H to rule out a wrong one',
      'nice pick! now press Enter (or Next card) to keep going',
    ],
  ],
  [
    [
      'now a Type-in card! type ur answer in the box, then press Enter to check',
      'small typos are ok ^^ look at what u typed, then rate it 1, 2 or 3',
    ],
  ],
  [
    [
      'last one! an Image card. what’s hiding under the marked box? flip to check~',
      'nice! each box gets asked on its own, so a couple more of these',
    ],
    ['same picture, new box! which part is this one?', 'almost done!!'],
    [
      'final box, u got this!',
      'and that’s every card type! now try making ur own in Card studio ✿',
    ],
  ],
];

/**
 * Study plans. "{n}" is replaced with the card count, "{x}" and "{y}" with today's share and the
 * waiting pile.
 */

/** When a deck is imported, Capi picks a plan by its size: 200 cards or more, 50 to 199, under 50. */
export const CAPI_PLAN_PICK = {
  big: 'This deck has {n} cards. That’s a big one! I’d pick Steady learning.',
  steady: 'This deck has {n} cards. I’d pick Steady learning.',
  practice: 'This deck has {n} cards. I’d pick Just practicing.',
};

/** Exam prep, after an import. */
export const CAPI_EXAM = 'Don’t worry about the maths. Just show up each day and I’ll handle the rest!';

/** Card studio, when a Just practicing deck reaches 50 cards. */
export const CAPI_OFFER_50 = 'That’s 50 cards! Want me to bring them in a few a day?';

/** Home, once a day after missed days. */
export const CAPI_CATCH_UP = '{y} cards waited for you. Let’s do {x} today and the rest over the next two days.';

/* ------------------------------------------------------------------------------------------ */
/* Nothing below needs editing. */

const pickOnce = (pool: string[]) => pool[Math.floor(Math.random() * pool.length)] ?? '';

/** The lines chosen for this page load. */
export const MESSAGES = {
  tomato: pickOnce(TOMATO_NOTES),
  everyTen: pickOnce(EVERY_TEN),
  halfway: pickOnce(PROGRESS_HALFWAY),
  threeWrong: pickOnce(THREE_WRONG),
  fiveWrong: pickOnce(FIVE_WRONG),
  tenRight: pickOnce(TEN_RIGHT),
  deckFinished: pickOnce(DECK_FINISHED),
  deckFinishedJa: pickOnce(DECK_FINISHED_JA),
  outOfKeys: pickOnce(OUT_OF_KEYS),
  levelUp: pickOnce(LEVEL_UP),
};
