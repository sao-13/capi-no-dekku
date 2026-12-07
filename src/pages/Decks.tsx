import { useMemo, useState, type MouseEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { BookOpen, Download, Layers, PenLine, Plus, Search, Upload } from 'lucide-react';
import { EmptyState } from '../components/EmptyState';
import { deckCounts } from '../components/DeckTable';
import { DeckTiles } from '../components/DeckTiles';
import { DeckFlow } from '../components/DeckFlow';
import { useData } from '../lib/store';
import { addSampleDeck } from '../lib/sample';
import { plural, todayKey } from '../lib/dates';
import { exportDecks } from '../lib/importExport';

export function Decks() {
  const data = useData();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState('');
  const [importing, setImporting] = useState(false);
  /** The button the deck window pops out of. */
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const creating = params.get('new') === '1';
  const startNew = (e: MouseEvent<HTMLElement>) => {
    setOpener(e.currentTarget);
    setParams({ new: '1' });
  };
  const startImport = (e: MouseEvent<HTMLElement>) => {
    setOpener(e.currentTarget);
    setImporting(true);
  };
  const today = todayKey();
  const counts = useMemo(() => deckCounts(data, today), [data, today]);
  const topLevel = counts.filter((r) => r.parentName === null);
  const q = query.trim().toLowerCase();
  // Searching also finds sub decks; otherwise they live inside their parent.
  const tiles = q ? counts.filter((r) => r.name.toLowerCase().includes(q)) : topLevel;

  const closeDialog = () => setParams({}, { replace: true });

  return (
    <div className="page">
      <header className="page-head">
        <div className="page-head-row">
          <h1>My decks</h1>
          {data.decks.length > 0 && (
            <div className="btn-row">
              <Link to="/studio" className="btn">
                <PenLine size={16} aria-hidden="true" />
                Card studio
              </Link>
              <button type="button" className="btn" onClick={startImport}>
                <Upload size={16} aria-hidden="true" />
                Import
              </button>
              <button type="button" className="btn" onClick={() => void exportDecks(data)}>
                <Download size={16} aria-hidden="true" />
                Export all
              </button>
              <button type="button" className="btn btn-primary" onClick={startNew}>
                <Plus size={16} aria-hidden="true" />
                New deck
              </button>
            </div>
          )}
        </div>
      </header>

      {data.decks.length === 0 ? (
        <EmptyState
          icon={Layers}
          title="No decks yet"
          actions={
            <>
              <button type="button" className="btn btn-primary" onClick={startNew}>
                <Plus size={16} aria-hidden="true" />
                New deck
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => void addSampleDeck().then((deck) => navigate(`/decks/${deck.id}/study`))}
              >
                <BookOpen size={16} aria-hidden="true" />
                Try the tutorial deck
              </button>
              <button type="button" className="btn" onClick={startImport}>
                <Upload size={16} aria-hidden="true" />
                Import
              </button>
            </>
          }
        >
          A deck is a set of cards on one subject, like a chapter or an exam. Start one from scratch, or try the
          chemistry tutorial deck, where Capi shows you how each kind of card works.
        </EmptyState>
      ) : (
        <section className="section" aria-labelledby="deck-list-heading">
          <div className="section-head decks-head">
            <h2 id="deck-list-heading">{plural(topLevel.length, 'deck')}</h2>
            <label className="search-field">
              <Search size={16} aria-hidden="true" />
              <span className="visually-hidden">Search decks by name</span>
              <input
                className="input"
                type="search"
                placeholder="Search decks by name"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
          </div>

          {tiles.length ? (
            <DeckTiles rows={tiles} showParent />
          ) : (
            <p className="muted deck-tiles-empty">No deck names contain “{query.trim()}”.</p>
          )}
        </section>
      )}

      <DeckFlow kind="import" open={importing} opener={opener} onClose={() => setImporting(false)} />
      <DeckFlow kind="new" open={creating} opener={opener} onClose={closeDialog} />
    </div>
  );
}
