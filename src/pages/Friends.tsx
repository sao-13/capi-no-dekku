import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Check, CircleAlert, Copy, Link2, Plus, RefreshCw, Search, UserPlus, Users, WifiOff } from 'lucide-react';
import { AccountSection, SignInForm } from '../components/AccountSection';
import { ACCESSORY_LABEL, Capybara } from '../components/Capybara';
import { CirclePanel, CircleStyleFields, Mascot, circleColor } from '../components/CircleCard';
import { ConfirmDialog } from '../components/Dialog';
import { FriendRow } from '../components/FriendRow';
import { ReportDialog, type ReportTarget } from '../components/ReportDialog';
import { dayKey, formatShortDate, plural } from '../lib/dates';
import { checkName } from '../lib/nameFilter';
import {
  ACCESSORIES,
  REQUEST_RESULT,
  blockFriend,
  cleanCode,
  clearPendingLink,
  copyText,
  createCircle,
  extractToken,
  formatSavedAt,
  friendInviteLink,
  getPendingLink,
  isToken,
  joinCircle,
  refreshSocial,
  removeFriend,
  respondFriendRequest,
  revokeDeckShare,
  saveUsername,
  savePendingLink,
  searchUsernames,
  sendFriendRequest,
  setPrivacy,
  shareLink,
  useSocial,
  useSocialAutoRefresh,
  useSocialGate,
  type Accessory,
  type CircleStyle,
  type CircleSummary,
  type DeckShare,
  type FriendRow as Friend,
  type MyProfile,
  type PendingLink,
  type ProfilePatch,
} from '../lib/social';
import { markCodeShared, useCodeShared } from '../lib/startHere';
import { showToast } from '../lib/toast';
import './Friends.css';

const LEDE = 'Study together. Only friends and people in your circles see your stats.';

type Tone = 'paper' | 'rust' | 'navy' | 'peach' | 'tan';

interface Confirm {
  title: string;
  body: string;
  label: string;
  run: () => Promise<void>;
}

/** `?add=` and `?join=` from an invite link, read once before they're removed from the address. */
function useLinkParams() {
  const location = useLocation();
  const navigate = useNavigate();
  const [params] = useState(() => {
    const search = new URLSearchParams(location.search);
    const join = search.get('join')?.trim().toLowerCase() ?? '';
    return { add: search.has('add') ? cleanCode(search.get('add')) : null, join: isToken(join) ? join : null, had: search.has('add') || search.has('join') };
  });
  useEffect(() => {
    if (params.had) navigate({ search: '' }, { replace: true });
  }, [params.had, navigate]);
  return params;
}

export function Friends() {
  const gate = useSocialGate();
  if (gate.mode === 'unavailable') {
    return (
      <div className="page friends">
        <header className="page-head">
          <h1>My Friends</h1>
        </header>
        <p className="friends-why">
          Everything in Capi’s Deck lives in this browser, so there’s no way to see anyone else’s streak or share a deck yet.
        </p>
        <p className="friends-sorry" lang="tl">
          sorri wala pa po :&lt;
        </p>
      </div>
    );
  }
  if (gate.mode === 'guest') return <GuestFriends />;
  // Keyed by person, so a different account starts from a clean page and loads again.
  return <SocialFriends key={gate.userId} offline={gate.mode === 'offline'} />;
}

/** The top card: the page title, the lede and your capybara. */
function Hero({ accessory }: { accessory: Accessory }) {
  return (
    <header className="fc-card is-paper friends-hero">
      <h1>My Friends</h1>
      <p className="friends-lede">{LEDE}</p>
      <span className="friends-hero-capy" aria-hidden="true">
        <Capybara accessory={accessory} size={144} />
      </span>
    </header>
  );
}

const STEPS = ['Share your friend code', 'Add your first friend', 'Create or join a circle'];

/** "Start here": three first steps; hidden once all are done. */
function StartHere({ done }: { done: [boolean, boolean, boolean] }) {
  const id = useId();
  const count = done.filter(Boolean).length;
  if (count === 3) return null;
  return (
    <section className="fc-card is-navy friends-start" aria-labelledby={id}>
      <div className="fc-head">
        <h2 id={id}>Start here</h2>
        <span className="friends-start-count">{count} of 3 done</span>
      </div>
      <span className="friends-start-bar" aria-hidden="true">
        <span className="friends-start-fill" style={{ width: `${(count / 3) * 100}%` }} />
      </span>
      <ol className="friends-steps">
        {STEPS.map((label, i) => (
          <li key={label} className={done[i] ? 'is-done' : undefined}>
            <span className="friends-step-num" aria-hidden="true">
              {done[i] ? <Check size={14} /> : i + 1}
            </span>
            <span className="friends-step-label">{label}</span>
            <span className="friends-step-state">{done[i] ? 'Done' : 'To do'}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function GuestFriends() {
  const params = useLinkParams();
  const [kept] = useState(() => {
    if (params.add) return savePendingLink('friend', params.add);
    if (params.join) return savePendingLink('circle', params.join);
    return false;
  });
  const [live, setLive] = useState('');
  return (
    <div className="page friends">
      <div className="friends-guest-top">
        <Hero accessory="none" />
        <div className="friends-signin">
          <SignInForm returnTo="/friends" />
          {kept && <p className="muted">We’ll keep your link. Open My Friends again after signing in.</p>}
        </div>
        <StartHere done={[false, false, false]} />
      </div>
      <Circles circles={[]} loaded failed={false} offline={false} guest joinToken={null} clearJoin={() => {}} announce={setLive} />
      <p className="visually-hidden" aria-live="polite">
        {live}
      </p>
    </div>
  );
}

/** A coloured card with an h2, optionally numbered like the Start here steps. */
function Card({
  title,
  tone,
  step,
  head,
  className,
  children,
}: {
  title: string;
  tone: Tone;
  step?: number;
  head?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className={`fc-card is-${tone}${className ? ` ${className}` : ''}`} aria-labelledby={id}>
      <div className="fc-head">
        <h2 id={id}>
          {step !== undefined && (
            <span className="fc-step" aria-hidden="true">
              {step}
            </span>
          )}
          {title}
        </h2>
        {head}
      </div>
      {children}
    </section>
  );
}

function SocialFriends({ offline }: { offline: boolean }) {
  const social = useSocial();
  const navigate = useNavigate();
  const params = useLinkParams();
  // Set by the /join page after joining, so the new circle is the one shown.
  const { state: routeState } = useLocation();
  const [joinedId] = useState(() => {
    const circleId = (routeState as { circleId?: unknown } | null)?.circleId;
    return typeof circleId === 'string' ? circleId : null;
  });
  useSocialAutoRefresh(true);

  const [live, setLive] = useState('');
  const announce = (message: string) => {
    // Clear first so the same words are read again.
    setLive('');
    window.setTimeout(() => setLive(message), 50);
  };
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [report, setReport] = useState<ReportTarget | null>(null);
  const [prefill, setPrefill] = useState<{ code: string; n: number; fromLink: boolean } | null>(() =>
    params.add ? { code: params.add, n: 1, fromLink: true } : null,
  );
  const [joinToken, setJoinToken] = useState<string | null>(params.join);
  const [pending, setPending] = useState<PendingLink | null>(() => getPendingLink());

  function continuePending() {
    if (!pending) return;
    clearPendingLink();
    setPending(null);
    if (pending.kind === 'friend') setPrefill({ code: pending.value, n: Date.now(), fromLink: true });
    else if (pending.kind === 'circle') setJoinToken(pending.value);
    else navigate(`/share/${pending.value}`);
  }

  const firstLoad = social.savedAt === null && !offline && social.status !== 'error';
  const codeShared = useCodeShared();
  const invite = social.profile ? friendInviteLink(social.profile.friendCode) : null;

  return (
    <div className="page friends">
      <div className="friends-pair friends-top">
        <Hero accessory={social.profile?.accessory ?? 'none'} />
        <StartHere done={[codeShared, social.friends.some((f) => f.status === 'accepted'), social.circlesLoaded && social.circles.length > 0]} />
      </div>

      {offline && (
        <div className="notice" role="status">
          <WifiOff size={18} aria-hidden="true" />
          <p className="notice-title">You’re offline. Friends, circles and share links need the internet.</p>
        </div>
      )}

      {pending && (
        <div className="notice">
          <Link2 size={18} aria-hidden="true" />
          <div className="friends-notice-body">
            <p className="notice-title">You opened a link before signing in.</p>
            <div className="btn-row">
              <button type="button" className="btn btn-primary btn-sm" disabled={offline && pending.kind !== 'friend'} onClick={continuePending}>
                Continue
              </button>
              <button
                type="button"
                className="btn btn-quiet btn-sm"
                onClick={() => {
                  clearPendingLink();
                  setPending(null);
                }}
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      )}

      {social.status === 'error' && !offline && (
        <div className="notice is-error" role="alert">
          <CircleAlert size={18} aria-hidden="true" />
          <div className="friends-notice-body">
            {social.error === 'auth' ? (
              <p className="notice-title">
                Sign in again to use this. <a href="#account">Go to your account</a>
              </p>
            ) : (
              <>
                <p className="notice-title">
                  {social.error === 'offline' ? 'You’re offline. Friends, circles and share links need the internet.' : 'Couldn’t load your friends. Try again in a moment.'}
                </p>
                <div className="btn-row">
                  <button type="button" className="btn btn-sm" onClick={() => void refreshSocial()}>
                    Try again
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      <div className="friends-pair">
        <FriendCode profile={social.profile} loading={firstLoad} />
        <AddFriend offline={offline} prefill={prefill} announce={announce} />
      </div>

      <Requests friends={social.friends} offline={offline} announce={announce} setConfirm={setConfirm} setReport={setReport} />

      <FriendsList
        friends={social.friends}
        invite={invite}
        offline={offline}
        loading={firstLoad}
        status={social.status}
        fromCache={social.fromCache}
        savedAt={social.savedAt}
        announce={announce}
        setConfirm={setConfirm}
        setReport={setReport}
      />

      <Circles
        circles={social.circles}
        loaded={social.circlesLoaded}
        failed={social.circlesFailed}
        offline={offline}
        joinToken={joinToken}
        clearJoin={() => setJoinToken(null)}
        announce={announce}
        joinedId={joinedId}
      />

      <Shares shares={social.shares} loaded={social.sharesLoaded} offline={offline} announce={announce} setConfirm={setConfirm} />

      <Privacy profile={social.profile} offline={offline} loading={firstLoad} />

      <AccountSection />

      <p className="visually-hidden" aria-live="polite">
        {live}
      </p>

      <ConfirmDialog
        open={confirm !== null}
        title={confirm?.title ?? ''}
        body={confirm?.body ?? ''}
        confirmLabel={confirm?.label ?? ''}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          const run = confirm?.run;
          setConfirm(null);
          void run?.();
        }}
      />
      <ReportDialog open={report !== null} onClose={() => setReport(null)} target={report} />
    </div>
  );
}

/* 1 Share your friend code */

function copyAndTick(text: string) {
  void copyText(text).then((ok) => {
    if (ok) markCodeShared();
  });
}

function FriendCode({ profile, loading }: { profile: MyProfile | null; loading: boolean }) {
  const id = useId();
  const friendCode = profile?.friendCode ?? null;
  const invite = friendCode ? friendInviteLink(friendCode) : null;
  return (
    <Card title="Share your friend code" tone="rust" step={1} className="friends-code-card">
      <p>Anyone you give it to can send you a friend request.</p>
      {friendCode ? (
        <span className="friends-code" aria-label={`Friend code: ${[...friendCode].join(' ')}`}>
          {friendCode}
        </span>
      ) : loading ? (
        <span className="skeleton friends-code-skeleton" aria-hidden="true" />
      ) : (
        <p>Your code shows here once you’re online.</p>
      )}
      {friendCode && invite && (
        <>
          <div className="btn-row">
            <button type="button" className="btn btn-sm" onClick={() => copyAndTick(friendCode)}>
              <Copy size={16} aria-hidden="true" />
              Copy code
            </button>
            <button type="button" className="btn btn-sm" onClick={() => copyAndTick(invite)}>
              <Link2 size={16} aria-hidden="true" />
              Copy invite link
            </button>
          </div>
          <label className="visually-hidden" htmlFor={`${id}-invite`}>
            Your invite link
          </label>
          <input id={`${id}-invite`} className="input" value={invite} readOnly onFocus={(e) => e.currentTarget.select()} />
        </>
      )}
      <p className="field-hint">Share it only with people you know.</p>
    </Card>
  );
}

/* 2 Add a friend: by code or by username */

function AddFriend({
  offline,
  prefill,
  announce,
}: {
  offline: boolean;
  prefill: { code: string; n: number; fromLink: boolean } | null;
  announce: (message: string) => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState(prefill?.code ?? '');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [fromLink, setFromLink] = useState(prefill?.fromLink ?? false);

  useEffect(() => {
    if (!prefill) return;
    setCode(prefill.code);
    setFromLink(prefill.fromLink);
    setError(null);
    input.current?.focus();
  }, [prefill]);

  async function send(event: FormEvent) {
    event.preventDefault();
    const value = code.trim();
    if (!value) {
      setError('Enter a friend code.');
      return;
    }
    setSending(true);
    setError(null);
    const result = await sendFriendRequest({ code: value });
    setSending(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setCode('');
    setFromLink(false);
    showToast(REQUEST_RESULT[result.value]);
    announce(REQUEST_RESULT[result.value]);
  }

  return (
    <Card title="Add a friend" tone="peach" step={2}>
      <p>They’ll get your request. Once accepted, you’ll see each other’s stats.</p>
      <form className="field" onSubmit={send} noValidate>
        <label className="field-label" htmlFor={`${id}-add`}>
          If you have their code
        </label>
        {fromLink && <p className="muted">Someone shared their friend code with you. Send a request?</p>}
        <div className="friends-inline">
          <input
            ref={input}
            id={`${id}-add`}
            className="input friends-code-input"
            value={code}
            maxLength={40}
            placeholder="8-CHARACTER CODE"
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={error ? true : undefined}
            aria-describedby={`${id}-add-hint${error ? ` ${id}-add-error` : ''}`}
            onChange={(e) => {
              setCode(e.target.value);
              if (error) setError(null);
            }}
          />
          <button type="submit" className="btn btn-primary" disabled={offline || sending}>
            <UserPlus size={16} aria-hidden="true" />
            {sending ? 'Sending...' : 'Send request'}
          </button>
        </div>
        <p className="field-hint" id={`${id}-add-hint`}>
          Codes are 8 characters, like the one above.
        </p>
        {error && (
          <p className="field-error" id={`${id}-add-error`} role="alert">
            {error}
          </p>
        )}
      </form>
      <p className="friends-or">
        <span>or</span>
      </p>
      <UsernameSearch offline={offline} announce={announce} />
    </Card>
  );
}

/* Find by username */

function UsernameSearch({ offline, announce }: { offline: boolean; announce: (message: string) => void }) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<{ username: string; displayName: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState<string | null>(null);
  const latest = useRef('');
  const inFlight = useRef(false);
  const short = [...query.trim()].length < 3;

  // Debounced; at most one request at a time, and the last query typed is the one that shows.
  useEffect(() => {
    const q = query.trim();
    latest.current = q;
    if ([...q].length < 3 || offline) {
      setResults(null);
      setError(null);
      return;
    }
    const timer = window.setTimeout(() => void run(), 300);
    return () => window.clearTimeout(timer);
  }, [query, offline]);

  async function run() {
    if (inFlight.current) return;
    inFlight.current = true;
    let q = latest.current;
    for (;;) {
      const result = await searchUsernames(q);
      if (q === latest.current) {
        if (result.ok) {
          setResults(result.value);
          setError(null);
        } else setError(result.message);
        break;
      }
      q = latest.current;
      if ([...q].length < 3) break;
    }
    inFlight.current = false;
  }

  async function add(username: string, name: string) {
    setAdding(username);
    const result = await sendFriendRequest({ username });
    setAdding(null);
    if (!result.ok) {
      showToast(result.message, { tone: 'error' });
      return;
    }
    setSent((s) => new Set(s).add(username));
    showToast(REQUEST_RESULT[result.value]);
    announce(`${REQUEST_RESULT[result.value]} ${name}`);
  }

  return (
    <div className="field">
        <label className="field-label" htmlFor={`${id}-search`}>
          If you know their username
        </label>
        <div className="search-field friends-search">
          <Search size={16} aria-hidden="true" />
          <input
            id={`${id}-search`}
            className="input"
            type="search"
            value={query}
            maxLength={20}
            placeholder="Search a username"
            autoComplete="off"
            spellCheck={false}
            aria-describedby={`${id}-search-hint`}
            disabled={offline}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <p className="field-hint" id={`${id}-search-hint`}>
          {short ? 'Type at least 3 letters. Only people who allow it can be found.' : results && results.length === 0 ? 'No one found. People only show up here if they turn on search.' : ' '}
        </p>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        {results && results.length > 0 && (
          <ul className="friend-list" role="list" aria-label="Search results">
            {results.map((r) => (
              <FriendRow
                key={r.username}
                name={r.displayName}
                username={r.username}
                actions={
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={offline || adding !== null || sent.has(r.username)}
                    aria-label={`Add ${r.displayName}`}
                    onClick={() => void add(r.username, r.displayName)}
                  >
                    <UserPlus size={16} aria-hidden="true" />
                    {sent.has(r.username) ? 'Sent' : 'Add'}
                  </button>
                }
              />
            ))}
          </ul>
        )}
    </div>
  );
}

/* Requests */

interface RowProps {
  offline: boolean;
  announce: (message: string) => void;
  setConfirm: (confirm: Confirm) => void;
  setReport: (target: ReportTarget) => void;
}

function blockConfirm(friend: Friend, announce: (message: string) => void): Confirm {
  return {
    title: `Block ${friend.displayName}?`,
    body: 'They won’t see you in their list or be able to send you requests. There’s no unblock yet.',
    label: 'Block',
    run: async () => {
      const result = await blockFriend(friend.friendshipId);
      if (!result.ok) showToast(result.message, { tone: 'error' });
      else announce(`Blocked ${friend.displayName}.`);
    },
  };
}

const avatar = (f: Friend) => <Capybara accessory={f.accessory} size={48} />;

function Requests({ friends, offline, announce, setConfirm, setReport }: RowProps & { friends: Friend[] }) {
  const [busy, setBusy] = useState<string | null>(null);
  const incoming = friends.filter((f) => f.status === 'pending' && f.direction === 'incoming');
  const outgoing = friends.filter((f) => f.status === 'pending' && f.direction === 'outgoing');
  if (incoming.length + outgoing.length === 0) return null;

  async function respond(friend: Friend, accept: boolean) {
    setBusy(friend.friendshipId);
    const result = await respondFriendRequest(friend.friendshipId, accept);
    setBusy(null);
    if (!result.ok) {
      showToast(result.message, { tone: 'error' });
      return;
    }
    if (accept) {
      const message = `You’re now friends with ${friend.displayName}.`;
      showToast(message);
      announce(message);
    } else announce(`Declined ${friend.displayName}’s request.`);
  }

  const disabled = (f: Friend) => offline || busy === f.friendshipId;
  return (
    <Card title={`Requests · ${incoming.length + outgoing.length}`} tone="paper">
      <ul className="friend-list" role="list">
        {incoming.map((f) => (
          <FriendRow
            key={f.friendshipId}
            name={f.displayName}
            username={f.username}
            avatar={avatar(f)}
            actions={
              <>
                <button type="button" className="btn btn-primary btn-sm" disabled={disabled(f)} onClick={() => void respond(f, true)}>
                  Accept
                </button>
                <button type="button" className="btn btn-sm" disabled={disabled(f)} onClick={() => void respond(f, false)}>
                  Decline
                </button>
                <button type="button" className="btn btn-quiet btn-sm" disabled={disabled(f)} onClick={() => setConfirm(blockConfirm(f, announce))}>
                  Block
                </button>
                <button
                  type="button"
                  className="btn btn-quiet btn-sm"
                  disabled={disabled(f)}
                  onClick={() => setReport({ kind: 'friend', ref: f.friendshipId, name: f.displayName })}
                >
                  Report
                </button>
              </>
            }
          />
        ))}
        {outgoing.map((f) => (
          <FriendRow
            key={f.friendshipId}
            name={f.displayName}
            username={f.username}
            avatar={avatar(f)}
            tags={<span className="tag">Waiting</span>}
            actions={
              <button type="button" className="btn btn-quiet btn-sm" disabled={disabled(f)} onClick={() => setConfirm(blockConfirm(f, announce))}>
                Block
              </button>
            }
          />
        ))}
      </ul>
    </Card>
  );
}

/* Your friends */

function FriendsList({
  friends,
  invite,
  offline,
  loading,
  status,
  fromCache,
  savedAt,
  announce,
  setConfirm,
  setReport,
}: RowProps & {
  friends: Friend[];
  invite: string | null;
  loading: boolean;
  status: string;
  fromCache: boolean;
  savedAt: number | null;
}) {
  const accepted = friends.filter((f) => f.status === 'accepted');

  let staleness: string | null = null;
  if (offline) {
    staleness = savedAt !== null ? `You’re offline. Showing your friends as of ${formatSavedAt(savedAt, Date.now())}.` : 'You’re offline. Your friends list will show here once you’re back online.';
  } else if (fromCache && status === 'loading') staleness = 'Updating...';
  // Online, but the server couldn't be reached: the list is the saved one.
  else if (fromCache && status === 'ready' && savedAt !== null) staleness = `You’re offline. Showing your friends as of ${formatSavedAt(savedAt, Date.now())}.`;

  return (
    <Card
      title={savedAt !== null ? `Your friends · ${accepted.length}` : 'Your friends'}
      tone="tan"
      head={
        <button type="button" className="icon-btn friends-round-btn" aria-label="Refresh" disabled={offline || status === 'loading'} onClick={() => void refreshSocial()}>
          <RefreshCw size={16} aria-hidden="true" />
        </button>
      }
    >
      {staleness && <p className="muted">{staleness}</p>}
      {loading ? (
        <ul className="friend-list" role="list" aria-busy="true" aria-label="Loading your friends">
          {[0, 1, 2].map((i) => (
            <li key={i} className="friend-row" aria-hidden="true">
              <span className="skeleton friends-skeleton" />
            </li>
          ))}
        </ul>
      ) : accepted.length === 0 ? (
        savedAt !== null && (
          <div className="friends-empty">
            <span className="friends-empty-capy" aria-hidden="true">
              <Capybara accessory="tophat" size={96} />
            </span>
            <Users className="friends-empty-mark serious-only" size={28} strokeWidth={1.5} aria-hidden="true" />
            <div className="friends-empty-body">
              <p className="friends-empty-title">You haven’t added anyone yet</p>
              <p>Friends you add will appear here with the stats they choose to share.</p>
              <div className="btn-row">
                <button type="button" className="btn btn-primary" disabled={!invite} onClick={() => invite && copyAndTick(invite)}>
                  <Link2 size={16} aria-hidden="true" />
                  Copy invite link
                </button>
              </div>
            </div>
          </div>
        )
      ) : (
        <ul className="friend-list" role="list">
          {accepted.map((f) => (
            <FriendRow
              key={f.friendshipId}
              name={f.displayName}
              username={f.username}
              stats={f}
              avatar={avatar(f)}
              actions={
                <>
                  <button
                    type="button"
                    className="btn btn-quiet btn-sm"
                    disabled={offline}
                    onClick={() =>
                      setConfirm({
                        title: `Remove ${f.displayName}?`,
                        body: 'You’ll stop seeing each other’s stats. You can send a new request later.',
                        label: 'Remove',
                        run: async () => {
                          const result = await removeFriend(f.friendshipId);
                          if (!result.ok) showToast(result.message, { tone: 'error' });
                          else announce(`Removed ${f.displayName}.`);
                        },
                      })
                    }
                  >
                    Remove
                  </button>
                  <button type="button" className="btn btn-quiet btn-sm" disabled={offline} onClick={() => setConfirm(blockConfirm(f, announce))}>
                    Block
                  </button>
                  <button
                    type="button"
                    className="btn btn-quiet btn-sm"
                    disabled={offline}
                    onClick={() => setReport({ kind: 'friend', ref: f.friendshipId, name: f.displayName })}
                  >
                    Report
                  </button>
                </>
              }
            />
          ))}
        </ul>
      )}
    </Card>
  );
}

/* Circles */

function Circles({
  circles,
  loaded,
  failed,
  offline,
  guest = false,
  joinToken,
  clearJoin,
  announce,
  joinedId = null,
}: {
  circles: CircleSummary[];
  loaded: boolean;
  failed: boolean;
  offline: boolean;
  guest?: boolean;
  joinToken: string | null;
  clearJoin: () => void;
  announce: (message: string) => void;
  joinedId?: string | null;
}) {
  const id = useId();
  const [selected, setSelected] = useState<string | null>(joinedId);
  const shownJoined = useRef(false);
  // After joining from an invite link, bring the new circle into view once it has loaded.
  useEffect(() => {
    if (!joinedId || shownJoined.current || !circles.some((c) => c.id === joinedId)) return;
    shownJoined.current = true;
    // A frame later, so the layout's scroll-to-top on navigation has already run.
    requestAnimationFrame(() =>
      document.querySelector('.friends-circles')?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }),
    );
  }, [joinedId, circles]);
  const [form, setForm] = useState<'new' | 'join' | null>(null);
  const [name, setName] = useState('');
  const [style, setStyle] = useState<CircleStyle>({ color: 'rust', mascot: 'flower' });
  const [nameError, setNameError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [paste, setPaste] = useState('');
  const [joinError, setJoinError] = useState<string | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  const none = loaded && circles.length === 0;
  const current = circles.find((c) => c.id === selected) ?? circles[0] ?? null;
  const actionsOff = guest || offline;
  // With no circles, Create and Join are always open; otherwise behind the buttons.
  const showNew = none || form === 'new';
  const showJoin = none || form === 'join';

  async function create(event: FormEvent) {
    event.preventDefault();
    const checked = checkName(name);
    if (!checked.ok) {
      setNameError(checked.message);
      return;
    }
    setCreating(true);
    setNameError(null);
    const result = await createCircle(checked.value, style);
    setCreating(false);
    if (!result.ok) {
      setNameError(result.message);
      return;
    }
    setName('');
    setForm(null);
    setSelected(result.value);
    announce(`Made ${checked.value}. Its invite link is ready to share.`);
  }

  async function join(token: string, fromNotice: boolean) {
    setJoining(true);
    const result = await joinCircle(token);
    setJoining(false);
    if (!result.ok) {
      (fromNotice ? setInviteError : setJoinError)(result.message);
      return;
    }
    if (fromNotice) clearJoin();
    else {
      setPaste('');
      setForm(null);
    }
    setInviteError(null);
    setJoinError(null);
    setSelected(result.id);
    const message = result.value ? `You joined ${result.value.name}.` : 'You joined the circle.';
    showToast(message);
    announce(message);
  }

  function joinPasted(event: FormEvent) {
    event.preventDefault();
    const token = extractToken(paste);
    if (!token) {
      setJoinError('This invite link doesn’t work. Ask for a new one.');
      return;
    }
    void join(token, false);
  }

  function onTabKey(event: KeyboardEvent, index: number) {
    const last = circles.length - 1;
    const next = event.key === 'ArrowRight' ? (index === last ? 0 : index + 1) : event.key === 'ArrowLeft' ? (index === 0 ? last : index - 1) : event.key === 'Home' ? 0 : event.key === 'End' ? last : null;
    if (next === null) return;
    event.preventDefault();
    setSelected(circles[next].id);
    tabs.current[next]?.focus();
  }

  return (
    <Card title={loaded && !offline ? `Circles · ${circles.length}` : 'Circles'} tone="navy" step={3} className="friends-circles">
      {joinToken && (
        <div className="notice">
          <Users size={18} aria-hidden="true" />
          <div className="friends-notice-body">
            <p className="notice-title">You’ve been invited to a circle.</p>
            <div className="btn-row">
              <button type="button" className="btn btn-primary btn-sm" disabled={offline || joining} onClick={() => void join(joinToken, true)}>
                Join
              </button>
              <button
                type="button"
                className="btn btn-quiet btn-sm"
                onClick={() => {
                  setInviteError(null);
                  clearJoin();
                }}
              >
                Not now
              </button>
            </div>
            {inviteError && (
              <p className="field-error" role="alert">
                {inviteError}
              </p>
            )}
          </div>
        </div>
      )}

      {offline ? (
        <p>Back online to see your circles.</p>
      ) : !loaded && failed ? (
        <p>Couldn’t load your circles. Try again in a moment.</p>
      ) : !loaded ? (
        <span className="skeleton friends-skeleton" aria-hidden="true" />
      ) : (
        current && (
          <>
            <div className="circle-tabs" role="tablist" aria-label="Your circles">
              {circles.map((c, i) => (
                <button
                  key={c.id}
                  ref={(el) => {
                    tabs.current[i] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`${id}-tab-${i}`}
                  className="circle-tab"
                  aria-selected={c.id === current.id}
                  aria-controls={`${id}-panel`}
                  tabIndex={c.id === current.id ? 0 : -1}
                  onClick={() => setSelected(c.id)}
                  onKeyDown={(e) => onTabKey(e, i)}
                >
                  <span className={`circle-tab-dot is-${circleColor(c)}`} aria-hidden="true" />
                  <span className="circle-tab-capy" aria-hidden="true">
                    <Mascot look={c.mascot} size={24} />
                  </span>
                  {c.name}
                </button>
              ))}
            </div>
            <div className="fc-card is-paper circle-panel-card" role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${circles.findIndex((c) => c.id === current.id)}`}>
              <CirclePanel key={current.id} circleId={current.id} name={current.name} offline={offline} announce={announce} />
            </div>
            <div className="btn-row">
              <button
                type="button"
                className="btn btn-primary"
                aria-expanded={form === 'new'}
                aria-controls={`${id}-new`}
                onClick={() => setForm((f) => (f === 'new' ? null : 'new'))}
              >
                <Plus size={16} aria-hidden="true" />
                New circle
              </button>
              <button type="button" className="btn" aria-expanded={form === 'join'} aria-controls={`${id}-join-card`} onClick={() => setForm((f) => (f === 'join' ? null : 'join'))}>
                Join with a link
              </button>
            </div>
          </>
        )
      )}

      {!offline && (loaded || guest) && (showNew || showJoin) && (
        <div className={`circle-forms${showNew && showJoin ? '' : ' is-single'}`}>
          {showNew && (
            <form className="fc-card is-paper circle-form" id={`${id}-new`} onSubmit={create} noValidate aria-labelledby={`${id}-new-title`}>
              <h3 id={`${id}-new-title`}>Create a circle</h3>
              <CircleStyleFields
                name={name}
                onName={(v) => {
                  setName(v);
                  if (nameError) setNameError(null);
                }}
                nameError={nameError}
                style={style}
                onStyle={setStyle}
                disabled={actionsOff}
              />
              <div className="circle-form-submit">
                <button type="submit" className="btn btn-primary" disabled={actionsOff || creating}>
                  {creating ? 'Creating...' : 'Create circle'}
                </button>
                <p className="field-hint">You’ll get an invite link to share with your group.</p>
              </div>
            </form>
          )}
          {showJoin && (
            <form className="fc-card is-paper circle-form" id={`${id}-join-card`} onSubmit={joinPasted} noValidate aria-labelledby={`${id}-join-title`}>
              <h3 id={`${id}-join-title`}>Join a circle</h3>
              <p className="muted">Got an invite link from a friend or teacher? Paste it here.</p>
              <div className="field">
                <label className="field-label" htmlFor={`${id}-join`}>
                  Invite link
                </label>
                <input
                  id={`${id}-join`}
                  className="input"
                  value={paste}
                  placeholder="Paste the link"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={actionsOff}
                  aria-invalid={joinError ? true : undefined}
                  aria-describedby={joinError ? `${id}-join-error` : undefined}
                  onChange={(e) => {
                    setPaste(e.target.value);
                    if (joinError) setJoinError(null);
                  }}
                />
                {joinError && (
                  <p className="field-error" id={`${id}-join-error`} role="alert">
                    {joinError}
                  </p>
                )}
              </div>
              <div className="btn-row">
                <button type="submit" className="btn btn-primary" disabled={actionsOff || joining}>
                  Join circle
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </Card>
  );
}

/* Share links */

function Shares({
  shares,
  loaded,
  offline,
  announce,
  setConfirm,
}: {
  shares: DeckShare[];
  loaded: boolean;
  offline: boolean;
  announce: (message: string) => void;
  setConfirm: (confirm: Confirm) => void;
}) {
  if (offline) {
    return (
      <Card title="Share links" tone="paper">
        <p className="muted">Back online to see your share links.</p>
      </Card>
    );
  }
  if (!loaded || shares.length === 0) return null;
  return (
    <Card title={`Share links · ${plural(shares.length, 'link')}`} tone="paper">
      <ul className="friend-list" role="list">
        {shares.map((share) => (
          <li className="friend-row" key={share.id}>
            <div className="friend-row-main">
              <p className="friend-row-name">
                <span className="friend-row-display">{share.title}</span>
              </p>
              <p className="muted">Shared {formatShortDate(dayKey(new Date(share.createdAt)))}</p>
            </div>
            <div className="btn-row friend-row-actions">
              <button type="button" className="btn btn-sm" onClick={() => void copyText(shareLink(share.token, share.title))} aria-label={`Copy link to ${share.title}`}>
                <Link2 size={16} aria-hidden="true" />
                Copy link
              </button>
              <button
                type="button"
                className="btn btn-quiet btn-sm"
                onClick={() =>
                  setConfirm({
                    title: `Stop sharing ${share.title}?`,
                    body: 'The link stops working. Copies people already made stay with them.',
                    label: 'Stop sharing',
                    run: async () => {
                      const result = await revokeDeckShare(share.id);
                      if (!result.ok) showToast(result.message, { tone: 'error' });
                      else announce(`Stopped sharing ${share.title}.`);
                    },
                  })
                }
              >
                Stop sharing
              </button>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/* Privacy */

const FLAGS: [keyof ProfilePatch & `show${string}`, string][] = [
  ['showStreak', 'Show my streak'],
  ['showLevel', 'Show my level and EXP'],
  ['showAccuracy', 'Show my accuracy'],
  ['showWeeklyCards', 'Show how many cards I studied this week'],
];

function Privacy({ profile, offline, loading }: { profile: MyProfile | null; offline: boolean; loading: boolean }) {
  const id = useId();
  const [username, setUsername] = useState(profile?.username ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const saved = profile?.username ?? null;

  useEffect(() => setUsername(saved ?? ''), [saved]);

  async function toggle(patch: ProfilePatch) {
    const result = await setPrivacy(patch);
    if (!result.ok) showToast('Couldn’t save that. Try again.', { tone: 'error' });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    const result = await saveUsername(username);
    setSaving(false);
    if (!result.ok) setError(result.message);
    else showToast(username.trim() ? 'Username saved.' : 'Username removed.');
  }

  if (!profile) {
    return (
      <Card title="Privacy" tone="paper">
        {loading ? <span className="skeleton friends-skeleton" aria-hidden="true" /> : <p className="muted">Your settings show here once you’re online.</p>}
      </Card>
    );
  }

  return (
    <Card title="Privacy" tone="paper">
      <p className="muted">You decide what friends and circle members can see.</p>
      <fieldset className="friends-fieldset" aria-describedby={`${id}-flags-hint`}>
        <legend className="visually-hidden">What friends can see</legend>
        {FLAGS.map(([key, label]) => (
          <label className="friends-switch-row" key={key}>
            <span>{label}</span>
            <input type="checkbox" role="switch" className="mini-switch" checked={profile[key]} disabled={offline} onChange={(e) => void toggle({ [key]: e.target.checked })} />
          </label>
        ))}
        <p className="field-hint" id={`${id}-flags-hint`}>
          Only friends and people in your circles see these.
        </p>
      </fieldset>

      <form className="field" onSubmit={save} noValidate>
        <label className="field-label" htmlFor={`${id}-username`}>
          Username (optional)
        </label>
        <div className="friends-inline">
          <span className="friends-at">
            <span className="muted" aria-hidden="true">
              @
            </span>
            <input
              id={`${id}-username`}
              className="input"
              value={username}
              maxLength={20}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-username-error` : undefined}
              onChange={(e) => {
                setUsername(e.target.value);
                if (error) setError(null);
              }}
            />
          </span>
          <button type="submit" className="btn" disabled={offline || saving}>
            {saving ? 'Saving...' : 'Save username'}
          </button>
        </div>
        {error && (
          <p className="field-error" id={`${id}-username-error`} role="alert">
            {error}
          </p>
        )}
      </form>

      <label className="friends-switch-row is-last">
        <span>
          Let people find me by username
          <span className="field-hint friends-switch-hint" id={`${id}-search-hint`}>
            Off by default. When it’s on, anyone signed in can find your username and name.
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="mini-switch"
          checked={profile.searchable}
          disabled={offline || !saved}
          aria-describedby={`${id}-search-hint`}
          onChange={(e) => void toggle({ searchable: e.target.checked })}
        />
      </label>

      <fieldset className="friends-accessories">
        <legend className="field-label">Your capybara’s accessory</legend>
        <div className="friends-accessory-list">
          {ACCESSORIES.map((a) => (
            <label key={a} className="friends-accessory">
              <input type="radio" name={`${id}-accessory`} value={a} checked={profile.accessory === a} disabled={offline} onChange={() => void toggle({ accessory: a })} />
              <Capybara accessory={a} size={48} />
              <span>{ACCESSORY_LABEL[a]}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </Card>
  );
}
