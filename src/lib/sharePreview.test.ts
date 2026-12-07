import { describe, expect, it } from 'vitest';
import middleware, { BLOCKED_WORDS, config, deckNameFromLink, isPreviewBot, pageFile, pickImage, PRERENDERED, rewriteHtml, SHARE_IMAGES } from '../../middleware';
import { PUBLIC_PAGES } from './seo';
import { BLOCKED_WORDS as NAME_BLOCKED, shareNameHint } from './nameFilter';
import { freshLink, shareLink } from './social';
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

  it('shows a shared deck’s name from the link, checked and escaped', () => {
    const token = 'a'.repeat(64);
    const link = (d: string, path = `/share/${token}`) => new URL(`https://example.com${path}?d=${encodeURIComponent(d)}&s=x1`);
    expect(deckNameFromLink(link('  Biology 101 '))).toBe('Biology 101');
    expect(deckNameFromLink(link('Biology', '/decks/abc'))).toBeNull();
    expect(deckNameFromLink(link('Biology', '/share/abc'))).toBeNull();
    expect(deckNameFromLink(link('   '))).toBeNull();
    expect(deckNameFromLink(link('sh.it happens'))).toBeNull();
    expect(deckNameFromLink(link('a\u0007b'))).toBeNull();
    expect(deckNameFromLink(link('x'.repeat(50)))).toBe('x'.repeat(40));

    const out = rewriteHtml(html, 'https://example.com', SHARE_IMAGES[0], '<b>"Cats" & $1</b>');
    expect(out).toContain('property="og:title" content="Shared deck: &lt;b&gt;&quot;Cats&quot; &amp; $1&lt;/b&gt; – Capi’s Deck"');
    expect(out).toContain('<title>Shared deck: &lt;b&gt;&quot;Cats&quot; &amp; $1&lt;/b&gt; – Capi’s Deck</title>');
    // The build fills __SITE_TITLE__ (scripts/prerender.mjs); without a deck name the middleware leaves it alone.
    expect(rewriteHtml(html, 'https://example.com', SHARE_IMAGES[0])).toContain('property="og:title" content="__SITE_TITLE__"');
  });

  it('gives circle invites their own title', () => {
    const out = rewriteHtml(html, 'https://example.com', SHARE_IMAGES[0], null, true);
    expect(out).toContain('property="og:title" content="You’re invited to a study circle – Capi’s Deck"');
    expect(out).toContain('<title>You’re invited to a study circle – Capi’s Deck</title>');
    expect(out).toMatch(/property="og:description" content="Open the link to join the circle/);
  });

  it('fetches a pre-rendered page’s own file', () => {
    expect(PRERENDERED).toEqual(PUBLIC_PAGES.map((p) => p.path));
    expect(pageFile(new URL('https://example.com/welcome?s=ab'))).toBe('/welcome/index.html');
    expect(pageFile(new URL('https://example.com/terms/'))).toBe('/terms/index.html');
    expect(pageFile(new URL('https://example.com/'))).toBe('/index.html');
    expect(pageFile(new URL('https://example.com/share/abc'))).toBe('/index.html');
  });

  it('keeps the same blocked words as the name filter, and the same rules', () => {
    expect(BLOCKED_WORDS).toEqual([...NAME_BLOCKED]);
    const token = 'b'.repeat(64);
    for (const name of ['Biology', ' Kanji N5 ', 'Kantot', 'x'.repeat(45), '']) {
      expect(deckNameFromLink(new URL(`https://example.com/share/${token}?d=${encodeURIComponent(name)}`))).toBe(shareNameHint(name));
    }
    expect(shareLink(token, 'Kanji N5')).toBe(`/share/${token}?d=Kanji%20N5`);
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
