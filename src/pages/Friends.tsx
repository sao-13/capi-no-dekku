import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { CircleAlert, Copy, Link2, RefreshCw, Search, UserPlus, Users, WifiOff } from 'lucide-react';
import { ConfirmDialog } from '../components/Dialog';
import { CircleCard } from '../components/CircleCard';
import { FriendRow, StatTags, hasStats } from '../components/FriendRow';
import { ReportDialog, type ReportTarget } from '../components/ReportDialog';
import { SignInGate } from '../components/SignInGate';
import { dayKey, formatShortDate, plural } from '../lib/dates';
import { checkName } from '../lib/nameFilter';
import {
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
  type DeckShare,
  type FriendRow as Friend,
  type MyProfile,
  type MyStats,
  type PendingLink,
  type ProfilePatch,
  type Stats,
} from '../lib/social';
import { showToast } from '../lib/toast';
import './Friends.css';

const LEDE = 'Study together. Only friends and people in your circles see your stats.';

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
          <h1>Friends</h1>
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

function GuestFriends() {
  const params = useLinkParams();
  const [kept] = useState(() => {
    if (params.add) return savePendingLink('friend', params.add);
    if (params.join) return savePendingLink('circle', params.join);
    return false;
  });
  return (
    <div className="page friends">
      <header className="page-head">
        <h1>Friends</h1>
        <p className="page-lede">{LEDE}</p>
      </header>
      <SignInGate feature="Friends">{null}</SignInGate>
      {kept && <p className="muted">We’ll keep your link. Open Friends again after signing in.</p>}
    </div>
  );
}

function Section({ title, aside, children, head }: { title: string; aside?: ReactNode; head?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className="section" aria-labelledby={id}>
      <div className="section-head">
        <h2 id={id}>{title}</h2>
        {(aside !== undefined || head) && (
          <div className="friends-head-aside">
            {aside !== undefined && <span className="section-aside">{aside}</span>}
            {head}
          </div>
        )}
      </div>
      {children}
    </section>
  );
}

function SocialFriends({ offline }: { offline: boolean }) {
  const social = useSocial();
  const navigate = useNavigate();
  const params = useLinkParams();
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

  return (
    <div className="page friends">
      <header className="page-head">
        <h1>Friends</h1>
        <p className="page-lede">{LEDE}</p>
      </header>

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
                Sign in again to use this. <Link to="/customize#account">Go to your account</Link>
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

      <AddFriend profile={social.profile} offline={offline} loading={firstLoad} prefill={prefill} announce={announce} />

      <Requests friends={social.friends} offline={offline} announce={announce} setConfirm={setConfirm} setReport={setReport} />

      <FriendsList
        friends={social.friends}
        profile={social.profile}
        stats={social.stats}
        offline={offline}
        loading={firstLoad}
        status={social.status}
        fromCache={social.fromCache}
        savedAt={social.savedAt}
        announce={announce}
        setConfirm={setConfirm}
        setReport={setReport}
      />

      <Circles circles={social.circles} loaded={social.circlesLoaded} failed={social.circlesFailed} offline={offline} joinToken={joinToken} clearJoin={() => setJoinToken(null)} announce={announce} />

      <Privacy profile={social.profile} offline={offline} loading={firstLoad} />

      <Shares shares={social.shares} loaded={social.sharesLoaded} offline={offline} announce={announce} setConfirm={setConfirm} />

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

/* Add a friend */

function AddFriend({
  profile,
  offline,
  loading,
  prefill,
  announce,
}: {
  profile: MyProfile | null;
  offline: boolean;
  loading: boolean;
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

  const friendCode = profile?.friendCode ?? null;
  const invite = friendCode ? friendInviteLink(friendCode) : null;

  return (
    <Section title="Add a friend">
      <div className="field">
        <p className="field-label" id={`${id}-code-label`}>
          Your friend code
        </p>
        {friendCode ? (
          <span className="friends-code" aria-label={`Friend code: ${[...friendCode].join(' ')}`}>
            {friendCode}
          </span>
        ) : loading ? (
          <span className="skeleton friends-code-skeleton" aria-hidden="true" />
        ) : (
          <p className="muted">Your code shows here once you’re online.</p>
        )}
        {friendCode && invite && (
          <>
            <div className="btn-row">
              <button type="button" className="btn btn-sm" onClick={() => void copyText(friendCode)}>
                <Copy size={16} aria-hidden="true" />
                Copy code
              </button>
              <button type="button" className="btn btn-sm" onClick={() => void copyText(invite)}>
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
      </div>

      <form className="field" onSubmit={send} noValidate>
        <label className="field-label" htmlFor={`${id}-add`}>
          Friend code
        </label>
        {fromLink && <p className="muted">Someone shared their friend code with you. Send a request?</p>}
        <div className="friends-inline">
          <input
            ref={input}
            id={`${id}-add`}
            className="input"
            value={code}
            maxLength={40}
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-add-error` : undefined}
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
        {error && (
          <p className="field-error" id={`${id}-add-error`} role="alert">
            {error}
          </p>
        )}
      </form>

      <UsernameSearch offline={offline} announce={announce} />
    </Section>
  );
}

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
      <h3 className="field-label" id={`${id}-search-label`}>
        Find by username
      </h3>
      <div className="search-field friends-search">
        <Search size={16} aria-hidden="true" />
        <input
          id={`${id}-search`}
          className="input"
          type="search"
          value={query}
          maxLength={20}
          autoComplete="off"
          spellCheck={false}
          aria-label="Search usernames"
          aria-describedby={`${id}-search-hint`}
          disabled={offline}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <p className="field-hint" id={`${id}-search-hint`}>
        {short ? 'Type at least 3 letters.' : results && results.length === 0 ? 'No one found. People only show up here if they turn on search.' : ' '}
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
    <Section title="Requests" aside={incoming.length + outgoing.length}>
      <ul className="friend-list" role="list">
        {incoming.map((f) => (
          <FriendRow
            key={f.friendshipId}
            name={f.displayName}
            username={f.username}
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
            tags={<span className="tag">Waiting</span>}
            actions={
              <button type="button" className="btn btn-quiet btn-sm" disabled={disabled(f)} onClick={() => setConfirm(blockConfirm(f, announce))}>
                Block
              </button>
            }
          />
        ))}
      </ul>
    </Section>
  );
}

/* Friends */

function ownStats(profile: MyProfile, stats: MyStats): Stats {
  return {
    currentStreak: profile.showStreak ? stats.currentStreak : null,
    level: profile.showLevel ? stats.level : null,
    totalExp: profile.showLevel ? stats.totalExp : null,
    accuracy30d: profile.showAccuracy ? stats.accuracy30d : null,
    cards7d: profile.showWeeklyCards ? stats.cards7d : null,
  };
}

function FriendsList({
  friends,
  profile,
  stats,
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
  profile: MyProfile | null;
  stats: MyStats | null;
  loading: boolean;
  status: string;
  fromCache: boolean;
  savedAt: number | null;
}) {
  const accepted = friends.filter((f) => f.status === 'accepted');
  const mine = profile && stats ? ownStats(profile, stats) : null;

  let staleness: string | null = null;
  if (offline) {
    staleness = savedAt !== null ? `You’re offline. Showing your friends as of ${formatSavedAt(savedAt, Date.now())}.` : 'You’re offline. Your friends list will show here once you’re back online.';
  } else if (fromCache && status === 'loading') staleness = 'Updating...';
  // Online, but the server couldn't be reached: the list is the saved one.
  else if (fromCache && status === 'ready' && savedAt !== null) staleness = `You’re offline. Showing your friends as of ${formatSavedAt(savedAt, Date.now())}.`;

  return (
    <Section
      title="Friends"
      aside={savedAt !== null ? accepted.length : undefined}
      head={
        <button type="button" className="icon-btn" aria-label="Refresh" disabled={offline || status === 'loading'} onClick={() => void refreshSocial()}>
          <RefreshCw size={16} aria-hidden="true" />
        </button>
      }
    >
      {staleness && <p className="muted">{staleness}</p>}
      {mine && (
        <div className="friends-own">
          <span className="muted">What friends can see:</span>
          {hasStats(mine) ? <StatTags stats={mine} /> : <span className="muted">nothing, your stats are private.</span>}
        </div>
      )}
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
          <div className="empty">
            <Users className="empty-mark" size={28} strokeWidth={1.5} aria-hidden="true" />
            <p>No friends yet.</p>
            <p>Share your friend code to add someone.</p>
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
    </Section>
  );
}

/* Circles */

function Circles({
  circles,
  loaded,
  failed,
  offline,
  joinToken,
  clearJoin,
  announce,
}: {
  circles: { id: string; name: string }[];
  loaded: boolean;
  failed: boolean;
  offline: boolean;
  joinToken: string | null;
  clearJoin: () => void;
  announce: (message: string) => void;
}) {
  const id = useId();
  const [openId, setOpenId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [paste, setPaste] = useState('');
  const [joinError, setJoinError] = useState<string | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);

  async function create(event: FormEvent) {
    event.preventDefault();
    const checked = checkName(name);
    if (!checked.ok) {
      setNameError(checked.message);
      return;
    }
    setCreating(true);
    setNameError(null);
    const result = await createCircle(checked.value);
    setCreating(false);
    if (!result.ok) {
      setNameError(result.message);
      return;
    }
    setName('');
    setOpenId(result.value);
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
    else setPaste('');
    setInviteError(null);
    setJoinError(null);
    setOpenId(result.id);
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

  return (
    <Section title="Circles" aside={loaded && !offline ? circles.length : undefined}>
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
        <p className="muted">Back online to see your circles.</p>
      ) : !loaded && failed ? (
        <p className="muted">Couldn’t load your circles. Try again in a moment.</p>
      ) : !loaded ? (
        <ul className="circle-list" role="list" aria-busy="true" aria-label="Loading your circles">
          <li aria-hidden="true">
            <span className="skeleton friends-skeleton" />
          </li>
        </ul>
      ) : circles.length === 0 ? (
        <p className="muted">Make a circle for your class or study group, then share its invite link.</p>
      ) : (
        <ul className="circle-list" role="list">
          {circles.map((c) => (
            <CircleCard key={c.id} circle={c} offline={offline} startOpen={c.id === openId} announce={announce} />
          ))}
        </ul>
      )}

      <div className="friends-forms">
        <form className="field" onSubmit={create} noValidate>
          <label className="field-label" htmlFor={`${id}-name`}>
            Circle name
          </label>
          <div className="friends-inline">
            <input
              id={`${id}-name`}
              className="input"
              value={name}
              maxLength={40}
              autoComplete="off"
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? `${id}-name-error` : undefined}
              onChange={(e) => {
                setName(e.target.value);
                if (nameError) setNameError(null);
              }}
            />
            <button type="submit" className="btn" disabled={offline || creating}>
              {creating ? 'Creating...' : 'Create circle'}
            </button>
          </div>
          {nameError && (
            <p className="field-error" id={`${id}-name-error`} role="alert">
              {nameError}
            </p>
          )}
        </form>

        <form className="field" onSubmit={joinPasted} noValidate>
          <label className="field-label" htmlFor={`${id}-join`}>
            Join with an invite link
          </label>
          <div className="friends-inline">
            <input
              id={`${id}-join`}
              className="input"
              value={paste}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={joinError ? true : undefined}
              aria-describedby={joinError ? `${id}-join-error` : undefined}
              onChange={(e) => {
                setPaste(e.target.value);
                if (joinError) setJoinError(null);
              }}
            />
            <button type="submit" className="btn" disabled={offline || joining}>
              Join
            </button>
          </div>
          {joinError && (
            <p className="field-error" id={`${id}-join-error`} role="alert">
              {joinError}
            </p>
          )}
        </form>
      </div>
    </Section>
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
      <Section title="Privacy">
        {loading ? <span className="skeleton friends-skeleton" aria-hidden="true" /> : <p className="muted">Your settings show here once you’re online.</p>}
      </Section>
    );
  }

  return (
    <Section title="Privacy">
      <fieldset className="friends-fieldset" aria-describedby={`${id}-flags-hint`}>
        <legend className="visually-hidden">What friends can see</legend>
        {FLAGS.map(([key, label]) => (
          <label className="check" key={key}>
            <input type="checkbox" checked={profile[key]} disabled={offline} onChange={(e) => void toggle({ [key]: e.target.checked })} />
            {label}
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

      <div className="field">
        <label className="check">
          <input
            type="checkbox"
            checked={profile.searchable}
            disabled={offline || !saved}
            aria-describedby={`${id}-search-hint`}
            onChange={(e) => void toggle({ searchable: e.target.checked })}
          />
          Let people find me by username
        </label>
        <p className="field-hint" id={`${id}-search-hint`}>
          Off by default. When it’s on, anyone signed in can find your username and name.
        </p>
      </div>
    </Section>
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
      <Section title="Share links">
        <p className="muted">Back online to see your share links.</p>
      </Section>
    );
  }
  if (!loaded || shares.length === 0) return null;
  return (
    <Section title="Share links" aside={plural(shares.length, 'link')}>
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
              <button type="button" className="btn btn-sm" onClick={() => void copyText(shareLink(share.token))} aria-label={`Copy link to ${share.title}`}>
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
    </Section>
  );
}
