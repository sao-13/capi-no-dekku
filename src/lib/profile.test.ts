import { describe, expect, it, vi } from 'vitest';

async function freshProfile() {
  vi.resetModules();
  return import('./profile');
}

describe('guest profile', () => {
  it('starts without a name and shows "cutiepatootie"', async () => {
    const p = await freshProfile();
    expect(p.getProfile()).toEqual({ displayName: '' });
    expect(p.shownName()).toBe('cutiepatootie');
  });

  it('shows "cutiepatootie" when the saved name is the server default "Learner"', async () => {
    localStorage.setItem('margin:profile', JSON.stringify({ displayName: 'Learner' }));
    const p = await freshProfile();
    expect(p.shownName()).toBe('cutiepatootie');
    localStorage.removeItem('margin:profile');
  });

  it('trims the name and keeps it across a reload', async () => {
    const p = await freshProfile();
    expect(p.setDisplayName('  Ana Cruz  ')).toEqual({ ok: true });
    expect(p.getProfile().displayName).toBe('Ana Cruz');
    expect(p.shownName()).toBe('Ana Cruz');
    expect(JSON.parse(localStorage.getItem(p.PROFILE_KEY)!)).toEqual({ displayName: 'Ana Cruz' });

    const again = await freshProfile();
    expect(again.getProfile().displayName).toBe('Ana Cruz');
  });

  it('takes 1 to 40 characters and no control characters', async () => {
    const p = await freshProfile();
    const length = { ok: false, message: 'Use 1 to 40 characters.' };
    expect(p.setDisplayName('')).toEqual(length);
    expect(p.setDisplayName('    ')).toEqual(length);
    expect(p.setDisplayName('x'.repeat(41))).toEqual(length);
    expect(p.setDisplayName('x'.repeat(40))).toEqual({ ok: true });
    // Characters, not UTF-16 units.
    expect(p.setDisplayName('カピ'.repeat(20))).toEqual({ ok: true });
    expect(p.setDisplayName('a\u0007b')).toEqual({ ok: false, message: 'Use letters, numbers and spaces only.' });
    expect(p.setDisplayName('tab\there')).toEqual({ ok: false, message: 'Use letters, numbers and spaces only.' });
    expect(p.getProfile().displayName).toBe('カピ'.repeat(20));
  });

  it('tolerates bad stored data', async () => {
    localStorage.setItem('margin:profile', '{not json');
    expect((await freshProfile()).getProfile()).toEqual({ displayName: '' });
    localStorage.setItem('margin:profile', JSON.stringify({ displayName: 42 }));
    const p = await freshProfile();
    expect(p.getProfile()).toEqual({ displayName: '' });
    expect(p.shownName()).toBe('cutiepatootie');
  });

  it('keeps the same snapshot until the name changes (useSyncExternalStore)', async () => {
    const p = await freshProfile();
    p.setDisplayName('Bea');
    const before = p.getProfile();
    p.setDisplayName(' Bea ');
    expect(p.getProfile()).toBe(before);
    p.setDisplayName('Cy');
    expect(p.getProfile()).not.toBe(before);
  });
});
