import { describe, expect, it } from 'vitest';
import sql from '../../supabase/migrations/20261119000100_base_profiles.sql?raw';
import { BLOCKED_WORDS, checkName, checkUsername, nameProblem, usernameProblem } from './nameFilter';

const LENGTH = { ok: false, message: 'Use 1 to 40 characters.' };
const CONTROL = { ok: false, message: 'Use letters, numbers and spaces only.' };
const WORD = { ok: false, message: 'Try a different name.' };

describe('names', () => {
  it('blocks every word, in any case and with _ . - * between the letters', () => {
    for (const word of BLOCKED_WORDS) {
      expect(nameProblem(word)).toBe('word');
      expect(nameProblem(`My ${word.toUpperCase()} deck`)).toBe('word');
      const split = [...word].map((ch, i) => (i % 2 ? ch.toUpperCase() : ch)).join('_.-*'[word.length % 4]);
      expect(nameProblem(split)).toBe('word');
    }
    expect(nameProblem('F.u_c-k')).toBe('word');
    expect(nameProblem('s*h*i*t')).toBe('word');
  });

  it('lets innocent names through', () => {
    for (const name of ['Capi', 'カピバラ', 'Study group 3', 'Ana Cruz', '😀'.repeat(40), 'x'.repeat(40)]) {
      expect(nameProblem(name)).toBeNull();
      expect(checkName(name)).toEqual({ ok: true, value: name });
    }
  });

  it('takes 1 to 40 characters after trim, counted as code points', () => {
    expect(checkName('')).toEqual(LENGTH);
    expect(checkName('   ')).toEqual(LENGTH);
    expect(checkName('x'.repeat(41))).toEqual(LENGTH);
    expect(checkName('😀'.repeat(41))).toEqual(LENGTH);
    expect(checkName(`  ${'x'.repeat(40)}  `)).toEqual({ ok: true, value: 'x'.repeat(40) });
    expect(checkName('  Ana  ')).toEqual({ ok: true, value: 'Ana' });
  });

  it('rejects control characters', () => {
    expect(checkName('a\u0007b')).toEqual(CONTROL);
    expect(checkName('tab\there')).toEqual(CONTROL);
    expect(checkName('x\u0085y')).toEqual(CONTROL);
    expect(nameProblem('a\u007fb')).toBe('control');
  });

  it('never echoes the matched word', () => {
    expect(checkName('nazi')).toEqual(WORD);
  });
});

describe('usernames', () => {
  it('needs 3 to 20 of a-z, 0-9 and _ after trim and lowercasing', () => {
    expect(usernameProblem('ab')).toBe('shape');
    expect(usernameProblem('a'.repeat(21))).toBe('shape');
    expect(usernameProblem('ana cruz')).toBe('shape');
    expect(usernameProblem('ana-cruz')).toBe('shape');
    expect(usernameProblem('ñandu')).toBe('shape');
    expect(checkUsername('  Ana_Cruz9 ')).toEqual({ ok: true, value: 'ana_cruz9' });
    expect(checkUsername('ab')).toEqual({ ok: false, message: 'Use 3 to 20 lowercase letters, numbers or underscores.' });
  });

  it('runs the word check too', () => {
    expect(usernameProblem('xx_porn_xx')).toBe('word');
    expect(checkUsername('Hentai_fan')).toEqual({ ok: false, message: 'Try a different username.' });
  });
});

describe('drift guard', () => {
  it('has exactly the words seeded in the SQL, in the same order', () => {
    const insert = /insert into private\.blocked_words \(word\) values([\s\S]*?)on conflict/.exec(sql);
    expect(insert).not.toBeNull();
    const words = [...insert![1].matchAll(/\('([^']+)'\)/g)].map((m) => m[1]);
    expect(words).toHaveLength(17);
    expect([...BLOCKED_WORDS]).toEqual(words);
  });
});
