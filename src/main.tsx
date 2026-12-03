import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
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
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';

void import('./styles/fonts-jp').catch(console.error);

// Decks load from IndexedDB once, before the first render; after that every read is synchronous.
hydrate()
  .catch(console.error)
  .finally(() => {
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </StrictMode>,
    );
    // After hydrate (sync needs the repository); nothing waits for auth or the network.
    void initAuth();
  });
