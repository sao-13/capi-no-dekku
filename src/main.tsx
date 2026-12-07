import { StrictMode } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import '@fontsource-variable/source-serif-4/opsz.css';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/pixelify-sans/400.css';
import '@fontsource/pixelify-sans/600.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/ui.css';
import './styles/nofluff.css';
import './lib/settings';
import { hydrate } from './lib/store';
import { initAuth } from './lib/auth';
import { App, preloadPrerendered } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';

void import('./styles/fonts-jp').catch(console.error);

// Decks load from IndexedDB once, before the first render; after that every read is synchronous.
// A pre-rendered public page also waits for its own code, so its static copy stays up until React takes over.
Promise.all([hydrate().catch(console.error), preloadPrerendered(location.pathname).catch(console.error)])
  .finally(() => {
    const root = document.getElementById('root')!;
    const app = (
      <StrictMode>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </StrictMode>
    );
    // The landing page's file (scripts/prerender.mjs) is hydrated, so its first paint stays the page's largest paint.
    if (root.hasAttribute('data-hydrate')) hydrateRoot(root, app);
    else createRoot(root).render(app);
    // After hydrate (sync needs the repository); nothing waits for auth or the network.
    void initAuth();
  });
