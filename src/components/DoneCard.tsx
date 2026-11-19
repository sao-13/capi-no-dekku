import { useEffect, useState } from 'react';
import { MESSAGES } from '../content/messages';
import { useSettings } from '../lib/settings';
import { whoosh } from '../lib/sound';
import { cheerCapi } from './Capi';
import './DoneCard.css';

const FLIP_AFTER_MS = 500;

/** The card that turns over at the end of a study session or quiz. Hidden in No fluff mode. */
export function DoneCard() {
  const { noFluff } = useSettings();
  if (noFluff) return null;
  return <FlipCard />;
}

function FlipCard() {
  const [still] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [flipped, setFlipped] = useState(still);

  useEffect(() => {
    if (still) return;
    const timer = window.setTimeout(() => {
      setFlipped(true);
      whoosh();
      cheerCapi();
    }, FLIP_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [still]);

  return (
    <div className={`done-card${flipped ? ' is-flipped' : ''}`}>
      <div className="done-card-inner">
        <div className="done-face done-front" aria-hidden="true">
          <svg className="done-asanoha" width="100%" height="100%">
            <defs>
              <pattern id="done-asanoha" width="24" height="42" patternUnits="userSpaceOnUse">
                <path
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1"
                  d="M0 0H24M0 21H24M0 42H24M0 0L24 42M24 0L0 42M12 7L0 0M12 7L24 0M12 7V21M12 35L0 42M12 35L24 42M12 35V21M0 14V0M0 14L12 21M0 14L-12 21M0 28V42M0 28L12 21M0 28L-12 21M24 14V0M24 14L12 21M24 14L36 21M24 28V42M24 28L12 21M24 28L36 21"
                />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill="url(#done-asanoha)" />
          </svg>
          <span className="done-seal">完</span>
        </div>
        <div className="done-face done-back">
          {['tl', 'tr', 'bl', 'br'].map((corner) => (
            <svg key={corner} className={`done-corner is-${corner}`} width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
              <path fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" d="M3 21V9a6 6 0 0 1 6-6h12M9 17a8 8 0 0 1 8-8" />
              <circle cx="9" cy="17" r="1.5" fill="currentColor" />
            </svg>
          ))}
          <p className="done-ja" lang="ja">
            {MESSAGES.deckFinishedJa}
          </p>
          <p className="done-line">{MESSAGES.deckFinished}</p>
        </div>
      </div>
    </div>
  );
}
