import { useEffect, useId, useMemo, useState } from 'react';
import { CircleAlert, Link2 } from 'lucide-react';
import { ConfirmDialog, Dialog } from './Dialog';
import { SignInGate } from './SignInGate';
import { cardsInDeckTree } from '../lib/deckStats';
import { nameProblem } from '../lib/nameFilter';
import { copyText, createDeckShare, refreshShares, revokeDeckShare, SHARE_NAME_MESSAGE, shareLink, useSocial, useSocialGate, type DeckShare } from '../lib/social';
import { shareTitle } from '../lib/social/share';
import { useData } from '../lib/store';
import { syncNow, useSyncStatus } from '../lib/sync';
import { typeOf } from '../lib/srs';
import { showToast } from '../lib/toast';
import type { Deck } from '../lib/types';

export function ShareDeckDialog({ open, onClose, deck }: { open: boolean; onClose: () => void; deck: Deck }) {
  return (
    <Dialog open={open} onClose={onClose} title={`Share ${deck.name}`}>
      {open && <ShareBody deck={deck} onClose={onClose} />}
    </Dialog>
  );
}

function ShareBody({ deck, onClose }: { deck: Deck; onClose: () => void }) {
  const gate = useSocialGate();
  const data = useData();
  const sync = useSyncStatus();
  const { shares } = useSocial();
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stopping, setStopping] = useState<DeckShare | null>(null);
  /** The token just made, shown at once even if the list doesn't reload. */
  const [made, setMade] = useState<string | null>(null);
  const online = gate.mode === 'online';
  const unsynced = sync.pending > 0 || sync.state !== 'synced';
  const hasImages = useMemo(() => cardsInDeckTree(data, deck.id).some((c) => typeOf(c) === 'occlusion'), [data, deck.id]);
  const listedHere = shares.filter((s) => s.deckId === deck.id);
  const mine: (DeckShare & { unlisted?: boolean })[] =
    listedHere.length || !made ? listedHere : [{ id: made, deckId: deck.id, title: shareTitle(deck.name), token: made, createdAt: '', revokedAt: null, unlisted: true }];

  const [listed, setListed] = useState(false);

  // Once per opening (and on reconnecting); sync progress shouldn't reload the list.
  useEffect(() => {
    if (!online) return;
    void refreshShares().finally(() => setListed(true));
    if (unsynced) syncNow();
  }, [online]);

  async function make() {
    if (nameProblem(shareTitle(deck.name))) {
      setError(SHARE_NAME_MESSAGE);
      return;
    }
    setBusy(true);
    setError(null);
    const result = await createDeckShare(deck.id);
    setBusy(false);
    if (!result.ok) setError(result.message);
    else setMade(result.value);
  }

  async function stop(share: DeckShare) {
    setBusy(true);
    const result = await revokeDeckShare(share.id);
    setBusy(false);
    if (!result.ok) showToast(result.message, { tone: 'error' });
  }

  const close = (
    <div className="dialog-actions">
      <button type="button" className="btn" onClick={onClose}>
        Close
      </button>
    </div>
  );

  if (gate.mode === 'guest' || gate.mode === 'unavailable') {
    return (
      <>
        <SignInGate feature="Sharing">{null}</SignInGate>
        {close}
      </>
    );
  }
  if (gate.mode === 'offline') {
    return (
      <>
        <p className="muted">You’re offline. Sharing needs the internet.</p>
        {close}
      </>
    );
  }

  return (
    <>
      <p className="muted">Anyone signed in with the link can add their own copy. Changes you make later won’t reach copies people already added.</p>
      {hasImages && <p className="muted">Image cards aren’t shared.</p>}
      {unsynced && (
        <div className="notice">
          <CircleAlert size={18} aria-hidden="true" />
          <p>Your latest changes haven’t synced yet, so the link may show an older version.</p>
        </div>
      )}
      {mine.map((share, i) => {
        const link = shareLink(share.token, share.title);
        return (
          <div className="field" key={share.id}>
            <label className="field-label" htmlFor={`${id}-${i}`}>
              Share link
            </label>
            <input id={`${id}-${i}`} className="input" value={link} readOnly onFocus={(e) => e.currentTarget.select()} />
            <div className="btn-row">
              <button type="button" className="btn btn-sm" onClick={() => void copyText(link)}>
                <Link2 size={16} aria-hidden="true" />
                Copy link
              </button>
              {!share.unlisted && (
                <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={() => setStopping(share)}>
                  Stop sharing
                </button>
              )}
            </div>
          </div>
        );
      })}
      {mine.length === 0 && (
        <div className="btn-row">
          <button type="button" className="btn btn-primary" disabled={busy || !listed} aria-describedby={error ? `${id}-error` : undefined} onClick={() => void make()}>
            <Link2 size={16} aria-hidden="true" />
            {busy ? 'Making the link...' : 'Make a share link'}
          </button>
        </div>
      )}
      {error && (
        <p className="field-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      )}
      {close}
      <ConfirmDialog
        open={stopping !== null}
        title={`Stop sharing ${stopping?.title ?? ''}?`}
        body="The link stops working. Copies people already made stay with them."
        confirmLabel="Stop sharing"
        onClose={() => setStopping(null)}
        onConfirm={() => {
          const share = stopping;
          setStopping(null);
          if (share) void stop(share);
        }}
      />
    </>
  );
}
