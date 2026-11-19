import { describe, expect, it } from 'vitest';
import { schedule } from './srs';
import type { Grade, Srs } from './types';

// Values captured from schedule() before the data layer moved to IndexedDB.
const DAY = '2026-03-10';
const cases: [Srs, Grade, Srs][] = [
  [{ box: 2, due: DAY, reps: 4, lapses: 1, lastReviewed: 1000 }, 1, { box: 3, due: '2026-03-17', reps: 5, lapses: 1, lastReviewed: 5000 }],
  [{ box: 2, due: DAY, reps: 4, lapses: 1, lastReviewed: 1000 }, 2, { box: 2, due: DAY, reps: 5, lapses: 1, lastReviewed: 5000 }],
  [{ box: 2, due: DAY, reps: 4, lapses: 1, lastReviewed: 1000 }, 3, { box: 0, due: DAY, reps: 5, lapses: 2, lastReviewed: 5000 }],
  [{ box: 0, due: DAY, reps: 0, lapses: 0, lastReviewed: null }, 1, { box: 1, due: '2026-03-11', reps: 1, lapses: 0, lastReviewed: 5000 }],
  [{ box: 0, due: DAY, reps: 0, lapses: 0, lastReviewed: null }, 2, { box: 0, due: DAY, reps: 1, lapses: 0, lastReviewed: 5000 }],
  [{ box: 0, due: DAY, reps: 0, lapses: 0, lastReviewed: null }, 3, { box: 0, due: DAY, reps: 1, lapses: 0, lastReviewed: 5000 }],
  [{ box: 6, due: DAY, reps: 9, lapses: 2, lastReviewed: 1000 }, 1, { box: 6, due: '2026-05-29', reps: 10, lapses: 2, lastReviewed: 5000 }],
  [{ box: 6, due: DAY, reps: 9, lapses: 2, lastReviewed: 1000 }, 2, { box: 6, due: DAY, reps: 10, lapses: 2, lastReviewed: 5000 }],
  [{ box: 6, due: DAY, reps: 9, lapses: 2, lastReviewed: 1000 }, 3, { box: 0, due: DAY, reps: 10, lapses: 3, lastReviewed: 5000 }],
];

describe('schedule', () => {
  it.each(cases)('box %#: grade gives the same schedule as before', (srs, grade, expected) => {
    expect(schedule(srs, grade, DAY, 5000)).toEqual(expected);
  });
});
