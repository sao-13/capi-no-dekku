import { describe, expect, it } from 'vitest';
import { addDays } from './dates';
import { deckFamilyIds } from './deckStats';
import {
  catchUpStart,
  examNewPerDay,
  finishDay,
  formatPickedDay,
  forecast,
  formatSteps,
  minutesFor,
  parseSteps,
  planIntervalDays,
  planSchedule,
  practiceQueue,
  readPlan,
  recallFactor,
  studyQueue,
  tomorrowFor,
  treeToday,
  tunePlan,
} from './plan';
import { INTERVALS, itemsOf, latestGrades, newSrs, schedule } from './srs';
import { totalXp } from './xp';
import type { AppData, Card, CardType, Deck, Grade, Review, Srs, StudyPlan } from './types';

const TODAY = '2026-12-05';

let n = 0;
const id = (prefix: string) => `${prefix}-${++n}`;

function deck(name: string, plan?: StudyPlan, parentId?: string): Deck {
  return { id: id('d'), name, description: '', ...(parentId && { parentId }), ...(plan && { plan }), createdAt: ++n, updatedAt: n, deletedAt: null };
}

function card(deckId: string, srs: Partial<Srs> = {}, type: CardType = 'basic', variantSrs?: Record<string, Srs>): Card {
  const t = ++n;
  return {
    id: id('c'),
    deckId,
    type,
    front: `Q${t}`,
    back: `A${t}`,
    createdAt: t,
    updatedAt: t,
    progressUpdatedAt: t,
    deletedAt: null,
    srs: { ...newSrs(TODAY), ...srs },
    ...(variantSrs && { variantSrs }),
  };
}

const learned = (due: string, extra: Partial<Srs> = {}): Partial<Srs> => ({ box: 2, due, reps: 2, lapses: 0, lastReviewed: 1, ...extra });

function review(c: Card, day: string, grade: Grade, variant = 'fwd', mode: Review['mode'] = 'study'): Review {
  const ts = ++n;
  return { id: id('r'), cardId: c.id, variant, deckId: c.deckId, ts, day, mode, correct: grade === 1, grade, createdAt: ts, updatedAt: ts, deletedAt: null };
}

const data = (decks: Deck[], cards: Card[], reviews: Review[] = []): AppData => ({ version: 1, decks, cards, reviews, quizzes: [] });
const many = (count: number, make: () => Card) => Array.from({ length: count }, make);

const steady = (newPerDay = 10, extra: Partial<StudyPlan> = {}): StudyPlan => ({ style: 'steady', newPerDay, ...extra });

/** The queue builder from before plans (pages/Study.tsx), kept to prove planless decks are unchanged. */
function legacyQueue(d: AppData, deckId: string | undefined, today: string, ahead: boolean): string[] {
  const family = deckId ? deckFamilyIds(d, deckId) : null;
  const items = d.cards.filter((c) => !family || family.has(c.deckId)).flatMap(itemsOf);
  if (ahead) return items.sort((a, b) => a.srs.due.localeCompare(b.srs.due) || a.card.createdAt - b.card.createdAt).map((i) => i.key);
  const due = items.filter((i) => i.srs.due <= today);
  const reviews = due.filter((i) => i.srs.reps > 0).sort((a, b) => a.srs.due.localeCompare(b.srs.due));
  const fresh = due
    .filter((i) => i.srs.reps === 0)
    .sort((a, b) => a.card.createdAt - b.card.createdAt)
    .slice(0, 20);
  return [...reviews, ...fresh].map((i) => i.key);
}

describe('decks without a plan', () => {
  it('get exactly the queue they got before plans, on a deck, a sub deck, all decks and study ahead', () => {
    const a = deck('A');
    const sub = deck('A sub', undefined, a.id);
    const b = deck('B');
    const cards = [
      ...many(15, () => card(a.id)),
      ...many(12, () => card(b.id)),
      ...many(4, () => card(sub.id, {}, 'reversed')),
      card(a.id, learned(addDays(TODAY, -3))),
      card(b.id, learned(addDays(TODAY, -1))),
      card(sub.id, learned(TODAY)),
      card(b.id, learned(addDays(TODAY, 4))),
    ];
    const d = data([a, sub, b], cards);
    for (const deckId of [a.id, sub.id, b.id, undefined]) {
      for (const ahead of [false, true]) expect(studyQueue(d, deckId, TODAY, ahead)).toEqual(legacyQueue(d, deckId, TODAY, ahead));
    }
    expect(treeToday(d, a.id, TODAY).queue.map((i) => i.key)).toEqual(legacyQueue(d, a.id, TODAY, false));
  });

  it('keep the plain Leitner intervals', () => {
    const srs = newSrs(TODAY);
    expect(planSchedule(srs, 1, TODAY, 5, undefined)).toEqual(schedule(srs, 1, TODAY, 5));
  });
});

describe('new cards a day', () => {
  it('caps new items per day, counting the ones met today, so another session gets no fresh batch', () => {
    const d1 = deck('Vocab', steady(10));
    const fresh = many(30, () => card(d1.id));
    const t = treeToday(data([d1], fresh), d1.id, TODAY);
    expect(t.newCount).toBe(10);
    expect(t.reviewCount).toBe(0);
    expect(t.queue.map((i) => i.card.id)).toEqual(fresh.slice(0, 10).map((c) => c.id));

    // Four met today and rated well (due later), so six are left today.
    const metCards = fresh.slice(0, 4).map((c) => ({ ...c, srs: { ...learned(addDays(TODAY, 1)), introduced: TODAY } as Srs }));
    const after = data([d1], [...metCards, ...fresh.slice(4)], metCards.map((c) => review(c, TODAY, 1)));
    expect(treeToday(after, d1.id, TODAY).newCount).toBe(6);
    // Tomorrow a new batch of ten.
    expect(treeToday(after, d1.id, addDays(TODAY, 1)).newCount).toBe(10);
  });

  it('the deck route queue is the plan window count', () => {
    const d1 = deck('Vocab', steady(20));
    const d = data([d1], [...many(40, () => card(d1.id)), ...many(5, () => card(d1.id, learned(TODAY)))]);
    const t = treeToday(d, d1.id, TODAY);
    expect(studyQueue(d, d1.id, TODAY, false)).toHaveLength(t.newCount + t.reviewCount);
    expect(t.newCount + t.reviewCount).toBe(25);
  });

  it('applies each tree its own cap on the all-decks route; planless trees share 20 a session', () => {
    const planned = deck('Planned', steady(10));
    const plain = deck('Plain');
    const plain2 = deck('Plain 2');
    const d = data([planned, plain, plain2], [...many(30, () => card(planned.id)), ...many(15, () => card(plain.id)), ...many(15, () => card(plain2.id))]);
    const keys = studyQueue(d, undefined, TODAY, false);
    const deckOf = new Map(d.cards.map((c) => [c.id, c.deckId]));
    const count = (deckId: string) => keys.filter((k) => deckOf.get(k.split('|')[0]) === deckId).length;
    expect(count(planned.id)).toBe(10);
    expect(count(plain.id) + count(plain2.id)).toBe(20);
  });

  it('caps reviews per day, counting reviews already answered today', () => {
    const d1 = deck('Big', steady(0, { maxReviewsPerDay: 5 }));
    const due = many(12, () => card(d1.id, learned(TODAY)));
    expect(treeToday(data([d1], due), d1.id, TODAY).reviewCount).toBe(5);
    const done = due.slice(0, 3).map((c) => ({ ...c, srs: learned(addDays(TODAY, 3)) as Srs }));
    const d = data([d1], [...done, ...due.slice(3)], done.map((c) => review(c, TODAY, 1)));
    expect(treeToday(d, d1.id, TODAY).reviewCount).toBe(2);
  });

  it('takes one side of a card a day, and keeps the other side out even in a later session', () => {
    const d1 = deck('Words', steady(10));
    const c = card(d1.id, {}, 'reversed');
    const t = treeToday(data([d1], [c]), d1.id, TODAY);
    expect(t.queue.map((i) => i.variant)).toEqual(['fwd']);

    // Sides on different days off: both.
    const off = deck('Words', steady(10, { sidesApart: false }));
    expect(treeToday(data([off], [{ ...c, deckId: off.id }]), off.id, TODAY).newCount).toBe(2);

    // fwd answered today: rev waits for tomorrow.
    const met: Card = { ...c, srs: { ...learned(addDays(TODAY, 1)), introduced: TODAY } as Srs };
    const later = data([d1], [met], [review(met, TODAY, 1)]);
    expect(treeToday(later, d1.id, TODAY).queue).toHaveLength(0);
    expect(treeToday(later, d1.id, addDays(TODAY, 1)).queue.map((i) => i.variant)).toEqual(['fwd']);
  });

  it('leaves set-aside stubborn items out of a custom plan but only marks them otherwise; practice keeps them', () => {
    const custom = deck('C', { style: 'custom', newPerDay: 10, stubbornAfter: 3 });
    const stubborn = card(custom.id, learned(TODAY, { lapses: 3 }));
    const fine = card(custom.id, learned(TODAY));
    expect(treeToday(data([custom], [stubborn, fine]), custom.id, TODAY).queue.map((i) => i.card.id)).toEqual([fine.id]);
    const marked = { ...custom, plan: { ...custom.plan!, stubbornAction: 'mark' as const } };
    expect(treeToday(data([marked], [stubborn, fine]), custom.id, TODAY).reviewCount).toBe(2);
    expect(practiceQueue(data([custom], [stubborn, fine]), custom.id)).toHaveLength(2);
  });

  it('offers nothing while paused, and every item under Just practicing', () => {
    const paused = deck('P', steady(10, { paused: true }));
    expect(treeToday(data([paused], many(5, () => card(paused.id))), paused.id, TODAY).queue).toHaveLength(0);
    const practice = deck('Q', { style: 'practice', newPerDay: 20 });
    const cards = [...many(60, () => card(practice.id)), card(practice.id, learned(addDays(TODAY, 9)))];
    const t = treeToday(data([practice], cards), practice.id, TODAY);
    expect(t.queue).toHaveLength(61);
    expect(studyQueue(data([practice], cards), practice.id, TODAY, false)).toHaveLength(61);
  });
});

describe('exam prep', () => {
  it('spreads new cards over the days before the last week, recomputed each day', () => {
    expect(examNewPerDay(1200, TODAY, addDays(TODAY, 100))).toBe(13);
    expect(examNewPerDay(100, TODAY, addDays(TODAY, 17))).toBe(10);
    expect(examNewPerDay(100, TODAY, addDays(TODAY, 7))).toBe(100);
    expect(examNewPerDay(100, TODAY, addDays(TODAY, 3))).toBe(100);
    const d1 = deck('Exam', { style: 'exam', newPerDay: 20, examDate: addDays(TODAY, 17) });
    expect(treeToday(data([d1], many(100, () => card(d1.id))), d1.id, TODAY).newCount).toBe(10);
  });

  it('caps intervals so the next review comes no later than the day before the exam', () => {
    const plan: StudyPlan = { style: 'exam', newPerDay: 0, examDate: addDays(TODAY, 5) };
    expect(planIntervalDays(plan, 6, TODAY)).toBe(4);
    expect(planIntervalDays({ ...plan, examDate: addDays(TODAY, 1) }, 6, TODAY)).toBe(1);
    expect(planIntervalDays(plan, 1, TODAY)).toBe(1);
    expect(planSchedule(newSrs(TODAY), 1, TODAY, 1, { ...plan, examDate: addDays(TODAY, 2) }).due).toBe(addDays(TODAY, 1));
  });
});

describe('interval scaling', () => {
  it('is the forgetting curve relative to 90%, times tune, rounded, at least a day, clamped by the longest gap', () => {
    expect(recallFactor(0.9)).toBeCloseTo(1);
    const very: StudyPlan = steady(20, { sureness: 'very' });
    INTERVALS.forEach((days, box) => expect(planIntervalDays(very, box, TODAY)).toBe(days));
    expect(planIntervalDays(steady(20, { sureness: 'pretty' }), 3, TODAY)).toBe(Math.round(7 * recallFactor(0.85)));
    expect(planIntervalDays(steady(20, { sureness: 'super' }), 3, TODAY)).toBe(3);
    expect(planIntervalDays(steady(20, { sureness: 'super' }), 1, TODAY)).toBe(1);
    expect(planIntervalDays({ style: 'custom', newPerDay: 20, retention: 0.97 }, 1, TODAY)).toBe(1);
    expect(planIntervalDays(steady(20, { tune: 2 }), 4, TODAY)).toBe(32);
    expect(planIntervalDays(steady(20, { maxIntervalDays: 30 }), 6, TODAY)).toBe(30);
    expect(planSchedule(newSrs(TODAY), 3, TODAY, 1, very)).toEqual(schedule(newSrs(TODAY), 3, TODAY, 1));
  });
});

describe('catching up', () => {
  it('spreads a pile of 30+ overdue reviews over three days when nothing was studied yesterday', () => {
    const d1 = deck('Vocab', steady(0));
    const due = many(90, () => card(d1.id, learned(addDays(TODAY, -4))));
    const t = treeToday(data([d1], due), d1.id, TODAY);
    expect(t.catchUp).toEqual({ today: 30, waiting: 90 });
    expect(t.reviewCount).toBe(30);

    // Studied yesterday: no catching up.
    const d = data([d1], due, [review(due[0], addDays(TODAY, -1), 1)]);
    expect(treeToday(d, d1.id, TODAY).catchUp).toBeNull();
    // Under 30: no catching up.
    expect(treeToday(data([d1], due.slice(0, 29)), d1.id, TODAY).catchUp).toBeNull();
    // Halfway through today's share it stays "x of y".
    const answered = due.slice(0, 10).map((c) => ({ ...c, srs: learned(addDays(TODAY, 3)) as Srs }));
    const mid = treeToday(data([d1], [...answered, ...due.slice(10)], answered.map((c) => review(c, TODAY, 1))), d1.id, TODAY);
    expect(mid.catchUp).toEqual({ today: 30, waiting: 90 });
    expect(mid.reviewCount).toBe(20);
  });

  it('walks a pile of 100 over days 1, 2 and 3, then stops', () => {
    const day1 = TODAY;
    const day2 = addDays(day1, 1);
    const day3 = addDays(day1, 2);
    const d1 = deck('Vocab', steady(0));
    let cards = many(100, () => card(d1.id, learned(addDays(day1, -4))));
    const reviews: Review[] = [];
    const answer = (ids: Set<string>, day: string) => {
      cards = cards.map((c) => (ids.has(c.id) ? { ...c, srs: learned(addDays(day, 30)) as Srs } : c));
      for (const c of cards) if (ids.has(c.id)) reviews.push(review(c, day, 1));
    };
    const now = () => data([d1], cards, reviews);

    // Day 1: a third, and the first answer stores the pile.
    let t = treeToday(now(), d1.id, day1);
    expect(t.catchUp).toEqual({ today: 34, waiting: 100 });
    expect(catchUpStart(now(), d1.id, day1)).toEqual({ day: day1, pile: 100 });
    d1.plan = { ...d1.plan!, catchUpFrom: { day: day1, pile: 100 } };
    expect(catchUpStart(now(), d1.id, day1)).toBeNull();
    answer(new Set(t.queue.map((i) => i.card.id)), day1);
    expect(treeToday(now(), d1.id, day1).reviewCount).toBe(0);

    // Day 2: studied yesterday, still about a third.
    t = treeToday(now(), d1.id, day2);
    expect(t.catchUp).toEqual({ today: 34, waiting: 66 });
    expect(t.reviewCount).toBe(34);
    expect(catchUpStart(now(), d1.id, day2)).toBeNull();
    answer(new Set(t.queue.map((i) => i.card.id)), day2);

    // Day 3: the rest.
    t = treeToday(now(), d1.id, day3);
    expect(t.catchUp).toEqual({ today: 32, waiting: 32 });
    expect(t.reviewCount).toBe(32);
    answer(new Set(t.queue.map((i) => i.card.id)), day3);

    // Day 4: done, back to normal.
    expect(treeToday(now(), d1.id, addDays(day1, 3)).catchUp).toBeNull();
  });

  it('starts over when a day of the catch-up is skipped', () => {
    const day1 = TODAY;
    const day3 = addDays(day1, 2);
    const d1 = deck('Vocab', steady(0, { catchUpFrom: { day: day1, pile: 90 } }));
    // Day 1: 30 answered; day 2 skipped; 60 still waiting on day 3.
    const done = many(30, () => card(d1.id, learned(addDays(day1, 30))));
    const waiting = many(60, () => card(d1.id, learned(addDays(day1, -4))));
    const d = data([d1], [...done, ...waiting], done.map((c) => review(c, day1, 1)));
    const t = treeToday(d, d1.id, day3);
    expect(t.catchUp).toEqual({ today: 20, waiting: 60 });
    expect(t.reviewCount).toBe(20);
    expect(catchUpStart(d, d1.id, day3)).toEqual({ day: day3, pile: 60 });
  });

  it('keeps the stored pile through readPlan', () => {
    expect(readPlan({ style: 'steady', newPerDay: 10, catchUpFrom: { day: TODAY, pile: 90.4 } })?.catchUpFrom).toEqual({ day: TODAY, pile: 90 });
    expect(readPlan({ style: 'steady', newPerDay: 10, catchUpFrom: { day: 'soon', pile: 9 } })?.catchUpFrom).toBeUndefined();
  });
});

describe('tune to my answers', () => {
  it('needs 50 answers, skipping first answers and same-day repeats, then nudges the spacing', () => {
    const d1 = deck('T', steady(20));
    const cards = many(60, () => card(d1.id));
    const firsts = cards.map((c) => review(c, addDays(TODAY, -20), 1));
    const repeatsSameDay = cards.map((c) => review(c, addDays(TODAY, -20), 1));
    const few = cards.slice(0, 40).map((c) => review(c, addDays(TODAY, -10), 1));
    expect(tunePlan(data([d1], cards, [...firsts, ...repeatsSameDay, ...few]), d1.id, d1.plan!, TODAY)).toEqual({ kind: 'needs', more: 10 });

    const good = cards.map((c) => review(c, addDays(TODAY, -5), 1));
    const high = tunePlan(data([d1], cards, [...firsts, ...good]), d1.id, d1.plan!, TODAY);
    expect(high).toMatchObject({ kind: 'tuned', rate: 1, direction: 'longer', tune: 1.15 });

    const bad = cards.map((c, i) => review(c, addDays(TODAY, -5), i % 2 ? 1 : 3));
    const low = tunePlan(data([d1], cards, [...firsts, ...bad]), d1.id, { ...d1.plan!, tune: 0.55 }, TODAY);
    expect(low).toMatchObject({ kind: 'tuned', direction: 'shorter', tune: 0.5 });

    // Old answers (over 60 days) and practice answers don't count.
    const old = cards.map((c) => review(c, addDays(TODAY, -90), 1));
    const practice = cards.map((c) => review(c, addDays(TODAY, -5), 1, 'fwd', 'practice'));
    expect(tunePlan(data([d1], cards, [...firsts, ...old, ...practice]), d1.id, d1.plan!, TODAY)).toEqual({ kind: 'needs', more: 50 });
  });
});

describe('numbers on screen', () => {
  it('estimates 45 seconds a card, never under a minute', () => {
    expect(minutesFor(20)).toBe(15);
    expect(minutesFor(0)).toBe(1);
    expect(minutesFor(13)).toBe(10);
  });

  it('writes the picked exam day with its weekday', () => {
    expect(formatPickedDay('2027-03-20')).toBe('Sat, Mar 20, 2027');
  });

  it('works out the finish day', () => {
    expect(finishDay(TODAY, 1200, 20)).toBe(addDays(TODAY, 59));
    expect(finishDay(TODAY, 20, 20)).toBe(TODAY);
    expect(finishDay(TODAY, 21, 20)).toBe(addDays(TODAY, 1));
    expect(finishDay(TODAY, 0, 20)).toBeNull();
    expect(finishDay(TODAY, 10, 0)).toBeNull();
  });

  it('forecasts reviews due each day plus the planned new cards', () => {
    const d1 = deck('F', steady(10));
    const cards = [...many(25, () => card(d1.id)), card(d1.id, learned(addDays(TODAY, 2))), card(d1.id, learned(TODAY))];
    const days = forecast(data([d1], cards), TODAY);
    expect(days).toHaveLength(7);
    expect(days[0]).toMatchObject({ day: TODAY, fresh: 10, reviews: 1 });
    expect(days[1]).toMatchObject({ fresh: 10, reviews: 0 });
    expect(days[2]).toMatchObject({ fresh: 5, reviews: 1 });
    expect(days[3]).toMatchObject({ fresh: 0, reviews: 0 });
    expect(tomorrowFor(data([d1], cards), d1.id, TODAY)).toEqual({ fresh: 10, reviews: 1 });
  });

  it('reads and writes learning steps', () => {
    expect(parseSteps('1m 10m')).toEqual([1, 10]);
    expect(parseSteps('5')).toEqual([5]);
    expect(parseSteps('1h, 30m')).toEqual([60, 30]);
    expect(parseSteps('')).toBeNull();
    expect(parseSteps('soon')).toBeNull();
    expect(parseSteps('0m')).toBeNull();
    expect(formatSteps([1, 10, 60])).toBe('1m 10m 1h');
  });
});

describe('readPlan', () => {
  it('keeps known fields, clamps numbers and drops junk', () => {
    expect(readPlan(null)).toBeUndefined();
    expect(readPlan({ style: 'fast' })).toBeUndefined();
    expect(
      readPlan({ style: 'custom', newPerDay: 5000, retention: 0.5, tune: 9, learningSteps: [1, 'x', 10], examDate: 'soon', paused: true, extra: 1 }),
    ).toEqual({ style: 'custom', newPerDay: 999, retention: 0.7, tune: 2, learningSteps: [1, 10], paused: true });
    expect(readPlan({ style: 'steady', newPerDay: 20, maxIntervalDays: null })).toEqual({ style: 'steady', newPerDay: 20, maxIntervalDays: null });
  });
});

describe('practice answers', () => {
  it('count for EXP but never move a card category', () => {
    const d1 = deck('X');
    const c = card(d1.id);
    const practice = review(c, TODAY, 3, 'fwd', 'practice');
    expect(totalXp(data([d1], [c], [practice]))).toBe(3 + 15);
    expect(latestGrades([practice]).size).toBe(0);
  });
});
