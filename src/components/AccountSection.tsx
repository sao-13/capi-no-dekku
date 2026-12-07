import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { CircleAlert, Lock, ShieldCheck } from 'lucide-react';
import { saveDisplayName, sendSignInLink, signInWithGoogle, signInWithGoogleIdToken, signOut, statusText, useAccount, type SignInResult } from '../lib/auth';
import { GOOGLE_CLIENT_ID } from '../lib/backend';
import { loadGoogleIdentity, makeNonce, type GoogleId } from '../lib/googleSignIn';
import { getHeldItems, syncNow, useSyncStatus, type HeldItem, type HeldReason } from '../lib/sync';
import { DEFAULT_NAME, SERVER_DEFAULT_NAME, shownName, useProfile } from '../lib/profile';
import { formatAgo, plural } from '../lib/dates';
import { BODY, PALETTE } from './capiSprite';
import { PixelSprite } from './Doodles';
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

function NameField({ onDone }: { onDone: () => void }) {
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
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(e) => setValue(e.target.value)}
        />
        <button type="submit" className="btn" disabled={saving}>
          {saving ? 'Saving...' : 'Save name'}
        </button>
        <button type="button" className="btn btn-quiet" onClick={onDone}>
          Cancel
        </button>
      </div>
      {error && (
        <p className="field-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

const GOOGLE_ERRORS = {
  offline: "You're offline. Connect to the internet to sign in.",
  other: "Couldn't sign in with Google. Try again in a moment.",
};

const GIS_BUTTON = { type: 'standard', theme: 'outline', size: 'large', text: 'continue_with', shape: 'rectangular', logo_alignment: 'center', locale: 'en' };

function GoogleLogo() {
  return (
    <svg className="gbtn-logo" viewBox="0 0 48 48" width="18" height="18" aria-hidden="true">
      <path className="g-red" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path className="g-blue" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path className="g-yellow" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path className="g-green" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

/**
 * Google's own button (Google Identity Services) when it can load: sign-in happens on this page, so
 * Google names this site. Otherwise our look-alike, which goes through Supabase's redirect.
 */
function GoogleButton({ returnTo }: { returnTo?: string }) {
  const online = useOnline();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const errorId = useId();
  const gis = GOOGLE_CLIENT_ID !== null && online && !failed;

  // Coming back from Google with the Back button restores this page as it was left.
  useEffect(() => {
    const reset = (event: PageTransitionEvent) => event.persisted && setOpening(false);
    window.addEventListener('pageshow', reset);
    return () => window.removeEventListener('pageshow', reset);
  }, []);

  async function finishGoogle(token: string | undefined, nonce: string) {
    setError(null);
    const result: SignInResult = token ? await signInWithGoogleIdToken(token, nonce) : { ok: false, reason: 'other' };
    if (!result.ok) setError(result.reason === 'offline' ? GOOGLE_ERRORS.offline : GOOGLE_ERRORS.other);
    // A nonce is good for one answer only, so the next try starts over with a fresh one.
    setAttempt((n) => n + 1);
  }

  useEffect(() => {
    const clientId = GOOGLE_CLIENT_ID;
    const wrap = wrapRef.current;
    const host = hostRef.current;
    if (!gis || !clientId || !wrap || !host) return;
    let cancelled = false;
    let google: GoogleId | null = null;
    let width = 0;
    let timer = 0;
    const render = () => {
      // Google's button takes 200 to 400px.
      const next = Math.round(Math.min(400, Math.max(200, wrap.clientWidth)));
      if (!google || next === width) return;
      width = next;
      host.replaceChildren();
      google.renderButton(host, { ...GIS_BUTTON, width: next });
    };
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(render, 150);
    });
    void (async () => {
      try {
        const id = await loadGoogleIdentity();
        if (cancelled) return;
        if (!id) {
          setFailed(true);
          return;
        }
        const { raw, hashed } = await makeNonce();
        if (cancelled) return;
        id.initialize({
          client_id: clientId,
          callback: (response) => void finishGoogle(response.credential, raw),
          nonce: hashed,
          auto_select: false,
          cancel_on_tap_outside: true,
          use_fedcm_for_button: true,
        });
        google = id;
        render();
        observer.observe(wrap);
      } catch {
        // No crypto.subtle outside a secure origin, or Google's script misbehaved: use our own button.
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [gis, attempt]);

  async function redirect() {
    setOpening(true);
    setError(null);
    const result = await signInWithGoogle(returnTo);
    // Success leaves the page for Google, so the button stays busy.
    if (!result.ok) {
      setOpening(false);
      setError(result.reason === 'offline' ? GOOGLE_ERRORS.offline : "Couldn't open Google sign-in. Try again in a moment.");
    }
  }

  return (
    <>
      <div className="gbtn-wrap" ref={wrapRef}>
        {gis ? (
          <div className="gbtn-gis" ref={hostRef} />
        ) : (
          <button type="button" className="gbtn" onClick={() => void redirect()} disabled={opening} aria-describedby={error ? errorId : undefined}>
            <GoogleLogo />
            <span>{opening ? 'Opening Google...' : 'Continue with Google'}</span>
          </button>
        )}
      </div>
      {error && (
        <p className="field-error member-center" id={errorId} role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** The sign-in "member card". `returnTo`: the path the email link comes back to (the site root when left out). */
export function SignInForm({ heading = 'Sign in to sync your decks', returnTo }: { heading?: string; returnTo?: string }) {
  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const id = useId();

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

  const describedBy = [`${id}-hint`, error ? `${id}-error` : ''].filter(Boolean).join(' ');
  return (
    <section className="member-card" aria-labelledby={`${id}-heading`}>
      <div className="member-bar">
        <span className="member-brand">
          <PixelSprite rows={BODY.walk1} palette={PALETTE} size={48} className="member-capi" />
          Capi’s Deck
        </span>
        <span className="member-tag">Member card</span>
      </div>

      <div className="member-body">
        <div className="member-intro">
          <h2 id={`${id}-heading`}>{heading}</h2>
          <p className="muted">Your decks are already saved on this device. Sign in to use them on your other devices and to study with friends.</p>
        </div>

        <GoogleButton returnTo={returnTo} />

        <p className="member-or">or use your email</p>

        <form className="field member-email" onSubmit={send} noValidate>
          <label className="field-label" htmlFor={`${id}-email`}>
            Email address
          </label>
          <input
            id={`${id}-email`}
            className="input"
            type="email"
            autoComplete="email"
            inputMode="email"
            placeholder="you@school.edu"
            value={email}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            onChange={(e) => setEmail(e.target.value)}
          />
          <button type="submit" className="btn btn-lg member-send" disabled={sending}>
            {sending ? 'Sending...' : 'Email me a sign-in link'}
          </button>
          {error && (
            <p className="field-error" id={`${id}-error`} role="alert">
              {error}
            </p>
          )}
          <p className="field-hint" id={`${id}-hint`}>
            We'll send a one-time link. No password to create or remember.
          </p>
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
        </form>

        <p className="member-center">
          <Link to="/">Not now, keep studying as a guest</Link>
        </p>
      </div>

      <div className="member-foot">
        <ul className="member-promises">
          <li>
            <Lock size={16} aria-hidden="true" />
            Secure sign-in. We never see your Google password.
          </li>
          <li>
            <ShieldCheck size={16} aria-hidden="true" />
            No ads, no spam, and we never sell your data.
          </li>
        </ul>
        <p>
          <Link to="/privacy">How Capi’s Deck uses your data</Link> · <Link to="/terms">Terms</Link>
        </p>
      </div>
    </section>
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

/** The bottom of My Friends for signed-in people: who you are, sync state, and sign-out. */
export function AccountSection() {
  const account = useAccount();
  const status = useSyncStatus();
  const profile = useProfile();
  const online = useOnline();
  const [editing, setEditing] = useState(false);
  const editRef = useRef<HTMLButtonElement>(null);
  if (account.status !== 'signed-in') return null;
  const name = shownName(profile);
  const initial = (Array.from(name)[0] ?? '').toUpperCase();
  const blocked = status.state === 'blocked';

  function stopEditing() {
    setEditing(false);
    requestAnimationFrame(() => editRef.current?.focus());
  }

  return (
    <section className="fc-card is-paper account" id="account" aria-labelledby="account-heading">
      <div className="fc-head">
        <h2 id="account-heading">Your account</h2>
      </div>
      <div className="account-id">
        <span className="account-avatar" aria-hidden="true">
          {initial}
        </span>
        <div className="account-who">
          <p className="account-name">{name}</p>
          <p className="account-line">{account.email}</p>
          {!blocked && <SyncDetails />}
        </div>
      </div>

      {blocked && (
        <div className="notice is-error" role="alert">
          <CircleAlert size={18} aria-hidden="true" />
          <p>This browser's decks are linked to a different account. Sign out, then sign in with that account to keep syncing.</p>
        </div>
      )}

      {editing ? (
        <NameField onDone={stopEditing} />
      ) : (
        <div className="btn-row">
          {!blocked && (
            <button ref={editRef} type="button" className="btn btn-sm" onClick={() => setEditing(true)}>
              Edit name
            </button>
          )}
          {!blocked && (
            <button type="button" className="btn btn-sm" onClick={syncNow} disabled={status.state === 'syncing' || !online}>
              Sync now
            </button>
          )}
          <button type="button" className="btn btn-sm" onClick={() => void signOut()} title="Your decks stay in this browser">
            Sign out
          </button>
        </div>
      )}
    </section>
  );
}
