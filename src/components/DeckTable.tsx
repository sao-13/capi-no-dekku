import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Play, Settings2 } from 'lucide-react';
import { todayKey } from '../lib/dates';
import { deckFamilyIds, parentOf, subDecksOf } from '../lib/deckStats';
import { isNewCard, itemsOf } from '../lib/srs';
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

/** A column heading that shortens on phones; screen readers always hear the full text. */
function Heading({ full, short }: { full: string; short: string }) {
  return (
    <th scope="col" className="num">
      <span className="visually-hidden">{full}</span>
      <span className="deck-table-full" aria-hidden="true">
        {full}
      </span>
      <span className="deck-table-short" aria-hidden="true">
        {short}
      </span>
    </th>
  );
}

/** Top-level decks with new and studied card counts, like a desk drawer of card boxes. */
export function DeckTable() {
  const data = useData();
  const today = todayKey();
  const rows = useMemo(() => deckCounts(data, today).filter((r) => r.parentName === null), [data, today]);
  const navigate = useNavigate();
  // With no decks yet, the tutorial deck waits here as a row and is made on the first click.
  const openTutorial = (study: boolean) => void addSampleDeck().then((deck) => navigate(study ? `/decks/${deck.id}/study` : `/decks/${deck.id}`));

  return (
    <div className="deck-table-wrap">
      <table className="deck-table">
        <thead>
          <tr>
            <th scope="col">Deck</th>
            <Heading full="New cards" short="New" />
            <Heading full="Studied cards" short="Studied" />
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
              <td className="num count-new">{TUTORIAL_CARD_COUNT}</td>
              <td className="num count-due is-zero">0</td>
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
          {rows.map((r) => (
            <tr key={r.id}>
              <th scope="row">
                <Link to={r.waiting ? `/decks/${r.id}/study` : `/decks/${r.id}`} className="deck-table-name">
                  {r.name}
                </Link>
              </th>
              <td className={`num count-new${r.newCards ? '' : ' is-zero'}`}>{r.newCards}</td>
              <td className={`num count-due${r.studied ? '' : ' is-zero'}`}>{r.studied}</td>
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
          ))}
        </tbody>
      </table>
    </div>
  );
}
