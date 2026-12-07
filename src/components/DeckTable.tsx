import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Play, Settings2 } from 'lucide-react';
import { todayKey } from '../lib/dates';
import { deckFamilyIds, parentOf, subDecksOf } from '../lib/deckStats';
import { isNewCard, itemsOf } from '../lib/srs';
import { forecast, minutesFor, treeToday, type ForecastDay, type TreeToday } from '../lib/plan';
import { fmt } from './PlanSteps';
import { useData } from '../lib/store';
import { addSampleDeck, TUTORIAL_CARD_COUNT, TUTORIAL_NAME } from '../lib/sample';
import type { AppData, DayKey } from '../lib/types';
import './DeckTable.css';

/** Counts cover the deck and its sub decks. */
export interface DeckCounts {
  id: string;
  name: string;
  /** Set when this is a sub deck. */
  parentName: string | null;
  subDecks: number;
  /** Cards never studied. */
  newCards: number;
  /** Cards studied at least once. */
  studied: number;
  /** Something is new or due today, so the deck name opens a study session. */
  waiting: boolean;
  cards: number;
  lastStudied: number | null;
}

export function deckCounts(data: AppData, today: DayKey): DeckCounts[] {
  return data.decks
    .map((deck) => {
      const family = deckFamilyIds(data, deck.id);
      const cards = data.cards.filter((c) => family.has(c.deckId));
      const newCards = cards.filter(isNewCard).length;
      let lastStudied: number | null = null;
      for (const r of data.reviews) if (family.has(r.deckId) && (lastStudied === null || r.ts > lastStudied)) lastStudied = r.ts;
      return {
        id: deck.id,
        name: deck.name,
        parentName: parentOf(data, deck)?.name ?? null,
        subDecks: subDecksOf(data, deck.id).length,
        newCards,
        studied: cards.length - newCards,
        waiting: cards.some((c) => itemsOf(c).some((i) => i.srs.reps === 0 || i.srs.due <= today)),
        cards: cards.length,
        lastStudied,
      };
    })
    .sort((a, b) => (b.lastStudied ?? 0) - (a.lastStudied ?? 0) || a.name.localeCompare(b.name));
}

/** The dot between the two parts; it hides when the parts stack on narrow tables. */
function Sep() {
  return <span className="deck-table-sep"> · </span>;
}

/** "20 new · 12 to refresh", "30 of 90 · catching up", or "all 40 cards" under Just practicing. */
function TodayCell({ t, cards }: { t: TreeToday; cards: number }) {
  if (t.plan?.paused) return <span className="muted">Paused</span>;
  if (t.plan?.style === 'practice') return <span>all {fmt(cards)} cards</span>;
  if (t.catchUp) {
    return (
      <>
        <strong className="deck-table-part">
          {fmt(t.reviewCount)} of {fmt(t.catchUp.waiting)}
        </strong>
        <Sep />
        <span className="deck-table-part">catching up</span>
      </>
    );
  }
  return (
    <>
      <span className={`deck-table-part count-new${t.newCount ? '' : ' is-zero'}`}>{fmt(t.newCount)} new</span>
      <Sep />
      <strong className="deck-table-part">{fmt(t.reviewCount)} to refresh</strong>
    </>
  );
}

const weekdayLetter = new Intl.DateTimeFormat('en-US', { weekday: 'narrow' });
const weekdayLong = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'short', day: 'numeric' });

/** Seven bars: review items due each day plus the plans' new cards, across every deck. */
function NextSevenDays({ days }: { days: ForecastDay[] }) {
  const max = Math.max(1, ...days.map((d) => d.reviews + d.fresh));
  return (
    <section className="forecast" aria-labelledby="forecast-heading">
      <h3 id="forecast-heading" className="forecast-title">
        Next 7 days
      </h3>
      <ol className="forecast-bars">
        {days.map((d) => {
          const total = d.reviews + d.fresh;
          const date = new Date(`${d.day}T00:00`);
          return (
            <li key={d.day} className="forecast-day">
              <span className="visually-hidden">
                {weekdayLong.format(date)}: {total} {total === 1 ? 'card' : 'cards'}, {d.fresh} new and {d.reviews} to refresh
              </span>
              <span className="forecast-track" aria-hidden="true">
                <span className={`forecast-bar${total ? '' : ' is-zero'}`} style={{ height: `${(total / max) * 100}%` }} />
              </span>
              <span className="forecast-letter" aria-hidden="true">
                {weekdayLetter.format(date)}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** Top-level decks with new and studied card counts, like a desk drawer of card boxes. */
export function DeckTable() {
  const data = useData();
  const today = todayKey();
  const rows = useMemo(() => deckCounts(data, today).filter((r) => r.parentName === null), [data, today]);
  const todays = useMemo(() => new Map(rows.map((r) => [r.id, treeToday(data, r.id, today)])), [rows, data, today]);
  const days = useMemo(() => forecast(data, today), [data, today]);
  const navigate = useNavigate();
  // With no decks yet, the tutorial deck waits here as a row and is made on the first click.
  const openTutorial = (study: boolean) => void addSampleDeck().then((deck) => navigate(study ? `/decks/${deck.id}/study` : `/decks/${deck.id}`));

  return (
    <div className="deck-table-wrap">
      <table className="deck-table">
        <thead>
          <tr>
            <th scope="col">Deck</th>
            <th scope="col">Today</th>
            <th scope="col" className="num deck-table-time">
              Time
            </th>
            <th scope="col">
              <span className="visually-hidden">Review</span>
            </th>
            <th scope="col">
              <span className="visually-hidden">Options</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {!rows.length && (
            <tr>
              <th scope="row">
                <button type="button" className="deck-table-name deck-table-tutorial" onClick={() => openTutorial(true)}>
                  {TUTORIAL_NAME}
                </button>
              </th>
              <td className="deck-table-today">
                <span className="deck-table-part count-new">{TUTORIAL_CARD_COUNT} new</span>
                <Sep />
                <strong className="deck-table-part">0 to refresh</strong>
              </td>
              <td className="num deck-table-time">~{minutesFor(TUTORIAL_CARD_COUNT)} min</td>
              <td className="deck-table-review">
                <button type="button" className="btn btn-sm" aria-label={`Review ${TUTORIAL_NAME}`} onClick={() => openTutorial(true)}>
                  <Play size={14} aria-hidden="true" />
                  Review
                </button>
              </td>
              <td className="deck-table-gear">
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Open ${TUTORIAL_NAME}: cards and options`}
                  title="Cards and options"
                  onClick={() => openTutorial(false)}
                >
                  <Settings2 size={16} aria-hidden="true" />
                </button>
              </td>
            </tr>
          )}
          {rows.map((r) => {
            const t = todays.get(r.id)!;
            const load = t.newCount + t.reviewCount;
            const waiting = t.plan ? t.queue.length > 0 : r.waiting;
            return (
            <tr key={r.id}>
              <th scope="row">
                <Link to={waiting ? `/decks/${r.id}/study` : `/decks/${r.id}`} className="deck-table-name">
                  {r.name}
                </Link>
              </th>
              <td className="deck-table-today">
                <TodayCell t={t} cards={r.cards} />
              </td>
              <td className={`num deck-table-time${load ? '' : ' is-zero'}`}>{load ? `~${minutesFor(load)} min` : '—'}</td>
              <td className="deck-table-review">
                <Link to={`/decks/${r.id}/study`} className="btn btn-sm" aria-label={`Review ${r.name}`}>
                  <Play size={14} aria-hidden="true" />
                  Review
                </Link>
              </td>
              <td className="deck-table-gear">
                <Link to={`/decks/${r.id}`} className="icon-btn" aria-label={`Open ${r.name}: cards and options`} title="Cards and options">
                  <Settings2 size={16} aria-hidden="true" />
                </Link>
              </td>
            </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length > 0 && <NextSevenDays days={days} />}
    </div>
  );
}
