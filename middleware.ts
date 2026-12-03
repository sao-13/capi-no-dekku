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

export function rewriteHtml(html: string, origin: string, image: (typeof SHARE_IMAGES)[number]) {
  const set = (source: string, property: string, value: string) =>
    source.replace(new RegExp(`(<meta\\s+property="${property}"\\s+content=")[^"]*(")`), `$1${value}$2`);
  return set(set(html, 'og:image', origin + image.path), 'og:image:alt', image.alt);
}

export default async function middleware(request: Request): Promise<Response | undefined> {
  // Returning nothing lets the request carry on as usual.
  if (request.method !== 'GET' || !isPreviewBot(request.headers.get('user-agent') ?? '')) return;
  try {
    const url = new URL(request.url);
    const page = await fetch(new URL('/index.html', url));
    if (!page.ok) return;
    const html = rewriteHtml(await page.text(), url.origin, pickImage(url.searchParams.get('s')));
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
