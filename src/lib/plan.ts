import { addDays, daysBetween, parseDay } from './dates';
import { deckFamilyIds, parentOf } from './deckStats';
import { INTERVALS, itemKey, itemsOf, schedule, TOP_BOX, type Item } from './srs';
import type { AppData, Deck, DayKey, Grade, Id, PlanStyle, Review, Srs, StudyPlan, Sureness } from './types';

/*
  Study plans pace a deck tree on top of the Leitner ladder in srs.ts: how many new items a day,
  how many reviews, and how far apart. Decks without a plan are studied exactly as before.
*/

export const PLAN_STYLES: PlanStyle[] = ['practice', 'steady', 'exam', 'custom'];

export const PLAN_NAME: Record<PlanStyle, string> = {
  practice: 'Just practicing',
  steady: 'Steady learning',
  exam: 'Exam prep',
  custom: 'Custom',
};

export const PLAN_CHIPS: Record<PlanStyle, string[]> = {
  practice: ['Short lists', 'Under 50 cards', 'A quiz tomorrow'],
  steady: ['Long lists', 'Vocab', 'Hundreds of cards'],
  exam: ['A test on a date', 'Finals', 'MCAT, board exams'],
  custom: ['Anki users', 'very locked in people'],
};

export const PLAN_TEXT: Record<PlanStyle, string> = {
  practice: 'Go through every cards!',
  steady: 'A few new cards each day. Capi brings old ones back right before you’d forget them.',
  exam: 'Tell Capi the date. He spreads the cards out so you’ve seen them all a week early.',
  custom: 'Set every number yourself: cards a day, how often they come back, and more.',
};

export const PACES: { value: number; label: string }[] = [
  { value: 10, label: 'A few · 10' },
  { value: 20, label: 'Normal · 20' },
  { value: 30, label: 'Locked in · 30' },
];

export const SURENESS: { value: Sureness; label: string; recall: number }[] = [
  { value: 'pretty', label: 'Pretty sure', recall: 0.85 },
  { value: 'very', label: 'Very sure', recall: 0.9 },
  { value: 'super', label: 'Super sure', recall: 0.95 },
];

export const LONGEST_GAPS: { value: number | null; label: string }[] = [
  { value: null, label: 'No limit' },
  { value: 30, label: '30 days' },
  { value: 60, label: '60 days' },
  { value: 90, label: '90 days' },
  { value: 182, label: '6 months' },
  { value: 365, label: '1 year' },
];

export const PLAN_DEFAULTS = {
  newPerDay: 20,
  sureness: 'very' as Sureness,
  retention: 0.9,
  maxReviewsPerDay: 200,
  learningSteps: [5],
  slipAfterCards: 3,
  stubbornAfter: 8,
  tune: 1,
};

export const LIMITS = {
  newPerDay: 999,
  maxReviewsPerDay: 9999,
  retention: [0.7, 0.97] as const,
  tune: [0.5, 2] as const,
  slipAfterCards: 50,
  stubbornAfter: 99,
  learningStep: 1440,
  learningSteps: 10,
  maxIntervalDays: 36500,
  catchUpPile: 100000,
};

/** Decks without a plan get this many new items a session, shared across the all-decks route. */
export const NEW_PER_SESSION = 20;
/** The 50-card offer to a Just practicing deck. */
export const OFFER_AT = 50;
/** Catching up spreads a pile this big (or bigger) over three days. */
export const CATCH_UP_AT = 30;
/** Tune to my answers needs this many answers first. */
export const TUNE_NEEDS = 50;
export const SECONDS_PER_CARD = 45;

export function newPlan(style: PlanStyle, from?: StudyPlan): StudyPlan {
  const base: StudyPlan = from ? { ...from } : { style, newPerDay: PLAN_DEFAULTS.newPerDay };
  base.style = style;
  if (style === 'custom' && base.retention === undefined) base.retention = recallOf(base);
  return base;
}

/* Reading a plan: defaults for missing fields. */

/** The recall target: the Study plan window's number when set, else the sureness choice. */
export const recallOf = (plan: StudyPlan): number =>
  plan.retention !== undefined
    ? plan.retention
    : (SURENESS.find((s) => s.value === (plan.sureness ?? PLAN_DEFAULTS.sureness))?.recall ?? PLAN_DEFAULTS.retention);
export const maxReviewsOf = (plan: StudyPlan) => plan.maxReviewsPerDay ?? PLAN_DEFAULTS.maxReviewsPerDay;
export const learningStepsOf = (plan: StudyPlan | undefined) => (plan?.learningSteps?.length ? plan.learningSteps : PLAN_DEFAULTS.learningSteps);
export const slipAfterOf = (plan: StudyPlan | undefined) => plan?.slipAfterCards ?? PLAN_DEFAULTS.slipAfterCards;
export const stubbornAfterOf = (plan: StudyPlan) => plan.stubbornAfter ?? PLAN_DEFAULTS.stubbornAfter;
/** Custom sets stubborn cards aside unless told otherwise; the other plans mark them unless Advanced settings says otherwise. */
export const stubbornActionOf = (plan: StudyPlan): 'aside' | 'mark' => plan.stubbornAction ?? (plan.style === 'custom' ? 'aside' : 'mark');
export const sidesApartOf = (plan: StudyPlan) => plan.sidesApart ?? true;
export const tuneOf = (plan: StudyPlan) => plan.tune ?? PLAN_DEFAULTS.tune;

/** Today's cards are paced: a plan that isn't Just practicing and isn't paused. */
export const isPaced = (plan: StudyPlan | undefined): plan is StudyPlan => !!plan && plan.style !== 'practice' && !plan.paused;

/** "Stubborn" or "Set aside" for an item's schedule, or null. */
export function stubbornState(plan: StudyPlan | undefined, srs: Srs): 'aside' | 'mark' | null {
  if (!plan || plan.style === 'practice' || srs.lapses < stubbornAfterOf(plan)) return null;
  return stubbornActionOf(plan);
}

/* Checking a plan from a file or the server: unknown fields are dropped, numbers clamped. */

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function readPlan(v: unknown): StudyPlan | undefined {
  if (!isObj(v) || !PLAN_STYLES.includes(v.style as PlanStyle)) return undefined;
  const plan: StudyPlan = {
    style: v.style as PlanStyle,
    newPerDay: num(v.newPerDay) ? clamp(Math.round(v.newPerDay), 0, LIMITS.newPerDay) : PLAN_DEFAULTS.newPerDay,
  };
  if (SURENESS.some((s) => s.value === v.sureness)) plan.sureness = v.sureness as Sureness;
  if (num(v.retention)) plan.retention = clamp(v.retention, ...LIMITS.retention);
  if (num(v.maxReviewsPerDay)) plan.maxReviewsPerDay = clamp(Math.round(v.maxReviewsPerDay), 0, LIMITS.maxReviewsPerDay);
  if (Array.isArray(v.learningSteps)) {
    const steps = v.learningSteps.filter(num).map((m) => clamp(Math.round(m), 1, LIMITS.learningStep)).slice(0, LIMITS.learningSteps);
    if (steps.length) plan.learningSteps = steps;
  }
  if (num(v.slipAfterCards)) plan.slipAfterCards = clamp(Math.round(v.slipAfterCards), 0, LIMITS.slipAfterCards);
  if (num(v.stubbornAfter)) plan.stubbornAfter = clamp(Math.round(v.stubbornAfter), 1, LIMITS.stubbornAfter);
  if (v.stubbornAction === 'aside' || v.stubbornAction === 'mark') plan.stubbornAction = v.stubbornAction;
  if (v.maxIntervalDays === null) plan.maxIntervalDays = null;
  else if (num(v.maxIntervalDays)) plan.maxIntervalDays = clamp(Math.round(v.maxIntervalDays), 1, LIMITS.maxIntervalDays);
  if (typeof v.sidesApart === 'boolean') plan.sidesApart = v.sidesApart;
  if (num(v.tune)) plan.tune = clamp(v.tune, ...LIMITS.tune);
  if (typeof v.examDate === 'string' && DAY_RE.test(v.examDate)) plan.examDate = v.examDate;
  for (const flag of ['paused', 'offered50', 'examPassedSeen'] as const) if (v[flag] === true) plan[flag] = true;
  const from = v.catchUpFrom;
  if (isObj(from) && typeof from.day === 'string' && DAY_RE.test(from.day) && num(from.pile)) {
    plan.catchUpFrom = { day: from.day, pile: clamp(Math.round(from.pile), 0, LIMITS.catchUpPile) };
  }
  return plan;
}

/* Intervals */

/** The FSRS forgetting curve's spacing for recall R, relative to 90%: 1 at 0.9, longer below, shorter above. */
export const recallFactor = (recall: number) => (recall ** -2 - 1) / (0.9 ** -2 - 1);

/** Days until the next review after "understood well" lands an item on `box`, under a plan. */
export function planIntervalDays(plan: StudyPlan, box: number, today: DayKey): number {
  const base = INTERVALS[Math.min(Math.max(box, 0), TOP_BOX)];
  if (base === 0) return 0;
  let days = Math.max(1, Math.round(base * recallFactor(recallOf(plan)) * tuneOf(plan)));
  if (plan.maxIntervalDays) days = Math.min(days, plan.maxIntervalDays);
  if (plan.style === 'exam' && plan.examDate) {
    const left = daysBetween(today, plan.examDate);
    // Back no later than the day before the exam.
    if (left > 0) days = Math.min(days, Math.max(1, left - 1));
  }
  return days;
}

/** schedule() with the plan's spacing for "understood well". Without a plan, exactly schedule(). */
export function planSchedule(srs: Srs, grade: Grade, today: DayKey, now: number, plan: StudyPlan | undefined): Srs {
  const next = schedule(srs, grade, today, now);
  if (!plan || grade !== 1) return next;
  return { ...next, due: addDays(today, planIntervalDays(plan, next.box, today)) };
}

/** Days until the item comes back if rated "understood well" now. */
export function nextIntervalUnder(plan: StudyPlan | undefined, srs: Srs, today: DayKey): number {
  const box = Math.min(srs.box + 1, TOP_BOX);
  return plan ? planIntervalDays(plan, box, today) : INTERVALS[box];
}

/* Deck trees */

/** The top-level deck a deck belongs to (itself when top-level). */
export function rootDeck(data: AppData, deckId: Id): Deck | undefined {
  const deck = data.decks.find((d) => d.id === deckId);
  return deck && (parentOf(data, deck) ?? deck);
}

export const planFor = (data: AppData, deckId: Id): StudyPlan | undefined => rootDeck(data, deckId)?.plan;

/** New items a day for Exam prep: spread over the days before the last week, or all of them in the last week. */
export function examNewPerDay(newLeft: number, today: DayKey, examDate: DayKey | undefined): number {
  if (!examDate) return newLeft;
  const spread = daysBetween(today, examDate) - 7;
  return spread <= 0 ? newLeft : Math.ceil(newLeft / spread);
}

/** The plan's new items for a day with `newLeft` still unmet at the start of it. */
export function newForDay(plan: StudyPlan, newLeft: number, day: DayKey): number {
  if (plan.paused || plan.style === 'practice') return 0;
  const perDay = plan.style === 'exam' ? examNewPerDay(newLeft, day, plan.examDate) : plan.newPerDay;
  return Math.max(0, Math.min(perDay, newLeft));
}

export interface TreeToday {
  plan: StudyPlan | undefined;
  /** Today's items: reviews (most overdue first), then new ones in the order they were written. */
  queue: Item[];
  newCount: number;
  reviewCount: number;
  /** New items not met yet, counting the ones met today (the day's starting pile). */
  newLeft: number;
  /** New items a day under the plan, for today. */
  newPerDay: number;
  /** Set when a missed-days pile is spread out: today's share of the waiting reviews. */
  catchUp: { today: number; waiting: number } | null;
  /** The whole day's load under the plan (items already answered today included), so it holds steady through the day. */
  dayLoad: number;
  /** Every item in the tree. */
  total: number;
}

const byDue = (a: Item, b: Item) => a.srs.due.localeCompare(b.srs.due) || a.card.createdAt - b.card.createdAt;
const byWritten = (a: Item, b: Item) => a.card.createdAt - b.card.createdAt;

function treeItems(data: AppData, rootId: Id): { family: Set<Id>; items: Item[] } {
  const family = deckFamilyIds(data, rootId);
  return { family, items: data.cards.filter((c) => family.has(c.deckId)).flatMap(itemsOf) };
}

const isStudy = (r: Review) => r.mode === 'study';

/** A stored catch-up pile still counts on its first day, and on days 2 and 3 only if the day before was studied. */
const chainHolds = (day: number, studiedYesterday: boolean) => day === 0 || (day >= 1 && day <= 2 && studiedYesterday);

/**
 * Today's cards for one top-level deck and its sub decks. A paced plan caps new items per day (not
 * per session: items met today count) and reviews per day, keeps one item per card a day, leaves
 * set-aside items out, and spreads a missed-days pile. Just practicing offers every item.
 * Without a plan: due reviews and the first NEW_PER_SESSION new items, as before plans.
 */
export function treeToday(data: AppData, rootId: Id, today: DayKey): TreeToday {
  const plan = data.decks.find((d) => d.id === rootId)?.plan;
  const { family, items } = treeItems(data, rootId);
  const empty = { plan, newLeft: 0, newPerDay: 0, catchUp: null, total: items.length };

  if (!plan) {
    const reviews = items.filter((i) => i.srs.reps > 0 && i.srs.due <= today).sort((a, b) => a.srs.due.localeCompare(b.srs.due));
    const fresh = items.filter((i) => i.srs.reps === 0 && i.srs.due <= today).sort(byWritten).slice(0, NEW_PER_SESSION);
    return { ...empty, queue: [...reviews, ...fresh], newCount: fresh.length, reviewCount: reviews.length, newLeft: items.filter((i) => i.srs.reps === 0).length, newPerDay: NEW_PER_SESSION, dayLoad: reviews.length + fresh.length };
  }
  if (plan.style === 'practice') {
    const queue = [...items].sort(byDue);
    const fresh = items.filter((i) => i.srs.reps === 0).length;
    return { ...empty, queue, newCount: fresh, reviewCount: items.length - fresh, newLeft: fresh, dayLoad: items.length };
  }
  if (plan.paused) return { ...empty, queue: [], newCount: 0, reviewCount: 0, dayLoad: 0 };

  const answeredToday = data.reviews.filter((r) => isStudy(r) && r.day === today && family.has(r.deckId));
  const answeredKeys = new Set(answeredToday.map((r) => itemKey(r.cardId, r.variant ?? '')));
  const touchedCards = new Set(answeredToday.map((r) => r.cardId));
  const metToday = items.filter((i) => i.srs.introduced === today);
  const metTodayKeys = new Set(metToday.map((i) => i.key));
  const reviewsDone = [...answeredKeys].filter((k) => !metTodayKeys.has(k)).length;

  const aside = stubbornActionOf(plan) === 'aside';
  const pool = aside ? items.filter((i) => i.srs.lapses < stubbornAfterOf(plan)) : items;
  const fresh = pool.filter((i) => i.srs.reps === 0).sort(byWritten);
  const due = pool.filter((i) => i.srs.reps > 0 && i.srs.due <= today).sort(byDue);

  const newLeft = fresh.length + metToday.length;
  const newPerDay = plan.style === 'exam' ? examNewPerDay(newLeft, today, plan.examDate) : plan.newPerDay;
  const newQuota = Math.max(0, newPerDay - metToday.length);

  const yesterday = addDays(today, -1);
  const studiedYesterday = data.reviews.some((r) => isStudy(r) && r.day === yesterday && family.has(r.deckId));
  const overdue = due.filter((i) => i.srs.due < today).length;
  const waiting = due.length + reviewsDone;
  // Day 1 and 2 of a pile each take about a third of it, day 3 the rest. Studying on day 1 stores the
  // pile (catchUpStart), since from day 2 on "nothing studied yesterday" no longer holds. A skipped day
  // breaks the chain, and the fresh rule below may start a new one.
  const from = plan.catchUpFrom;
  const day = from ? daysBetween(from.day, today) : -1;
  const share = (pile: number) => Math.min(waiting, day === 2 ? waiting : Math.ceil(pile / 3));
  const catchUp =
    from && chainHolds(day, studiedYesterday)
      ? { today: share(from.pile), waiting }
      : !studiedYesterday && overdue + reviewsDone >= CATCH_UP_AT
        ? { today: Math.ceil(waiting / 3), waiting }
        : null;
  const reviewQuota = Math.max(0, Math.min(maxReviewsOf(plan), catchUp ? catchUp.today : Infinity) - reviewsDone);

  const apart = sidesApartOf(plan);
  const picked = new Set<Id>();
  const allowed = (i: Item) => !apart || ((!touchedCards.has(i.card.id) || answeredKeys.has(i.key)) && !picked.has(i.card.id));
  const take = (from: Item[], quota: number): Item[] => {
    const out: Item[] = [];
    for (const i of from) {
      if (out.length >= quota) break;
      if (!allowed(i)) continue;
      picked.add(i.card.id);
      out.push(i);
    }
    return out;
  };
  const reviews = take(due, reviewQuota);
  const met = take(fresh, newQuota);
  const dayLoad = metToday.length + met.length + reviewsDone + reviews.length;
  return { plan, queue: [...reviews, ...met], newCount: met.length, reviewCount: reviews.length, newLeft, newPerDay, catchUp, dayLoad, total: items.length };
}

/** The pile to store on the tree's plan when a catch-up starts today, or null (none, or one already running). */
export function catchUpStart(data: AppData, rootId: Id, today: DayKey): StudyPlan['catchUpFrom'] | null {
  const plan = data.decks.find((d) => d.id === rootId)?.plan;
  if (!isPaced(plan)) return null;
  const from = plan.catchUpFrom;
  if (from) {
    const family = deckFamilyIds(data, rootId);
    const yesterday = addDays(today, -1);
    const studiedYesterday = data.reviews.some((r) => isStudy(r) && r.day === yesterday && family.has(r.deckId));
    if (chainHolds(daysBetween(from.day, today), studiedYesterday)) return null;
  }
  const t = treeToday(data, rootId, today);
  return t.catchUp ? { day: today, pile: t.catchUp.waiting } : null;
}

/** The deck route and /study: today's queue. Trees without a plan share one NEW_PER_SESSION, as before plans. */
export function studyQueue(data: AppData, deckId: Id | undefined, today: DayKey, ahead: boolean): string[] {
  const roots = deckId ? [rootDeck(data, deckId)].filter((d): d is Deck => !!d) : data.decks.filter((d) => !parentOf(data, d));
  const planned = new Set(roots.filter((d) => d.plan).map((d) => d.id));
  const family = deckId ? deckFamilyIds(data, deckId) : null;
  // A sub deck page studies just that sub deck, under its parent's plan.
  const inScope = (deckOf: Id) => !family || family.has(deckOf);

  const plannedTrees = new Set<Id>();
  for (const id of planned) for (const d of deckFamilyIds(data, id)) plannedTrees.add(d);
  const planless = data.cards.filter((c) => inScope(c.deckId) && !plannedTrees.has(c.deckId)).flatMap(itemsOf);

  let base: Item[];
  if (ahead) base = planless.sort(byDue);
  else {
    const reviews = planless.filter((i) => i.srs.reps > 0 && i.srs.due <= today).sort((a, b) => a.srs.due.localeCompare(b.srs.due));
    const fresh = planless.filter((i) => i.srs.reps === 0 && i.srs.due <= today).sort(byWritten).slice(0, NEW_PER_SESSION);
    base = [...reviews, ...fresh];
  }
  if (!planned.size) return base.map((i) => i.key);

  const reviews: Item[] = [];
  const fresh: Item[] = [];
  for (const id of planned) {
    const t = treeToday(data, id, today);
    // Study ahead never runs past a paced plan; Just practicing offers every item anyway.
    if (ahead && t.plan?.style !== 'practice') continue;
    for (const i of t.queue) if (inScope(i.card.deckId)) (i.srs.reps > 0 || t.plan?.style === 'practice' ? reviews : fresh).push(i);
  }
  if (ahead) return [...base, ...reviews].map((i) => i.key);
  const baseReviews = base.filter((i) => i.srs.reps > 0);
  const baseFresh = base.filter((i) => i.srs.reps === 0);
  return [...baseReviews, ...reviews, ...baseFresh, ...fresh].map((i) => i.key);
}

/** Practice: every item in scope, due first, then the rest by due date. */
export function practiceQueue(data: AppData, deckId: Id | undefined): string[] {
  const family = deckId ? deckFamilyIds(data, deckId) : null;
  return data.cards
    .filter((c) => !family || family.has(c.deckId))
    .flatMap(itemsOf)
    .sort(byDue)
    .map((i) => i.key);
}

/* Numbers for the screens */

/** About 45 seconds a card, never under a minute. */
export const minutesFor = (cards: number) => Math.max(1, Math.round((cards * SECONDS_PER_CARD) / 60));

/** The day the last new item is met at `perDay` a day, starting today. null when nothing is left or nothing comes in. */
export function finishDay(today: DayKey, newLeft: number, perDay: number): DayKey | null {
  if (newLeft <= 0 || perDay <= 0) return null;
  return addDays(today, Math.ceil(newLeft / perDay) - 1);
}

const MONTH_DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const MONTH_DAY_YEAR = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** "Feb 3": the year only when the day is more than 300 days away either way (as on the canvas). */
export const formatPlanDay = (day: DayKey, today: DayKey) =>
  (Math.abs(daysBetween(today, day)) <= 300 ? MONTH_DAY : MONTH_DAY_YEAR).format(parseDay(day));
const WEEKDAY_DATE = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
/** "Sat, Mar 20, 2027", the date field's text. */
export const formatPickedDay = (day: DayKey) => WEEKDAY_DATE.format(parseDay(day));

/** The chip under a deck's name: "Steady learning · 20 new a day". */
export function planLabel(plan: StudyPlan, today: DayKey): string {
  const name = PLAN_NAME[plan.style];
  if (plan.style === 'practice') return name;
  if (plan.style === 'exam') return plan.examDate ? `${name} · ${formatPlanDay(plan.examDate, today)}` : name;
  return `${name} · ${plan.newPerDay} new a day`;
}

export const examPassed = (plan: StudyPlan | undefined, today: DayKey) =>
  plan?.style === 'exam' && !!plan.examDate && plan.examDate < today;

export interface ForecastDay {
  day: DayKey;
  reviews: number;
  fresh: number;
}

/** The next `days` days across every top-level deck: reviews due that day plus the plan's new items. Today matches today's cards. */
export function forecast(data: AppData, today: DayKey, days = 7): ForecastDay[] {
  const out: ForecastDay[] = Array.from({ length: days }, (_, k) => ({ day: addDays(today, k), reviews: 0, fresh: 0 }));
  for (const root of data.decks.filter((d) => !parentOf(data, d))) {
    const t = treeToday(data, root.id, today);
    out[0].reviews += t.reviewCount;
    out[0].fresh += t.newCount;
    if (t.plan?.paused) continue;
    const { items } = treeItems(data, root.id);
    for (const i of items) {
      if (i.srs.reps === 0 || i.srs.due <= today) continue;
      const k = daysBetween(today, i.srs.due);
      if (k < days) out[k].reviews++;
    }
    if (!isPaced(t.plan)) continue;
    // Today meets up to newPerDay of the day's starting pile; later days take from what's left.
    let left = Math.max(0, t.newLeft - t.newPerDay);
    for (let k = 1; k < days; k++) {
      const n = newForDay(t.plan, left, out[k].day);
      out[k].fresh += n;
      left -= n;
    }
  }
  return out;
}

/** Tomorrow's load for one tree, for the end screen. */
export function tomorrowFor(data: AppData, rootId: Id, today: DayKey): { fresh: number; reviews: number } {
  const tomorrow = addDays(today, 1);
  const t = treeToday(data, rootId, tomorrow);
  return { fresh: t.newCount, reviews: t.reviewCount };
}

/* Tune to my answers */

export type TuneResult = { kind: 'needs'; more: number } | { kind: 'tuned'; rate: number; tune: number; direction: 'longer' | 'shorter' | 'same' };

/**
 * Looks at the tree's study answers from the last 60 days, skipping each item's first answer ever and
 * repeat answers on one day, and nudges the spacing: longer when recall beats the target, shorter when it falls short.
 */
export function tunePlan(data: AppData, rootId: Id, plan: StudyPlan, today: DayKey): TuneResult {
  const family = deckFamilyIds(data, rootId);
  const since = addDays(today, -60);
  const seen = new Set<string>();
  const seenDay = new Set<string>();
  let count = 0;
  let good = 0;
  const reviews = data.reviews.filter((r) => isStudy(r) && family.has(r.deckId)).sort((a, b) => a.ts - b.ts);
  for (const r of reviews) {
    const key = itemKey(r.cardId, r.variant ?? '');
    if (!seen.has(key)) {
      seen.add(key);
      seenDay.add(`${key}@${r.day}`);
      continue;
    }
    if (seenDay.has(`${key}@${r.day}`)) continue;
    seenDay.add(`${key}@${r.day}`);
    if (r.day < since || r.day > today) continue;
    count++;
    if (r.grade !== undefined ? r.grade === 1 : r.correct) good++;
  }
  if (count < TUNE_NEEDS) return { kind: 'needs', more: TUNE_NEEDS - count };
  const rate = good / count;
  const target = recallOf(plan);
  const direction = rate > target ? 'longer' : rate < target ? 'shorter' : 'same';
  const factor = direction === 'longer' ? 1.15 : direction === 'shorter' ? 0.85 : 1;
  return { kind: 'tuned', rate, direction, tune: clamp(tuneOf(plan) * factor, ...LIMITS.tune) };
}

/* Learning steps text: "5m", "1m 10m", "1h". */

export function formatSteps(steps: number[]): string {
  return steps.map((m) => (m % 60 === 0 && m >= 60 ? `${m / 60}h` : `${m}m`)).join(' ');
}

/** null when the text isn't a list like "1m 10m" (minutes, or h for hours, each 1 minute to 1 day). */
export function parseSteps(text: string): number[] | null {
  const parts = text.trim().split(/[\s,]+/).filter(Boolean);
  if (!parts.length || parts.length > LIMITS.learningSteps) return null;
  const out: number[] = [];
  for (const p of parts) {
    const m = /^(\d+(?:\.\d+)?)\s*(m|min|h)?$/i.exec(p);
    if (!m) return null;
    const minutes = Math.round(Number(m[1]) * (m[2]?.toLowerCase() === 'h' ? 60 : 1));
    if (minutes < 1 || minutes > LIMITS.learningStep) return null;
    out.push(minutes);
  }
  return out;
}
