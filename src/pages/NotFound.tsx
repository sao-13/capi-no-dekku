import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Compass } from 'lucide-react';
import { BODY, PALETTE } from '../components/capiSprite';
import { sayCapi } from '../components/Capi';
import { PixelSprite } from '../components/Doodles';
import { CAPI_LOST } from '../content/messages';
import { fluffOn } from '../lib/settings';
import './NotFound.css';

/** A classic alert box, with a startled Capi as its icon. Search engines skip it: vercel.json sends noindex for unknown paths. */
export function NotFound() {
  useEffect(() => {
    // Capi mounts after this page (he's later in Layout), so he'd miss a line said right away.
    const timer = window.setTimeout(() => fluffOn() && sayCapi(CAPI_LOST, 5000), 600);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div className="page">
      <section className="nf-window" aria-labelledby="nf-title">
        <p className="nf-bar">Page not found · 404</p>
        <div className="nf-body">
          <span className="nf-icon" aria-hidden="true">
            <PixelSprite rows={BODY.startled} palette={PALETTE} size={96} className="nf-capi" />
            <Compass className="nf-compass" size={40} strokeWidth={1.5} />
          </span>
          <div className="nf-text">
            <h1 id="nf-title">There's no page at this address</h1>
            <p>The link may be mistyped, or it may point to something that was deleted.</p>
            <div className="btn-row">
              <Link to="/" className="btn btn-primary">
                Go to Today
              </Link>
              <Link to="/decks" className="btn">
                My decks
              </Link>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
