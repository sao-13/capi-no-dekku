import { Link } from 'react-router-dom';
import { CONTACT_EMAIL } from './Privacy';
import './Privacy.css';

const UPDATED = '4 December 2026';

export function Terms() {
  return (
    <div className="page privacy">
      <header className="page-head">
        <h1>Terms</h1>
        <p className="page-lede">The short version of the rules for using Capi’s Deck.</p>
      </header>

      <div className="sheet privacy-body">
        <p className="muted">Last updated {UPDATED}.</p>

        <h2>Free, and offered as is</h2>
        <p>
          Capi’s Deck is free. It’s offered as is, without any warranty: we work to keep it running and your decks safe, but we can’t
          promise it will always be available or free of mistakes.
        </p>

        <h2>What you make is yours</h2>
        <p>You own the decks, cards and notes you make. We only keep them so the app can work for you, as the privacy page explains.</p>

        <h2>Be kind with what you share</h2>
        <p>
          You’re responsible for what you put in your decks and share links. Don’t use them for anything illegal or hateful, or to
          post someone else’s private information. We may remove share links, circles or accounts that break these terms or the law.
        </p>

        <h2>Keep a backup</h2>
        <p>Keep a backup (an export) of anything important. Browsers can clear saved data, and things can go wrong.</p>

        <h2>Signing in with Google</h2>
        <p>If you sign in with Google, Google’s own terms apply to your Google account as well.</p>

        <h2>Changes</h2>
        <p>We may update these terms. When we do, the date at the top changes.</p>

        <h2>Contact</h2>
        <p>
          Questions: <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
        </p>

        <p>
          <Link to="/privacy">Privacy</Link> · <Link to="/">Back to Capi’s Deck</Link>
        </p>
      </div>
    </div>
  );
}
