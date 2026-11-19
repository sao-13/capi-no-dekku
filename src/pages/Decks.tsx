import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { BookOpen, Download, Layers, PenLine, Plus, Search, Upload } from 'lucide-react';
import { EmptyState } from '../components/EmptyState';
import { deckCounts } from '../components/DeckTable';
import { DeckTiles } from '../components/DeckTiles';
import { DeckFormDialog } from '../components/DeckFormDialog';
import { ImportDialog } from '../components/ImportDialog';
import { createDeck, useData } from '../lib/store';
import { addSampleDeck } from '../lib/sample';
import { plural, todayKey } from '../lib/dates';
import { exportDecks } from '../lib/importExport';

export function Decks() {
  const data = useData();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState('');
  const [importing, setImporting] = useState(false);
  const creating = params.get('new') === '1';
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
              <button type="button" className="btn" onClick={() => setImporting(true)}>
                <Upload size={16} aria-hidden="true" />
                Import
              </button>
              <button type="button" className="btn" onClick={() => void exportDecks(data)}>
                <Download size={16} aria-hidden="true" />
                Export all
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setParams({ new: '1' })}>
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
              <button type="button" className="btn btn-primary" onClick={() => setParams({ new: '1' })}>
                <Plus size={16} aria-hidden="true" />
                New deck
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  const deck = addSampleDeck();
                  navigate(`/decks/${deck.id}`);
                }}
              >
                <BookOpen size={16} aria-hidden="true" />
                Try a sample deck
              </button>
              <button type="button" className="btn" onClick={() => setImporting(true)}>
                <Upload size={16} aria-hidden="true" />
                Import
              </button>
            </>
          }
        >
          A deck is a set of cards on one subject, like a chapter or an exam. Start one from scratch, or open a
          sample deck of literary terms to see how studying works.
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

      <ImportDialog open={importing} onClose={() => setImporting(false)} />
      <DeckFormDialog
        open={creating}
        mode="create"
        onClose={closeDialog}
        onSubmit={(values) => {
          const deck = createDeck(values);
          navigate(`/decks/${deck.id}`, { replace: true });
        }}
      />
    </div>
  );
}
