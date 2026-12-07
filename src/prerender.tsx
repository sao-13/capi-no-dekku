// Build-time only (scripts/prerender.mjs loads it in Node): the public pages as static HTML, so search engines and
// link previews that don't run JavaScript still read them. main.tsx hydrates the landing page and replaces the others.
import { Suspense } from 'react';
import { renderToString } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { Welcome } from './pages/Welcome';
import { Privacy } from './pages/Privacy';
import { Terms } from './pages/Terms';
export { PUBLIC_PAGES, SITE_URL, LANDING, structuredData } from './lib/seo';

const PAGES: Record<string, () => React.ReactElement> = {
  // Wrapped as in App.tsx: hydration expects the same Suspense boundary.
  '/welcome': () => (
    <Suspense fallback={null}>
      <Welcome />
    </Suspense>
  ),
  '/privacy': () => <Privacy />,
  '/terms': () => <Terms />,
};

export function render(path: string): string {
  const page = PAGES[path];
  if (!page) throw new Error(`No pre-rendered page for ${path}`);
  return renderToString(<StaticRouter location={path}>{page()}</StaticRouter>);
}
