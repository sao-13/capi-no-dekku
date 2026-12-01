import { beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
});

describe('start here', () => {
  it('remembers that the code was shared, on this device', async () => {
    const first = await import('./startHere');
    expect(first.codeShared()).toBe(false);
    first.markCodeShared();
    expect(first.codeShared()).toBe(true);
    expect(JSON.parse(localStorage.getItem(first.START_HERE_KEY)!)).toEqual({ sharedCode: true });
    vi.resetModules();
    expect((await import('./startHere')).codeShared()).toBe(true);
  });

  it('ignores a broken value', async () => {
    localStorage.setItem('margin:friends:start', '{nope');
    expect((await import('./startHere')).codeShared()).toBe(false);
  });
});
