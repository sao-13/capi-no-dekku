import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type TitleModule = typeof import('./documentTitle');

describe('documentTitle', () => {
  let doc: { title: string };
  let mod: TitleModule;

  beforeEach(async () => {
    doc = { title: '' };
    vi.stubGlobal('document', doc);
    vi.resetModules();
    mod = await import('./documentTitle');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('builds page titles with an en dash', () => {
    expect(mod.pageTitle()).toBe('Capi’s Deck');
    expect(mod.pageTitle('My decks')).toBe('My decks – Capi’s Deck');
  });

  it('applies the route title', () => {
    mod.setRouteTitle(mod.pageTitle('Progress'));
    expect(doc.title).toBe('Progress – Capi’s Deck');
  });

  it('lets the timer title win while it is set', () => {
    mod.setRouteTitle(mod.pageTitle('Progress'));
    mod.setTimerTitle('24:59 focus – Capi’s Deck');
    expect(doc.title).toBe('24:59 focus – Capi’s Deck');
    mod.setRouteTitle(mod.pageTitle('My decks'));
    expect(doc.title).toBe('24:59 focus – Capi’s Deck');
  });

  it('restores the route title when the timer clears', () => {
    mod.setRouteTitle(mod.pageTitle('Friends'));
    mod.setTimerTitle('Time for a break – Capi’s Deck');
    mod.setTimerTitle(null);
    expect(doc.title).toBe('Friends – Capi’s Deck');
  });

  it('does nothing without a document', async () => {
    vi.unstubAllGlobals();
    vi.resetModules();
    const fresh: TitleModule = await import('./documentTitle');
    expect(() => fresh.setRouteTitle('x')).not.toThrow();
  });
});
