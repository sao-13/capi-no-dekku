import type { CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { Play } from 'lucide-react';
import { plural } from '../lib/dates';
import type { DeckCounts } from './DeckTable';
import './DeckTiles.css';

/** One of the 8 --deck-N colours, fixed by the deck's id so it never changes. */
function bandColour(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return `var(--deck-${(Math.abs(hash) % 8) + 1})`;
}

/** Decks as folder tiles. The whole tile opens the deck; Review is a separate link on top of it. */
export function DeckTiles({ rows, showParent = false }: { rows: DeckCounts[]; showParent?: boolean }) {
  return (
    <div className="deck-tiles-wrap">
      <ul className="deck-tiles">
        {rows.map((r) => (
          <li key={r.id} className="deck-tile" style={{ '--deck-band': bandColour(r.id) } as CSSProperties}>
            <span className="deck-tile-band" aria-hidden="true" />
            <div className="deck-tile-body">
              <h3 className="deck-tile-name">
                <Link to={`/decks/${r.id}`} className="deck-tile-link">
                  {r.name}
                </Link>
              </h3>
              {showParent && r.parentName && <p className="deck-tile-parent">in {r.parentName}</p>}
              <div className="deck-tile-foot">
                <p className="deck-tile-meta">
                  {plural(r.cards, 'card')}
                  {r.subDecks > 0 && <>, {plural(r.subDecks, 'sub deck')}</>}
                </p>
                <Link to={`/decks/${r.id}/study`} className="btn btn-sm deck-tile-review" aria-label={`Review ${r.name}`}>
                  <Play size={14} aria-hidden="true" />
                  Review
                </Link>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
