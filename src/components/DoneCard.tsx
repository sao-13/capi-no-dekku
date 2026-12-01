import { useEffect, useId, useState } from 'react';
import { MESSAGES } from '../content/messages';
import { useSettings } from '../lib/settings';
import { whoosh } from '../lib/sound';
import { cheerCapi } from './Capi';
import './DoneCard.css';

const FLIP_AFTER_MS = 500;

interface DoneCardProps {
  /** The big line on the back; defaults to the deck-finished message (Japanese). */
  title?: string;
  /** Language of a custom title; the default title is Japanese. */
  lang?: string;
  line?: string;
  /** The kanji in the seal on the front. */
  seal?: string;
  /** With an id the title is an h2, so a dialog can be labelled by it. */
  titleId?: string;
  lineId?: string;
  /** Make Capi hop when the card turns. */
  cheer?: boolean;
}

/** The card that turns over at the end of a study session, a quiz or a timer. Hidden in No fluff mode. */
export function DoneCard(props: DoneCardProps) {
  const { noFluff } = useSettings();
  if (noFluff) return null;
  return <FlipCard {...props} />;
}

function FlipCard({ title, lang, line = MESSAGES.deckFinished, seal = '完', titleId, lineId, cheer = true }: DoneCardProps) {
  // useId has characters that don't survive inside url(#...).
  const patternId = `done-asanoha-${useId().replace(/[^\w-]/g, '')}`;
  const Title = titleId ? 'h2' : 'p';
  const [still] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [flipped, setFlipped] = useState(still);

  useEffect(() => {
    if (still) return;
    const timer = window.setTimeout(() => {
      setFlipped(true);
      whoosh();
      if (cheer) cheerCapi();
    }, FLIP_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [still, cheer]);

  return (
    <div className={`done-card${flipped ? ' is-flipped' : ''}`}>
      <div className="done-card-inner">
        <div className="done-face done-front" aria-hidden="true">
          <svg className="done-asanoha" width="100%" height="100%">
            <defs>
              <pattern id={patternId} width="24" height="42" patternUnits="userSpaceOnUse">
                <path
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1"
                  d="M0 0H24M0 21H24M0 42H24M0 0L24 42M24 0L0 42M12 7L0 0M12 7L24 0M12 7V21M12 35L0 42M12 35L24 42M12 35V21M0 14V0M0 14L12 21M0 14L-12 21M0 28V42M0 28L12 21M0 28L-12 21M24 14V0M24 14L12 21M24 14L36 21M24 28V42M24 28L12 21M24 28L36 21"
                />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill={`url(#${patternId})`} />
          </svg>
          <span className="done-seal">{seal}</span>
        </div>
        <div className="done-face done-back">
          {['tl', 'tr', 'bl', 'br'].map((corner) => (
            <svg key={corner} className={`done-corner is-${corner}`} width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
              <path fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" d="M3 21V9a6 6 0 0 1 6-6h12M9 17a8 8 0 0 1 8-8" />
              <circle cx="9" cy="17" r="1.5" fill="currentColor" />
            </svg>
          ))}
          <Title id={titleId} className="done-ja" lang={title === undefined ? 'ja' : lang}>
            {title ?? MESSAGES.deckFinishedJa}
          </Title>
          <p id={lineId} className="done-line">
            {line}
          </p>
        </div>
      </div>
    </div>
  );
}
