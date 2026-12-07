import { describe, expect, it } from 'vitest';
import { LANDING, publicPage, PUBLIC_PAGES, SITE_URL, structuredData } from './seo';

describe('search basics', () => {
  it('gives every public page a title and description of search-result length', () => {
    for (const page of PUBLIC_PAGES) {
      expect(page.title.length, page.title).toBeLessThanOrEqual(60);
      expect(page.description.length, page.description).toBeGreaterThanOrEqual(120);
      expect(page.description.length, page.description).toBeLessThanOrEqual(160);
    }
    expect(new Set(PUBLIC_PAGES.map((p) => p.title)).size).toBe(PUBLIC_PAGES.length);
  });

  it('finds a public page by address the way the router matches it', () => {
    expect(publicPage('/welcome')).toBe(LANDING);
    expect(publicPage('/Privacy/')?.path).toBe('/privacy');
    expect(publicPage('/')).toBeUndefined();
    expect(publicPage('/decks')).toBeUndefined();
  });

  it('describes the app without ratings, reviews or a price', () => {
    const json = JSON.stringify(structuredData());
    expect(json).not.toMatch(/aggregateRating|review|ratingValue/i);
    const app = structuredData()['@graph'].find((node) => node['@type'] === 'WebApplication');
    expect(app).toMatchObject({ applicationCategory: 'EducationalApplication', offers: { price: '0' }, url: `${SITE_URL}/welcome` });
    expect(SITE_URL).toMatch(/^https:\/\/[^/]+$/);
  });
});
