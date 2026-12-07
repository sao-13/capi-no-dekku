import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { FileDrop } from '../components/FileDrop';
import { MonthActivity } from '../components/MonthActivity';
import { DeckTable } from '../components/DeckTable';
import { Hourglass, SpeechBubble, Tomato } from '../components/Doodles';
import { openTimerPanel } from '../components/Pomodoro';
import { formatLongDate, todayKey } from '../lib/dates';
import { activityByDay, activityStart, streakInfo } from '../lib/stats';
import { useData } from '../lib/store';
import { DeckFlow } from '../components/DeckFlow';
import { CAPI_CATCH_UP, MESSAGES } from '../content/messages';
import { sayCapi } from '../components/Capi';
import { catchUpSaid, markCatchUpSaid } from '../lib/catchUp';
import { treeToday } from '../lib/plan';
import { parentOf } from '../lib/deckStats';
import { fluffOn, useSettings } from '../lib/settings';
import './Today.css';

/** What the bubble over the activity grid says, by streak length. */
function streakLine(current: number, studiedToday: boolean): string {
  if (current >= 7) return `ur on fire!! ${current} days~`;
  if (current >= 2) return `ur on fire!! ${current} days in a row`;
  if (current === 1) return studiedToday ? 'day 1! see u tomorrow~' : 'keep it going today!';
  return 'one card starts a streak ^^';
}

export function Today() {
  const data = useData();
  const today = todayKey();
  const activity = useMemo(() => activityByDay(data.reviews), [data.reviews]);
  const streak = streakInfo(activity, today);
  const start = useMemo(() => activityStart(data), [data]);
  const [deckName, setDeckName] = useState('');
  const settings = useSettings();
  const capiShown = settings.capi && fluffOn();

  // After missed days, Capi says one deck's catch-up line, once a day per deck.
  useEffect(() => {
    if (!capiShown) return;
    for (const deck of data.decks) {
      if (parentOf(data, deck) || catchUpSaid(today, deck.id)) continue;
      const t = treeToday(data, deck.id, today);
      if (!t.catchUp) continue;
      const timer = window.setTimeout(() => {
        markCatchUpSaid(today, deck.id);
        sayCapi(CAPI_CATCH_UP.replace('{y}', String(t.catchUp!.waiting)).replace('{x}', String(t.catchUp!.today)), 8000);
      }, 800);
      return () => window.clearTimeout(timer);
    }
  }, [data, today, capiShown]);
  const [deckError, setDeckError] = useState<string | null>(null);
  // The plan window, popping out of the Create button; the deck is made at its last step.
  const [flowFrom, setFlowFrom] = useState<HTMLElement | null>(null);
  const deckInput = useRef<HTMLInputElement>(null);

  function makeDeck(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!deckName.trim()) {
      setDeckError('Give the deck a name.');
      return;
    }
    const submitter = (e.nativeEvent as SubmitEvent).submitter;
    setFlowFrom(submitter instanceof HTMLElement ? submitter : e.currentTarget.querySelector<HTMLElement>('[type="submit"]'));
  }

  return (
    <div className="home">
      <h1 className="visually-hidden">Home, {formatLongDate(today)}</h1>

      <section className="panel home-start" aria-labelledby="start-heading">
        <h2 id="start-heading" className="home-title">
          Create a deck
        </h2>
        <form className="quick-deck" onSubmit={makeDeck} noValidate>
          <label className="visually-hidden" htmlFor="quick-deck-name">
            Deck name
          </label>
          <input
            ref={deckInput}
            id="quick-deck-name"
            className="input"
            value={deckName}
            placeholder="Name it after a course, chapter or exam"
            aria-invalid={deckError ? true : undefined}
            aria-describedby={deckError ? 'quick-deck-error' : undefined}
            onChange={(e) => {
              setDeckName(e.target.value);
              setDeckError(null);
            }}
          />
          <button type="submit" className="btn">
            <Plus size={16} aria-hidden="true" />
            Create deck
          </button>
        </form>
        <DeckFlow
          kind="named"
          open={!!flowFrom}
          opener={flowFrom}
          name={deckName.trim()}
          returnFocus={deckInput.current}
          onCreated={() => setDeckName('')}
          onClose={() => setFlowFrom(null)}
        />
        {deckError && (
          <p id="quick-deck-error" className="field-error">
            {deckError}
          </p>
        )}
        <FileDrop size="compact" />
      </section>

      <div className="home-row">
        <section className="panel home-decks" aria-labelledby="decks-heading">
          <h2 id="decks-heading" className="home-title">
            Review your decks
          </h2>
          {!data.decks.length && <p className="muted home-empty">No decks yet. Make one above, drop in your notes, or start with the tutorial.</p>}
          <DeckTable />
        </section>

        <button type="button" className="tomato" onClick={(e) => openTimerPanel(e.currentTarget.querySelector('.tomato-art'))} aria-label="Open the focus timer">
          <span className="tomato-art">
            <Tomato size={148} />
            <span className="tomato-glass">
              <Hourglass size={36} />
            </span>
          </span>
          <span className="tomato-note">{MESSAGES.tomato}</span>
        </button>
      </div>

      <section className="home-activity" aria-labelledby="activity-heading">
        <SpeechBubble className="home-bubble doodle">{streakLine(streak.current, streak.studiedToday)}</SpeechBubble>
        <MonthActivity
          activity={activity}
          start={start}
          today={today}
          titleId="activity-heading"
          footer={
            <Link to="/progress" className="act-link">
              Accuracy and calendar
            </Link>
          }
        />
      </section>
    </div>
  );
}
