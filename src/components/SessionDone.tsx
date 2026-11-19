import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import { DoneCard } from './DoneCard';
import './SessionBar.css';
import './SessionDone.css';

interface Props {
  backTo: string;
  /** Where the X goes, e.g. the deck name. */
  backLabel: string;
  /** "Session" or "Quiz", set small above "Complete!". */
  kicker: string;
  pills: ReactNode;
  deckName: string;
  /** Changing it replays the completion card. */
  cardKey?: number;
  /** The results card body. */
  children: ReactNode;
  actions: ReactNode;
  after?: ReactNode;
}

const WORD = 'Complete!';

/** The end screen of a study session or quiz: a centred column of paper pieces floating on the wallpaper. */
export function SessionDone({ backTo, backLabel, kicker, pills, deckName, cardKey, children, actions, after }: Props) {
  return (
    <div className="session-done">
      <Link to={backTo} className="icon-btn session-close session-done-close" aria-label={`Back to ${backLabel}`}>
        <X size={20} aria-hidden="true" />
      </Link>

      <h1 className="session-done-title">
        <span className="visually-hidden">{kicker} complete</span>
        <span className="session-done-kicker" aria-hidden="true">
          {kicker}
        </span>
        <span className="session-done-word" aria-hidden="true">
          {[...WORD].map((letter, i) => (
            <span key={i}>{letter}</span>
          ))}
        </span>
      </h1>

      <div className="session-done-pills">{pills}</div>

      <DoneCard key={cardKey} />

      <section className="session-done-card" aria-label="Results">
        <p className="session-done-head">{deckName}</p>
        <div className="session-done-body">{children}</div>
      </section>

      <div className="session-done-actions">{actions}</div>

      {after && <div className="session-done-card session-done-after">{after}</div>}
    </div>
  );
}
