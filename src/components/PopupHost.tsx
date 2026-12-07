import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { closePopup, usePopup, type Popup } from '../lib/popup';
import { useSettings } from '../lib/settings';
import { capiLookAt, cheerCapi, sayCapi } from './Capi';
import { Capybara } from './Capybara';
import './PopupHost.css';

const LEAVE_MS = 200;
/** Width of the corner visitor; keep it a multiple of 24. */
const VISITOR = 192;

/*
  Pop-up messages. On phones Capi says them himself. Elsewhere (or with Capi turned off) a second
  capybara peeks in from the bottom-right corner to say them, and Capi turns round, surprised.
*/
export function PopupHost() {
  const popup = usePopup();
  const { capi, noFluff } = useSettings();
  const petOn = capi && !noFluff;
  const [shown, setShown] = useState<Popup | null>(null);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (!popup) {
      setLeaving(true);
      const t = window.setTimeout(() => {
        setShown(null);
        setLeaving(false);
      }, LEAVE_MS);
      return () => window.clearTimeout(t);
    }
    setLeaving(false);
    if (petOn && window.innerWidth <= 860) {
      setShown(null);
      sayCapi(popup.text, popup.ms);
      if (popup.tone === 'cheer') cheerCapi();
      return;
    }
    setShown(popup);
    if (petOn) capiLookAt(window.innerWidth - VISITOR / 2);
  }, [popup, petOn]);

  useEffect(() => {
    if (!popup) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && closePopup();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [popup]);

  return (
    <div className="popup-region">
      {/* Always mounted, so screen readers hear every message, whoever says it on screen. */}
      <p className="visually-hidden" role="status" aria-live="polite">
        {popup?.text ?? ''}
      </p>
      {shown && (
        <div className={`visitor${leaving ? ' is-leaving' : ''}`}>
          <div key={shown.id} className={`visitor-bubble is-${shown.tone}`}>
            <p className="visitor-text" aria-hidden="true">
              {shown.text}
            </p>
            <button type="button" className="visitor-close" onClick={closePopup} aria-label="Close message">
              <X size={14} aria-hidden="true" />
            </button>
          </div>
          <Capybara accessory="flower" size={VISITOR} className="visitor-sprite" />
        </div>
      )}
    </div>
  );
}
