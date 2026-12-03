import { describe, expect, it } from 'vitest';
import middleware, { config, isPreviewBot, pickImage, rewriteHtml, SHARE_IMAGES } from '../../middleware';
import { freshLink } from './social';
import html from '../../index.html?raw';

const files = Object.keys(import.meta.glob('../../public/{og.png,og-options/*.png}'));

describe('share preview pictures', () => {
  it('has a file for every picture', () => {
    for (const { path } of SHARE_IMAGES) expect(files).toContain(`../../public${path}`);
  });

  it('gives the same link the same picture, and reaches every picture', () => {
    expect(pickImage('abc123')).toBe(pickImage('abc123'));
    const seen = new Set(Array.from({ length: 200 }, (_, i) => pickImage(`s${i}`).path));
    expect(seen.size).toBe(SHARE_IMAGES.length);
  });

  it('picks at random without an s', () => {
    expect(pickImage(null, () => 0)).toBe(SHARE_IMAGES[0]);
    expect(pickImage(null, () => 0.999)).toBe(SHARE_IMAGES[SHARE_IMAGES.length - 1]);
  });

  it('puts a full image address and its own description in the page', () => {
    const out = rewriteHtml(html, 'https://example.com', SHARE_IMAGES[2]);
    expect(out).toContain('property="og:image" content="https://example.com/og-options/og-4.png"');
    expect(out).toContain(`property="og:image:alt" content="${SHARE_IMAGES[2].alt}"`);
    expect(out).toContain('property="og:image:width" content="1200"');
  });

  it('only steps in for preview bots', async () => {
    expect(isPreviewBot('WhatsApp/2.23')).toBe(true);
    expect(isPreviewBot('facebookexternalhit/1.1 Facebot Twitterbot/1.0')).toBe(true);
    expect(isPreviewBot('Mozilla/5.0 (Windows NT 10.0) Chrome/140 Safari/537.36')).toBe(false);
    expect(await middleware(new Request('https://example.com/', { headers: { 'user-agent': 'Chrome' } }))).toBeUndefined();
  });

  it('skips files, so fetching index.html cannot loop', () => {
    const matcher = new RegExp(`^${config.matcher[0]}$`);
    expect(matcher.test('/')).toBe(true);
    expect(matcher.test('/share/abc')).toBe(true);
    expect(matcher.test('/index.html')).toBe(false);
    expect(matcher.test('/og-options/og-3.png')).toBe(false);
  });

  it('adds a fresh ending to this site’s links only', () => {
    const origin = 'https://example.com';
    expect(freshLink(`${origin}/share/abc`, origin)).toMatch(/\/share\/abc\?s=[a-z0-9]+$/);
    expect(freshLink(`${origin}/friends?add=XY12`, origin)).toMatch(/\?add=XY12&s=[a-z0-9]+$/);
    expect(freshLink('XY12', origin)).toBe('XY12');
    expect(freshLink('https://other.com/', origin)).toBe('https://other.com/');
  });
});
