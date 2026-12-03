import { describe, expect, it } from 'vitest';
import { cleanAnalyticsUrl } from './analytics';

describe('cleanAnalyticsUrl', () => {
  const token = 'ab'.repeat(32);

  it('hides link tokens, deck ids and every query string', () => {
    expect(cleanAnalyticsUrl(`https://x.app/join/${token}?s=k3x9q`)).toBe('https://x.app/join/[token]');
    expect(cleanAnalyticsUrl(`https://x.app/share/${token}`)).toBe('https://x.app/share/[token]');
    expect(cleanAnalyticsUrl('https://x.app/decks/d-123/study')).toBe('https://x.app/decks/[id]/study');
    expect(cleanAnalyticsUrl('https://x.app/?code=secret')).toBe('https://x.app/');
    expect(cleanAnalyticsUrl(`https://x.app/friends?join=${token}#top`)).toBe('https://x.app/friends');
    expect(cleanAnalyticsUrl('https://x.app/decks')).toBe('https://x.app/decks');
  });
});
