import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { CircleAlert } from 'lucide-react';
import { saveDisplayName, sendSignInLink, signInWithGoogle, signOut, statusText, useAccount, type SignInResult } from '../lib/auth';
import { getHeldItems, syncNow, useSyncStatus, type HeldItem, type HeldReason } from '../lib/sync';
import { DEFAULT_NAME, SERVER_DEFAULT_NAME, shownName, useProfile } from '../lib/profile';
import { formatAgo, plural } from '../lib/dates';
import { showToast } from '../lib/toast';
import './AccountSection.css';

const LINK_ERRORS: Record<Extract<SignInResult, { ok: false }>['reason'], string> = {
  offline: "You're offline. Connect to the internet to get a sign-in link.",
  rate_limited: 'Too many links were sent just now. Wait a minute and try again.',
  invalid_email: 'Check the email address.',
  other: "Couldn't send the link. Try again in a moment.",
};

const HELD_REASONS: Record<HeldReason, string> = {
  too_large: 'too long',
  invalid: 'not accepted',
  parent_missing: 'not accepted',
  limit: 'limit reached',
  foreign: 'belongs to another account',
};

function syncedAgo(ts: number, now: number): string {
  const minutes = Math.floor((now - ts) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${plural(minutes, 'minute')} ago`;
  const ago = formatAgo(ts);
  if (ago === 'Today') return `${plural(Math.floor(minutes / 60), 'hour')} ago`;
  return ago === 'Yesterday' ? 'yesterday' : ago;
}

function useOnline() {
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return online;
}

function NameField({ hint, onDone }: { hint?: string; onDone: () => void }) {
  const profile = useProfile();
  // The server's default is no name, so the box starts empty and shows DEFAULT_NAME as its placeholder.
  const saved = profile.displayName === SERVER_DEFAULT_NAME ? '' : profile.displayName;
  const [value, setValue] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const id = useId();

  // The account's own name arrives after sign-in.
  useEffect(() => setValue(saved), [saved]);

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    const result = await saveDisplayName(value);
    setSaving(false);
    if (result.ok) {
      setError(null);
      showToast('Name saved.');
      onDone();
    } else {
      setError(result.message);
    }
  }

  const describedBy = [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <form
      className="field account-form"
      onSubmit={save}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) onDone();
      }}
      noValidate
    >
      <label className="field-label" htmlFor={`${id}-name`}>
        Your name
      </label>
      <div className="account-inline">
        <input
          id={`${id}-name`}
          className="input"
          value={value}
          placeholder={DEFAULT_NAME}
          maxLength={80}
          autoComplete="nickname"
          autoFocus
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          onChange={(e) => setValue(e.target.value)}
        />
        <button type="submit" className="btn" disabled={saving}>
          {saving ? 'Saving...' : 'Save name'}
        </button>
        <button type="button" className="btn btn-quiet" onClick={onDone}>
          Cancel
        </button>
      </div>
      {hint && (
        <p className="field-hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
      {error && (
        <p className="field-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/** `returnTo`: the path sign-in comes back to (the site root when left out). */
export function SignInForm({ heading = 'Sign in to back up and sync your decks', returnTo }: { heading?: string; returnTo?: string }) {
  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [opening, setOpening] = useState(false);
  const [googleError, setGoogleError] = useState<string | null>(null);
  const id = useId();

  // Coming back from Google with the Back button restores this page as it was left.
  useEffect(() => {
    const reset = (event: PageTransitionEvent) => event.persisted && setOpening(false);
    window.addEventListener('pageshow', reset);
    return () => window.removeEventListener('pageshow', reset);
  }, []);

  async function google() {
    setOpening(true);
    setGoogleError(null);
    const result = await signInWithGoogle(returnTo);
    // Success leaves the page for Google, so the button stays busy.
    if (!result.ok) {
      setOpening(false);
      setGoogleError(result.reason === 'offline' ? "You're offline. Connect to the internet to sign in." : "Couldn't open Google sign-in. Try again in a moment.");
    }
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    setSending(true);
    setError(null);
    const result = await sendSignInLink(email, returnTo);
    setSending(false);
    if (result.ok) setSent(true);
    else {
      setSent(false);
      setError(LINK_ERRORS[result.reason]);
    }
  }

  return (
    <form className="field account-form" onSubmit={send} noValidate aria-labelledby={`${id}-heading`}>
      <h3 id={`${id}-heading`}>{heading}</h3>
      <div className="btn-row">
        <button type="button" className="btn btn-primary" onClick={() => void google()} disabled={opening}>
          {opening ? 'Opening Google...' : 'Continue with Google'}
        </button>
      </div>
      {googleError && (
        <p className="field-error" role="alert">
          {googleError}
        </p>
      )}
      <label className="field-label" htmlFor={`${id}-email`}>
        Or get a sign-in link by email
      </label>
      <div className="account-inline">
        <input
          id={`${id}-email`}
          className="input"
          type="email"
          autoComplete="email"
          inputMode="email"
          value={email}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(e) => setEmail(e.target.value)}
        />
        <button type="submit" className="btn" disabled={sending}>
          {sending ? 'Sending...' : 'Email me a sign-in link'}
        </button>
      </div>
      {error && (
        <p className="field-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      )}
      <div role="status">
        {sent && (
          <div className="notice">
            <div>
              <p>Check your email for a link from Capi’s Deck. Open it in this browser.</p>
              <p className="muted">On a phone, open the link in the same browser you're using now.</p>
            </div>
          </div>
        )}
      </div>
      <p className="muted">
        <Link to="/privacy">How Capi’s Deck uses your data</Link>
      </p>
    </form>
  );
}

/** The status line under the account name, plus anything waiting or held back. */
function SyncDetails() {
  const status = useSyncStatus();
  const [held, setHeld] = useState<HeldItem[]>([]);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let live = true;
    if (status.held > 0) void getHeldItems(5).then((items) => live && setHeld(items));
    else setHeld([]);
    return () => {
      live = false;
    };
  }, [status.held]);

  const parts = [statusText(status), status.lastSyncedAt !== null ? `last synced ${syncedAgo(status.lastSyncedAt, Math.max(now, status.lastSyncedAt))}` : null].filter(Boolean);
  return (
    <>
      {parts.length > 0 && <p className="account-line">{parts.join(' · ')}</p>}
      {status.pending > 0 && <p className="account-line">{plural(status.pending, 'change')} waiting</p>}
      {status.held > 0 && (
        <div className="account-line">
          <p>{plural(status.held, 'item')} can't sync</p>
          <ul className="account-held">
            {held.map((item) => (
              <li key={`${item.table}:${item.recordId}`}>
                {item.label || 'Untitled'}: {HELD_REASONS[item.reason]}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** Top of Customizations: who you are, sync state, and sign-in or sign-out. */
export function AccountSection() {
  const account = useAccount();
  const status = useSyncStatus();
  const profile = useProfile();
  const online = useOnline();
  const [editing, setEditing] = useState(false);
  const editRef = useRef<HTMLButtonElement>(null);
  const name = shownName(profile);
  const initial = (Array.from(name)[0] ?? '').toUpperCase();
  const blocked = account.status === 'signed-in' && status.state === 'blocked';

  function stopEditing() {
    setEditing(false);
    requestAnimationFrame(() => editRef.current?.focus());
  }

  return (
    <section className="cz-card account" id="account" aria-labelledby="account-heading">
      <h2 id="account-heading" className="visually-hidden">
        Account
      </h2>
      <div className="account-id">
        <span className="account-avatar" aria-hidden="true">
          {initial}
        </span>
        <div className="account-who">
          <p className="account-name">{name}</p>
          {account.status === 'signed-in' && <p className="account-line">{account.email}</p>}
          {account.status === 'signed-in' && !blocked && <SyncDetails />}
          {account.status === 'guest' && <p className="account-line">Guest · your decks stay in this browser</p>}
          {account.status === 'unavailable' && <p className="account-line">Accounts aren't switched on in this version, so everything stays in this browser.</p>}
        </div>
      </div>

      {blocked && (
        <div className="notice is-error" role="alert">
          <CircleAlert size={18} aria-hidden="true" />
          <p>This browser's decks are linked to a different account. Sign out, then sign in with that account to keep syncing.</p>
        </div>
      )}

      {editing ? (
        <NameField hint={account.status === 'guest' ? 'Only shown to friends once you sign in.' : undefined} onDone={stopEditing} />
      ) : (
        <div className="btn-row">
          {!blocked && (
            <button ref={editRef} type="button" className="btn btn-sm" onClick={() => setEditing(true)}>
              Edit name
            </button>
          )}
          {account.status === 'signed-in' && !blocked && (
            <button type="button" className="btn btn-sm" onClick={syncNow} disabled={status.state === 'syncing' || !online}>
              Sync now
            </button>
          )}
          {account.status === 'signed-in' && (
            <button type="button" className="btn btn-sm" onClick={() => void signOut()} title="Your decks stay in this browser">
              Sign out
            </button>
          )}
        </div>
      )}

      {account.status === 'guest' && <SignInForm />}
    </section>
  );
}
