// Vercel Routing Middleware: gives chat apps and social sites a different share picture.
// Everyone else gets the normal static page. Self-contained so Vercel needs no import resolution.

export const SHARE_IMAGES = [
  { path: '/og.png', alt: 'Capi the pixel capybara, wearing round glasses, reading a book at a wooden desk.' },
  { path: '/og-options/og-3.png', alt: 'Capi the pixel capybara reading at night beside a desk lamp, with a city and a crescent moon behind.' },
  { path: '/og-options/og-4.png', alt: 'Capi the pixel capybara soaking happily in a hot spring with a yuzu on its head.' },
  { path: '/og-options/og-5.png', alt: 'Capi the pixel capybara peeking over a big flashcard that reads Capi’s Deck.' },
  { path: '/og-options/og-6.png', alt: 'Capi the pixel capybara reading inside a retro computer window, next to a tomato timer.' },
];

const PREVIEW_BOT =
  /facebookexternalhit|facebot|twitterbot|whatsapp|slackbot|discordbot|telegrambot|linkedinbot|pinterest|redditbot|skypeuripreview|viber|line-poker|snapchat|vkshare|embedly|iframely|mastodon|bluesky/i;

export const isPreviewBot = (userAgent: string) => PREVIEW_BOT.test(userAgent);

/** A link's `s` always gives the same picture; without one the pick is random. */
export function pickImage(s: string | null, random: () => number = Math.random) {
  if (!s) return SHARE_IMAGES[Math.floor(random() * SHARE_IMAGES.length)];
  let hash = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) hash = Math.imul(hash ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return SHARE_IMAGES[hash % SHARE_IMAGES.length];
}

// Copy of src/lib/nameFilter.ts BLOCKED_WORDS; sharePreview.test.ts checks they match.
export const BLOCKED_WORDS = [
  'fuck', 'shit', 'cunt', 'bitch', 'whore', 'slut', 'faggot',
  'nigger', 'nigga', 'retard', 'porn', 'hentai', 'nazi',
  'putangina', 'tangina', 'kantot', 'pakyu',
];

/**
 * The deck name a share link carries in `?d=`, by the same rules as `shareNameHint`. Anyone can
 * edit the link, so the name is checked like a share title and escaped before it goes in the page.
 */
export function deckNameFromLink(url: URL): string | null {
  if (!/^\/share\/[0-9a-f]{64}\/?$/i.test(url.pathname)) return null;
  const name = [...(url.searchParams.get('d') ?? '').trim()].slice(0, 40).join('').trim();
  if (!name || /[\u0000-\u001f\u007f-\u009f]/.test(name)) return null;
  const flat = name.toLowerCase().replace(/[_.\-*]/g, '');
  return BLOCKED_WORDS.some((word) => flat.includes(word)) ? null : name;
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Circle invite links: `/join/<token>`. */
export const isInviteLink = (url: URL) => /^\/join\/[^/]+\/?$/.test(url.pathname);

// The public pages built as their own files (scripts/prerender.mjs, PUBLIC_PAGES in src/lib/seo.ts; a test checks they match).
export const PRERENDERED = ['/welcome', '/privacy', '/terms'];

/** The file this address is served from, so a bot gets that page's own title and description. */
export function pageFile(url: URL) {
  const path = url.pathname.replace(/\/+$/, '');
  return PRERENDERED.includes(path) ? `${path}/index.html` : '/index.html';
}

export function rewriteHtml(
  html: string,
  origin: string,
  image: (typeof SHARE_IMAGES)[number],
  deckName: string | null = null,
  invite = false,
) {
  // A function replacement, so a `$` in a deck name is never read as a pattern.
  const set = (source: string, property: string, value: string) =>
    source.replace(new RegExp(`(<meta\\s+property="${property}"\\s+content=")[^"]*(")`), (_, start: string, end: string) => start + value + end);
  let out = set(set(html, 'og:image', origin + image.path), 'og:image:alt', image.alt);
  if (deckName) {
    const title = `Shared deck: ${escapeHtml(deckName)} – Capi’s Deck`;
    out = set(out, 'og:title', title).replace(/<title>[^<]*<\/title>/, () => `<title>${title}</title>`);
    out = set(out, 'og:description', 'A flashcard deck shared on Capi’s Deck. Open the link to study it or add your own copy.');
  } else if (invite) {
    const title = 'You’re invited to a study circle – Capi’s Deck';
    out = set(out, 'og:title', title).replace(/<title>[^<]*<\/title>/, () => `<title>${title}</title>`);
    out = set(out, 'og:description', 'Open the link to join the circle on Capi’s Deck, a free flashcard app with spaced repetition.');
  }
  return out;
}

export default async function middleware(request: Request): Promise<Response | undefined> {
  // Returning nothing lets the request carry on as usual.
  if (request.method !== 'GET' || !isPreviewBot(request.headers.get('user-agent') ?? '')) return;
  try {
    const url = new URL(request.url);
    const page = await fetch(new URL(pageFile(url), url));
    if (!page.ok) return;
    const html = rewriteHtml(await page.text(), url.origin, pickImage(url.searchParams.get('s')), deckNameFromLink(url), isInviteLink(url));
    return new Response(html, {
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
    });
  } catch {
    return;
  }
}

export const config = {
  runtime: 'nodejs',
  // Pages only: anything with a dot is a file, which also keeps the index.html fetch above from looping.
  matcher: ['/((?!assets/|.*\\.).*)'],
};
