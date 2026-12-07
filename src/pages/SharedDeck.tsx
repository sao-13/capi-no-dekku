import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, CopyPlus, Flag, FolderOpen, Play } from 'lucide-react';
import { CardSummary } from '../components/CardContent';
import { ReportDialog, type ReportTarget } from '../components/ReportDialog';
import { SignInGate } from '../components/SignInGate';
import { plural, todayKey } from '../lib/dates';
import { planImport } from '../lib/importExport';
import { shareNameHint } from '../lib/nameFilter';
import { getSharedDeck, isToken, savePendingLink, useSocialGate, type SharedDeck as Shared } from '../lib/social';
import { prepareSharedCopy } from '../lib/social/share';
import { newSrs } from '../lib/srs';
import { getSnapshot, importData } from '../lib/store';
import { showToast } from '../lib/toast';
import type { Card } from '../lib/types';
import './DeckDetail.css';

type Load = { state: 'loading' } | { state: 'ready'; shared: Shared } | { state: 'gone' } | { state: 'error'; message: string };

export function SharedDeck() {
  const { token = '' } = useParams();
  const valid = isToken(token);
  const gate = useSocialGate();
  const [params] = useSearchParams();
  // Only a hint until the real name loads; a link that doesn't work keeps the plain heading.
  const heading = shareNameHint(params.get('d')) ?? 'Shared deck';

  const head = (
    <Link to="/decks" className="breadcrumb">
      <ArrowLeft size={16} aria-hidden="true" />
      All decks
    </Link>
  );

  if (!valid) return <Gone head={head} message="This link doesn’t work." />;
  if (gate.mode === 'guest' || gate.mode === 'unavailable') return <SharedGate head={head} heading={heading} token={token} guest={gate.mode === 'guest'} />;
  if (gate.mode === 'offline') {
    return (
      <div className="page">
        <header className="page-head">
          {head}
          <h1>{heading}</h1>
        </header>
        <p className="muted">You’re offline. Open this link again when you’re back online.</p>
      </div>
    );
  }
  return <SharedPreview key={token} token={token} head={head} heading={heading} />;
}

function Gone({ head, message }: { head: ReactNode; message: string }) {
  return (
    <div className="page">
      <header className="page-head">
        {head}
        <h1>Shared deck</h1>
      </header>
      <div className="empty">
        <FolderOpen className="empty-mark" size={28} strokeWidth={1.5} aria-hidden="true" />
        <p>{message}</p>
        <div className="btn-row">
          <Link to="/decks" className="btn">
            Go to My decks
          </Link>
        </div>
      </div>
    </div>
  );
}

function SharedGate({ head, heading, token, guest }: { head: ReactNode; heading: string; token: string; guest: boolean }) {
  const [kept] = useState(() => guest && savePendingLink('share', token));
  return (
    <div className="page">
      <header className="page-head">
        {head}
        <h1>{heading}</h1>
      </header>
      <SignInGate feature="Shared deck">{null}</SignInGate>
      {kept && <p className="muted">We’ll keep your link. Open My Friends again after signing in.</p>}
    </div>
  );
}

function SharedPreview({ token, head, heading }: { token: string; head: ReactNode; heading: string }) {
  const navigate = useNavigate();
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [added, setAdded] = useState<string | null>(null);
  const [report, setReport] = useState<ReportTarget | null>(null);

  useEffect(() => {
    let live = true;
    void getSharedDeck(token).then((result) => {
      if (!live) return;
      if (result.ok) setLoad({ state: 'ready', shared: result.value });
      else if (result.kind === 'not_found') setLoad({ state: 'gone' });
      else setLoad({ state: 'error', message: result.message });
    });
    return () => {
      live = false;
    };
  }, [token]);

  const shared = load.state === 'ready' ? load.shared : null;
  // Checked like a backup file, so the preview shows only what the copy will hold.
  const preview = useMemo(() => {
    if (!shared) return null;
    const copy = prepareSharedCopy(shared, { now: Date.now() });
    if (!copy.ok) return null;
    const today = todayKey();
    const cards: Card[] = copy.backup.cards.slice(0, 5).map((c) => ({
      id: c.id,
      deckId: c.deckId,
      type: c.type,
      front: c.front,
      back: c.back,
      ...(c.wrong && { wrong: c.wrong }),
      createdAt: c.createdAt,
      updatedAt: c.createdAt,
      progressUpdatedAt: c.createdAt,
      deletedAt: null,
      srs: newSrs(today),
    }));
    return { cards, total: copy.backup.cards.length, subDecks: copy.backup.decks.length - 1 };
  }, [shared]);

  /** The new deck's id, or null when it couldn't be added. */
  function addCopy(): string | null {
    if (!shared) return null;
    if (added) return added;
    // Fresh ids on every copy.
    const now = Date.now();
    const copy = prepareSharedCopy(shared, { now });
    if (!copy.ok) {
      showToast('This deck couldn’t be added. Try again in a moment.', { tone: 'error' });
      return null;
    }
    importData(planImport(getSnapshot().data, { kind: 'backup', backup: copy.backup, keepProgress: false }, { today: todayKey(), now }));
    setAdded(copy.deckId);
    showToast(`Added ${shared.deck.name} to your decks.`);
    return copy.deckId;
  }

  // Studying needs a copy of your own, since that's where the progress is kept.
  function study() {
    const id = addCopy();
    if (id) navigate(`/decks/${id}/study`);
  }

  if (load.state === 'gone') return <Gone head={head} message="This link doesn’t work. It may have been switched off." />;

  if (load.state === 'loading') {
    return (
      <div className="page" aria-busy="true">
        <header className="page-head">
          {head}
          <h1>{heading}</h1>
        </header>
        <span className="spinner" role="status" aria-label="Loading the shared deck" />
      </div>
    );
  }

  if (load.state === 'error' || !shared || !preview) {
    return (
      <div className="page">
        <header className="page-head">
          {head}
          <h1>Shared deck</h1>
        </header>
        <p className="field-error" role="alert">
          {load.state === 'error' ? load.message : 'Couldn’t open this link. Try again in a moment.'}
        </p>
      </div>
    );
  }

  return (
    <div className="page">
      <header className="page-head">
        {head}
        <h1>{shared.deck.name}</h1>
        {shared.deck.description && <p className="page-lede">{shared.deck.description}</p>}
        <p className="muted">
          {plural(preview.total, 'card')}
          {preview.subDecks > 0 && `, ${plural(preview.subDecks, 'sub deck')}`}
        </p>
      </header>

      {preview.cards.length > 0 && (
        <section className="section" aria-labelledby="shared-preview">
          <div className="section-head">
            <h2 id="shared-preview">First cards</h2>
          </div>
          <ol className="card-list">
            {preview.cards.map((card) => (
              <li className="card-row" key={card.id}>
                <CardSummary card={card} />
              </li>
            ))}
          </ol>
        </section>
      )}

      <div className="section">
        <p className="muted">You’ll get your own copy. Your progress starts fresh.</p>
        <div className="btn-row">
          {preview.total > 0 && (
            <button type="button" className="btn btn-primary btn-lg" onClick={study}>
              <Play size={18} aria-hidden="true" />
              Study this deck
            </button>
          )}
          <button type="button" className="btn btn-lg" disabled={added !== null} onClick={() => addCopy()}>
            <CopyPlus size={18} aria-hidden="true" />
            Add a copy to my decks
          </button>
          <button type="button" className="btn btn-quiet" onClick={() => setReport({ kind: 'deck_share', ref: null, token, name: shared.deck.name })}>
            <Flag size={16} aria-hidden="true" />
            Report
          </button>
        </div>
        {added && (
          <p role="status">
            Added to your decks. <Link to={`/decks/${added}`}>Open the deck</Link>
          </p>
        )}
      </div>
      <ReportDialog open={report !== null} onClose={() => setReport(null)} target={report} />
    </div>
  );
}
