import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, CopyPlus, Download, FolderOpen, FolderPlus, ListChecks, NotebookPen, PenLine, Pencil, Play, RotateCcw, Search, Share2, Trash2, Upload } from 'lucide-react';
import { CardRow } from '../components/CardRow';
import { EmptyState } from '../components/EmptyState';
import { ConfirmDialog } from '../components/Dialog';
import { DeckFormDialog } from '../components/DeckFormDialog';
import { ImportDialog } from '../components/ImportDialog';
import { ShareDeckDialog } from '../components/ShareDeckDialog';
import { useAccount } from '../lib/auth';
import { exportDecks } from '../lib/importExport';
import { deckCounts } from '../components/DeckTable';
import { DeckTiles } from '../components/DeckTiles';
import { createDeck, deleteCard, deleteDeck, resetCards, restoreCard, restoreSchedules, updateDeck, useData } from '../lib/store';
import { cardsInDeck, cardsInDeckTree, parentOf, subDecksOf, summarizeDeck } from '../lib/deckStats';
import { CATEGORY_LABEL, cardCategory, isNewCard, latestGrades, TYPE_LABEL, typeOf, type CardCategory } from '../lib/srs';
import { plural, todayKey } from '../lib/dates';
import { showToast } from '../lib/toast';
import type { CardType } from '../lib/types';
import './DeckDetail.css';

/** Parent and sub decks share this route; a fresh page per deck keeps filters and a half-written card from carrying over. */
export function DeckDetail() {
  const { deckId = '' } = useParams();
  return <DeckPage key={deckId} deckId={deckId} />;
}

function DeckPage({ deckId }: { deckId: string }) {
  const data = useData();
  const navigate = useNavigate();
  const deck = data.decks.find((d) => d.id === deckId);
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [addingSub, setAddingSub] = useState(false);
  const [importing, setImporting] = useState(false);
  const [sharing, setSharing] = useState(false);
  const account = useAccount();
  const [filter, setFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<CardCategory | 'all'>('all');
  const [typeFilter, setTypeFilter] = useState<CardType | 'all'>('all');

  // The card list shows the deck's own cards; counts, review and reset cover its sub decks too.
  const cards = useMemo(() => cardsInDeck(data, deckId), [data, deckId]);
  const familyCards = useMemo(() => cardsInDeckTree(data, deckId), [data, deckId]);
  const summary = useMemo(() => summarizeDeck(data, deckId), [data, deckId]);
  const subs = useMemo(() => {
    const ids = new Set(subDecksOf(data, deckId).map((d) => d.id));
    return deckCounts(data, todayKey()).filter((r) => ids.has(r.id));
  }, [data, deckId]);
  const grades = useMemo(() => latestGrades(data.reviews), [data.reviews]);
  const categories = useMemo(() => new Map(cards.map((c) => [c.id, cardCategory(c, grades)])), [cards, grades]);
  const visibleCards = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return cards.filter(
      (c) =>
        (!q || c.front.toLowerCase().includes(q) || c.back.toLowerCase().includes(q)) &&
        (categoryFilter === 'all' || categories.get(c.id) === categoryFilter) &&
        (typeFilter === 'all' || typeOf(c) === typeFilter),
    );
  }, [cards, filter, categoryFilter, typeFilter, categories]);
  const filtering = filter.trim() !== '' || categoryFilter !== 'all' || typeFilter !== 'all';

  if (!deck) {
    return (
      <div className="page">
        <EmptyState
          icon={FolderOpen}
          title="This deck isn't here anymore"
          headingLevel="h1"
          actions={
            <Link to="/decks" className="btn">
              See all decks
            </Link>
          }
        >
          It may have been deleted, or the link is from a different browser. Decks are saved on the device where you
          made them.
        </EmptyState>
      </div>
    );
  }

  const parent = parentOf(data, deck);
  const isEmpty = cards.length === 0 && subs.length === 0;
  const doomed = [subs.length > 0 && plural(subs.length, 'sub deck'), summary.total > 0 && plural(summary.total, 'card')]
    .filter(Boolean)
    .join(' and ');

  const focusCardsHeading = () => requestAnimationFrame(() => document.getElementById('cards-heading')?.focus());

  function clearFilters() {
    setFilter('');
    setCategoryFilter('all');
    setTypeFilter('all');
    focusCardsHeading();
  }

  return (
    <div className="page">
      <header className="page-head deck-head">
        {parent ? (
          <Link to={`/decks/${parent.id}`} className="breadcrumb">
            <ArrowLeft size={16} aria-hidden="true" />
            {parent.name}
          </Link>
        ) : (
          <Link to="/decks" className="breadcrumb">
            <ArrowLeft size={16} aria-hidden="true" />
            All decks
          </Link>
        )}
        <div className="deck-title-row">
          <h1>{deck.name}</h1>
          <div className="btn-row deck-admin">
            <button type="button" className="btn btn-quiet" onClick={() => setEditing(true)}>
              <Pencil size={16} aria-hidden="true" />
              Edit details
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setImporting(true)}>
              <Upload size={16} aria-hidden="true" />
              Import cards
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => void exportDecks(data, deck.id)}>
              <Download size={16} aria-hidden="true" />
              Export deck
            </button>
            {account.status !== 'unavailable' && (
              <button type="button" className="btn btn-quiet" onClick={() => setSharing(true)}>
                <Share2 size={16} aria-hidden="true" />
                Share deck
              </button>
            )}
            {summary.studied > 0 && (
              <button type="button" className="btn btn-quiet" onClick={() => setConfirmingReset(true)}>
                <RotateCcw size={16} aria-hidden="true" />
                Reset studied cards
              </button>
            )}
            <button type="button" className="btn btn-quiet btn-danger" onClick={() => setConfirmingDelete(true)}>
              <Trash2 size={16} aria-hidden="true" />
              Delete deck
            </button>
          </div>
        </div>
        {deck.description && <p className="page-lede">{deck.description}</p>}
        <p className="deck-summary">
          {summary.total === 0
            ? 'No cards yet.'
            : `${plural(summary.total, 'card')}. ${summary.fresh} new, ${summary.studied} studied.`}
        </p>
        {!isEmpty && (
          <div className="btn-row deck-actions">
            {summary.total > 0 && (
              <>
                <Link to={`/decks/${deck.id}/study`} className="btn btn-primary btn-lg">
                  <Play size={16} aria-hidden="true" />
                  Review
                </Link>
                <Link to={`/decks/${deck.id}/quiz`} className="btn btn-lg">
                  <ListChecks size={16} aria-hidden="true" />
                  Take a quiz
                </Link>
              </>
            )}
            {!parent && (
              <button type="button" className="btn btn-lg" onClick={() => setAddingSub(true)}>
                <FolderPlus size={16} aria-hidden="true" />
                Add a sub deck
              </button>
            )}
            <Link to={`/studio?deck=${deck.id}`} className="btn btn-lg">
              <PenLine size={16} aria-hidden="true" />
              Edit cards at Card studio
            </Link>
          </div>
        )}
      </header>

      {isEmpty && (
        <section className="deck-start-wrap" aria-labelledby="deck-start-heading">
          <div className="deck-start-intro">
            <h2 id="deck-start-heading">Start your deck</h2>
            <p className="muted">{parent ? 'Add the first cards to this sub deck.' : 'Split it into sub decks, or go straight to writing cards.'}</p>
          </div>
          <div className={`deck-start${parent ? ' is-single' : ''}`}>
            {!parent && (
              <button type="button" className="deck-start-tile" onClick={() => setAddingSub(true)}>
                <span className="deck-start-icon" aria-hidden="true">
                  <FolderPlus size={28} strokeWidth={1.75} />
                </span>
                <span className="deck-start-name">Add a sub deck</span>
                <span className="deck-start-desc">Group cards by chapter or topic.</span>
              </button>
            )}
            <Link to={`/studio?deck=${deck.id}`} className="deck-start-tile">
              <span className="deck-start-icon" aria-hidden="true">
                <CopyPlus size={28} strokeWidth={1.75} />
              </span>
              <span className="deck-start-name">Add cards</span>
              <span className="deck-start-desc">Write them in Card studio, or make them from your notes.</span>
            </Link>
          </div>
        </section>
      )}

      {subs.length > 0 && (
        <section className="section" aria-labelledby="subdecks-heading">
          <div className="section-head">
            <h2 id="subdecks-heading">Sub decks</h2>
          </div>
          <DeckTiles rows={subs} />
        </section>
      )}

      {!isEmpty && (
        <section className="section" aria-labelledby="cards-heading">
          <div className="section-head deck-cards-head">
            <h2 id="cards-heading" tabIndex={-1}>
              Cards
            </h2>
            {(cards.length > 6 || filtering) && (
              <div className="card-filters">
                <label className="search-field">
                  <Search size={16} aria-hidden="true" />
                  <span className="visually-hidden">Filter cards</span>
                  <input
                    className="input"
                    type="search"
                    placeholder="Filter cards"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                  />
                </label>
                <label className="visually-hidden" htmlFor="card-filter-category">
                  Category
                </label>
                <select
                  id="card-filter-category"
                  className="select"
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value as CardCategory | 'all')}
                >
                  <option value="all">All categories</option>
                  {(Object.keys(CATEGORY_LABEL) as CardCategory[]).map((k) => (
                    <option key={k} value={k}>
                      {CATEGORY_LABEL[k]}
                    </option>
                  ))}
                </select>
                <label className="visually-hidden" htmlFor="card-filter-type">
                  Card type
                </label>
                <select
                  id="card-filter-type"
                  className="select"
                  value={typeFilter}
                  onChange={(e) => setTypeFilter(e.target.value as CardType | 'all')}
                >
                  <option value="all">All types</option>
                  {(Object.keys(TYPE_LABEL) as CardType[]).map((k) => (
                    <option key={k} value={k}>
                      {TYPE_LABEL[k]}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          {cards.length === 0 ? (
            <EmptyState icon={NotebookPen} title="This deck has no cards">
              Its sub decks hold the cards. To add some here, open Card studio: write cards, or highlight your notes and turn
              them into cards as you read.
            </EmptyState>
          ) : visibleCards.length === 0 ? (
            <div className="card-filter-empty">
              <p className="muted">
                {categoryFilter === 'all' && typeFilter === 'all' ? `No cards contain "${filter}".` : 'No cards match these filters.'}
              </p>
              <button type="button" className="btn btn-sm" onClick={clearFilters}>
                Clear filters
              </button>
            </div>
          ) : (
            <ol className="card-list">
              {visibleCards.map((card) => (
                <CardRow
                  key={card.id}
                  card={card}
                  category={categories.get(card.id) ?? 'new'}
                  onReset={() => {
                    const previous = resetCards([card.id]);
                    if (previous.length)
                      showToast('Card reset to new.', { action: { label: 'Undo', onClick: () => restoreSchedules(previous) } });
                  }}
                  onDelete={() => {
                    const removed = deleteCard(card.id);
                    if (removed) showToast('Card deleted.', { action: { label: 'Undo', onClick: () => restoreCard(removed) } });
                    // The row and its button are gone; keep keyboard users anchored in the card list.
                    requestAnimationFrame(() => document.getElementById('cards-heading')?.focus());
                  }}
                />
              ))}
            </ol>
          )}
        </section>
      )}

      <ImportDialog open={importing} onClose={() => setImporting(false)} deckId={deck.id} />
      {account.status !== 'unavailable' && <ShareDeckDialog open={sharing} onClose={() => setSharing(false)} deck={deck} />}
      <DeckFormDialog
        open={editing}
        mode="edit"
        initial={{ name: deck.name, description: deck.description }}
        onClose={() => setEditing(false)}
        onSubmit={(values) => {
          updateDeck(deck.id, values);
          setEditing(false);
          showToast('Deck details saved.');
        }}
      />
      <DeckFormDialog
        open={addingSub}
        mode="create"
        title="New sub deck"
        onClose={() => setAddingSub(false)}
        onSubmit={(values) => {
          const sub = createDeck({ ...values, parentId: deck.id });
          setAddingSub(false);
          navigate(`/decks/${sub.id}`);
        }}
      />
      <ConfirmDialog
        open={confirmingDelete}
        title={`Delete "${deck.name}"?`}
        body={
          doomed
            ? `Its ${doomed} will be deleted too. Your study history stays in your streak and activity grid. This can't be undone.`
            : "This can't be undone."
        }
        confirmLabel="Delete deck"
        onClose={() => setConfirmingDelete(false)}
        onConfirm={() => {
          deleteDeck(deck.id);
          showToast(`Deleted "${deck.name}".`);
          navigate(parent ? `/decks/${parent.id}` : '/decks', { replace: true });
        }}
      />
      <ConfirmDialog
        open={confirmingReset}
        title={`Reset ${plural(summary.studied, 'studied card')} to new?`}
        body="They will be asked as new cards again. Your streak, EXP and activity history stay as they are."
        confirmLabel="Reset cards"
        cancelLabel="Cancel"
        onClose={() => setConfirmingReset(false)}
        onConfirm={() => {
          const previous = resetCards(familyCards.filter((c) => !isNewCard(c)).map((c) => c.id));
          setConfirmingReset(false);
          showToast(`${plural(previous.length, 'card')} reset to new.`);
          // The button that opened the dialog is gone now that nothing is studied.
          focusCardsHeading();
        }}
      />
    </div>
  );
}
