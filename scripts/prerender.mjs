// Vite plugin: search-engine and link-preview basics for a client-only app.
// - Fills the __SITE_*__ placeholders in index.html from src/lib/seo.ts (dev and build).
// - After a build, writes each public page as dist/<page>/index.html: the built index.html with the page's own title,
//   description, canonical and JSON-LD, and the page itself rendered by src/prerender.tsx in place of the boot skeleton.
//   vercel.json serves those files; main.tsx loads the page's code before the first render, so React swaps the copy cleanly.
// - Writes robots.txt, sitemap.xml and llms.txt.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createServer } from 'vite';
import { LANDING, PUBLIC_PAGES, SITE_URL, structuredData } from '../src/lib/seo.ts';

const PAGE_MODULES = { '/welcome': 'src/pages/Welcome.tsx', '/privacy': 'src/pages/Privacy.tsx', '/terms': 'src/pages/Terms.tsx' };

const escapeHtml = (text) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const TOKENS = { __SITE_URL__: SITE_URL, __SITE_TITLE__: escapeHtml(LANDING.title), __SITE_DESCRIPTION__: escapeHtml(LANDING.description) };

/** Replaces one tag's attribute value, failing loudly if the tag isn't there (middleware.ts relies on the same shapes). */
function setTag(html, pattern, value) {
  if (!pattern.test(html)) throw new Error(`prerender: ${pattern} not found in index.html`);
  return html.replace(pattern, (_, start, end) => start + value + end);
}

/** Browser globals that the landing page's modules touch while loading (settings applies itself to <html>). */
function stubBrowser() {
  const noop = () => {};
  const media = () => ({ matches: false, addEventListener: noop, removeEventListener: noop });
  const stubs = {
    window: globalThis,
    document: { documentElement: { dataset: {}, style: { setProperty: noop, removeProperty: noop } }, querySelector: () => null },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    matchMedia: media,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: noop,
    removeEventListener: noop,
  };
  const added = Object.keys(stubs).filter((key) => !(key in globalThis));
  for (const key of added) globalThis[key] = stubs[key];
  return () => added.forEach((key) => delete globalThis[key]);
}

/** The JS and CSS a page's lazy chunk needs, found in the bundle by its source module. */
function pageAssets(bundle, source) {
  const chunks = Object.values(bundle).filter((c) => c.type === 'chunk');
  const page = chunks.find((c) => c.facadeModuleId?.replaceAll('\\', '/').endsWith(source));
  if (!page) throw new Error(`prerender: no chunk for ${source}`);
  // The entry and the chunks it imports are already in index.html.
  const entry = chunks.find((c) => c.isEntry);
  const loaded = new Set([entry?.fileName, ...(entry?.imports ?? [])]);
  const js = new Set();
  const css = new Set();
  const visit = (chunk) => {
    if (loaded.has(chunk.fileName) || js.has(chunk.fileName)) return;
    js.add(chunk.fileName);
    chunk.viteMetadata?.importedCss.forEach((file) => css.add(file));
    chunk.imports.forEach((name) => bundle[name] && visit(bundle[name]));
  };
  visit(page);
  return { js: [...js], css: [...css] };
}

function pageHtml(base, page, body, assets) {
  let html = base;
  html = setTag(html, /(<title>)[^<]*(<\/title>)/, escapeHtml(page.title));
  html = setTag(html, /(<meta\s+name="description"\s+content=")[^"]*(")/, escapeHtml(page.description));
  html = setTag(html, /(<meta\s+property="og:title"\s+content=")[^"]*(")/, escapeHtml(page.title));
  html = setTag(html, /(<meta\s+property="og:description"\s+content=")[^"]*(")/, escapeHtml(page.description));
  const url = SITE_URL + page.path;
  const head = [
    `<link rel="canonical" href="${url}" />`,
    `<meta property="og:url" content="${url}" />`,
    ...assets.css.map((file) => `<link rel="stylesheet" crossorigin href="/${file}" />`),
    ...assets.js.map((file) => `<link rel="modulepreload" crossorigin href="/${file}" />`),
  ];
  if (page === LANDING) {
    // The hero line under the h1 is the landing page's largest paint: its font arrives with the CSS, not after it.
    if (assets.heroFont) head.push(`<link rel="preload" as="font" type="font/woff2" crossorigin href="/${assets.heroFont}" />`);
    const json = JSON.stringify(structuredData()).replace(/</g, '\\u003c');
    head.push(`<script type="application/ld+json">${json}</script>`);
  }
  html = html.replace('</head>', `    ${head.join('\n    ')}\n  </head>`);
  // The landing page is hydrated (main.tsx), so React keeps these nodes; the other pages are replaced.
  if (page === LANDING) html = html.replace('<div id="root">', '<div id="root" data-hydrate>');
  if (!/<!--boot-->[\s\S]*<!--\/boot-->/.test(html)) throw new Error('prerender: boot markers missing from index.html');
  return html.replace(/<!--boot-->[\s\S]*<!--\/boot-->/, () => body);
}

/** Privacy and Terms sit in the app's sidebar layout; until it arrives they get the skeleton's sidebar. */
const inLayout = (markup) =>
  `<div class="boot-side boot-fixed" aria-hidden="true"><b>Capi’s Deck</b><i></i><i></i><i></i><i></i><i></i></div><main class="stage is-sheet"><div class="main-inner"><div class="sheet">${markup}</div></div></main>`;

const robotsTxt = () => `# Everything may be crawled. App screens, share and invite links send "X-Robots-Tag: noindex" instead
# (vercel.json), so link previews still work and search engines can see the noindex.
User-agent: *
Allow: /

Sitemap: ${SITE_URL}/sitemap.xml
`;

const sitemapXml = () => `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${PUBLIC_PAGES.map((p) => `  <url><loc>${SITE_URL}${p.path}</loc></url>`).join('\n')}
</urlset>
`;

const llmsTxt = () => `# Capi’s Deck

> Capi’s Deck (カピのデッキ) is a free flashcard web app with spaced repetition and a pixel capybara named Capi. It runs in the browser, works offline once loaded, and needs no account.

- [About Capi’s Deck](${SITE_URL}/welcome): what the app does, the card types, Card studio and the extras
- [Privacy](${SITE_URL}/privacy): what is kept, where, and who can see it
- [Terms](${SITE_URL}/terms): the rules for using the app

## Facts

- Price: free, with no paywall on studying.
- Accounts: optional. Guests keep everything in their own browser; signing in (Google or an email link) backs decks up and syncs them across devices.
- Scheduling: spaced repetition with study plans (Just practicing, Steady learning, Exam prep, Custom).
- Card types: basic, reversed, cloze, image occlusion, multiple choice and type-in. Cards can hold maths (KaTeX) and pictures.
- Import: Anki decks (.apkg and .colpkg), Anki plain text, Quizlet exports, CSV and TSV text, and its own JSON backups.
- Card studio: open a PDF, Word file, image or text file beside the card editor and send highlighted text into cards. Files stay on the device.
- Extras: quizzes, streaks, a study calendar, a Pomodoro timer, sticky notes, friends, study circles and share links.
- Interface language: English.
`;

export function seoPages() {
  let root = '';
  let outDir = '';
  return [
    {
      name: 'capi-seo-tokens',
      transformIndexHtml: { order: 'pre', handler: (html) => html.replace(/__SITE_[A-Z]+__/g, (token) => TOKENS[token] ?? token) },
    },
    {
      name: 'capi-seo-pages',
      apply: 'build',
      configResolved(config) {
        root = config.root;
        outDir = resolve(config.root, config.build.outDir);
      },
      async writeBundle(_options, bundle) {
        const base = await readFile(join(outDir, 'index.html'), 'utf8');
        // IBM Plex Sans 500, latin: the landing page's hero line (.lp-intro p) in the default Storybook font.
        const heroFont = Object.keys(bundle).find((file) => /ibm-plex-sans-latin-500-normal-[\w-]+\.woff2$/.test(file));
        const restore = stubBrowser();
        const server = await createServer({
          root,
          configFile: false,
          logLevel: 'error',
          appType: 'custom',
          server: { middlewareMode: true, hmr: false, ws: false },
          optimizeDeps: { noDiscovery: true, include: [] },
        });
        try {
          const { render } = await server.ssrLoadModule('/src/prerender.tsx');
          for (const page of PUBLIC_PAGES) {
            const markup = render(page.path);
            const body = page === LANDING ? markup : inLayout(markup);
            const assets = { ...pageAssets(bundle, PAGE_MODULES[page.path]), heroFont };
            const html = pageHtml(base, page, body, assets);
            await mkdir(join(outDir, page.path), { recursive: true });
            await writeFile(join(outDir, page.path, 'index.html'), html);
          }
        } finally {
          await server.close();
          restore();
        }
        await writeFile(join(outDir, 'robots.txt'), robotsTxt());
        await writeFile(join(outDir, 'sitemap.xml'), sitemapXml());
        await writeFile(join(outDir, 'llms.txt'), llmsTxt());
      },
    },
  ];
}
