import { useEffect, useId, useState, type FormEvent } from 'react';
import { CircleAlert } from 'lucide-react';
import { saveDisplayName, sendSignInLink, signOut, statusText, useAccount, type SignInResult } from '../lib/auth';
import { getHeldItems, syncNow, useSyncStatus, type HeldItem, type HeldReason } from '../lib/sync';
import { DEFAULT_NAME, useProfile } from '../lib/profile';
import { formatAgo, plural } from '../lib/dates';
import { showToast } from '../lib/toast';
import './AccountSection.css';

/** Google sign-in isn't built; flip this only once it is. */
const SHOW_GOOGLE = false;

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

function NameField({ hint }: { hint?: string }) {
  const profile = useProfile();
  const [value, setValue] = useState(profile.displayName);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const id = useId();

  // The account's own name arrives after sign-in.
  useEffect(() => setValue(profile.displayName), [profile.displayName]);

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    const result = await saveDisplayName(value);
    setSaving(false);
    if (result.ok) {
      setError(null);
      showToast('Name saved.');
    } else {
      setError(result.message);
    }
  }

  const describedBy = [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <form className="field account-form" onSubmit={save} noValidate>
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
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          onChange={(e) => setValue(e.target.value)}
        />
        <button type="submit" className="btn" disabled={saving}>
          {saving ? 'Saving...' : 'Save name'}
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

function SignInForm() {
  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const id = useId();

  async function send(event: FormEvent) {
    event.preventDefault();
    setSending(true);
    setError(null);
    const result = await sendSignInLink(email);
    setSending(false);
    if (result.ok) setSent(true);
    else {
      setSent(false);
      setError(LINK_ERRORS[result.reason]);
    }
  }

  return (
    <form className="field account-form" onSubmit={send} noValidate aria-labelledby={`${id}-heading`}>
      <h3 id={`${id}-heading`}>Sign in to back up and sync your decks</h3>
      <label className="field-label" htmlFor={`${id}-email`}>
        Email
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
        <button type="submit" className="btn btn-primary" disabled={sending}>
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
      {SHOW_GOOGLE && (
        <div className="btn-row">
          <button type="button" className="btn" disabled>
            Continue with Google
          </button>
          <span className="muted">Coming later</span>
        </div>
      )}
    </form>
  );
}

function SyncDetails() {
  const status = useSyncStatus();
  const online = useOnline();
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

  const text = statusText(status);
  return (
    <div className="account-sync">
      {text && <p>{text}</p>}
      {status.lastSyncedAt !== null && <p className="muted">Last synced {syncedAgo(status.lastSyncedAt, Math.max(now, status.lastSyncedAt))}</p>}
      {status.pending > 0 && <p className="muted">{plural(status.pending, 'change')} waiting</p>}
      {status.held > 0 && (
        <div>
          <p>{plural(status.held, 'item')} can't sync</p>
          <ul className="account-held">
            {held.map((item) => (
              <li key={`${item.table}:${item.recordId}`} className="muted">
                {item.label || 'Untitled'}: {HELD_REASONS[item.reason]}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="btn-row">
        <button type="button" className="btn btn-sm" onClick={syncNow} disabled={status.state === 'syncing' || !online}>
          Sync now
        </button>
      </div>
    </div>
  );
}

function SignOutButton() {
  return (
    <div className="field">
      <div className="btn-row">
        <button type="button" className="btn btn-quiet" onClick={() => void signOut()}>
          Sign out
        </button>
      </div>
      <p className="field-hint">Signing out keeps your decks in this browser.</p>
    </div>
  );
}

/** Top of Customizations: guest name, sign-in, and sync details once signed in. */
export function AccountSection() {
  const account = useAccount();
  const status = useSyncStatus();

  return (
    <section className="section account" id="account" aria-labelledby="account-heading">
      <div className="section-head">
        <h2 id="account-heading">Account</h2>
      </div>

      {account.status === 'unavailable' && (
        <>
          <p className="muted">Accounts aren't switched on in this version, so everything stays in this browser.</p>
          <NameField />
        </>
      )}

      {account.status === 'guest' && (
        <>
          <p>You're studying as a guest. Your decks stay in this browser.</p>
          <NameField hint="Only shown to friends once you sign in." />
          <SignInForm />
        </>
      )}

      {account.status === 'signed-in' && (
        <>
          <p>Signed in as {account.email}.</p>
          {status.state === 'blocked' ? (
            <div className="notice is-error" role="alert">
              <CircleAlert size={18} aria-hidden="true" />
              <p>This browser's decks are linked to a different account. Sign out, then sign in with that account to keep syncing.</p>
            </div>
          ) : (
            <>
              <NameField />
              <SyncDetails />
            </>
          )}
          <SignOutButton />
        </>
      )}
    </section>
  );
}
