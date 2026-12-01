import { useCallback, useEffect, useId, useMemo, useState, type CSSProperties, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { CopyPlus, Flag, Flame, Link2, LogOut, Pencil, Plus, RefreshCw, X } from 'lucide-react';
import { Capybara } from './Capybara';
import { ConfirmDialog, Dialog } from './Dialog';
import { ReportDialog, type ReportTarget } from './ReportDialog';
import { plural, todayKey } from '../lib/dates';
import { topLevelDecks } from '../lib/deckStats';
import { checkName } from '../lib/nameFilter';
import { planImport } from '../lib/importExport';
import {
  circleInviteLink,
  copyText,
  getCircleDeck,
  leaveCircle,
  loadCircle,
  loadCircleBoard,
  loadCircleDecks,
  removeCircleMember,
  rotateCircleInvite,
  shareDeckToCircle,
  unshareCircleDeck,
  updateCircle,
  CIRCLE_COLORS,
  CIRCLE_MASCOTS,
  type CircleBoard,
  type CircleColor,
  type CircleMascot,
  type CircleStyle,
  type CircleDeck,
  type CircleDetail,
  type CircleMember,
} from '../lib/social';
import { prepareSharedCopy } from '../lib/social/share';
import { getSnapshot, importData, useData } from '../lib/store';
import { syncNow } from '../lib/sync';
import { showToast } from '../lib/toast';
import './CircleCard.css';

interface Confirm {
  title: string;
  body: string;
  label: string;
  run: () => Promise<void>;
}

/** A circle's colour: its own, or for circles made before colours, one picked by a hash of its id. */
export function circleColor(circle: { id: string; color: CircleColor | null }): CircleColor {
  if (circle.color) return circle.color;
  let hash = 0;
  for (let i = 0; i < circle.id.length; i++) hash = (hash * 31 + circle.id.charCodeAt(i)) | 0;
  return CIRCLE_COLORS[Math.abs(hash) % CIRCLE_COLORS.length];
}

export const COLOR_LABEL: Record<CircleColor, string> = { rust: 'Rust', navy: 'Navy', peach: 'Peach', tan: 'Tan' };
export const MASCOT_LABEL: Record<CircleMascot, string> = { flower: 'Flower', heart: 'Heart', sleepy: 'Sleepy', plain: 'Plain' };

/** Capi in a circle's look. */
export function Mascot({ look, size }: { look: CircleMascot; size: number }) {
  return <Capybara accessory={look === 'flower' || look === 'heart' ? look : 'none'} sleepy={look === 'sleepy'} size={size} />;
}

const SCENE_MAX = 8;
const TILE_TONES = ['is-peach', 'is-tan'];

/**
 * Name, colour and Capi's look, with a live preview tile. Used by "Create a circle" and "Edit circle";
 * the caller owns the state and the submit button.
 */
export function CircleStyleFields({
  name,
  onName,
  nameError,
  style,
  onStyle,
  disabled = false,
}: {
  name: string;
  onName: (name: string) => void;
  nameError: string | null;
  style: CircleStyle;
  onStyle: (style: CircleStyle) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="circle-style">
      <div className="circle-style-fields">
        <div className="field">
          <label className="field-label" htmlFor={`${id}-name`}>
            Circle name
          </label>
          <input
            id={`${id}-name`}
            className="input"
            value={name}
            maxLength={40}
            placeholder="Class, study group..."
            autoComplete="off"
            disabled={disabled}
            aria-invalid={nameError ? true : undefined}
            aria-describedby={nameError ? `${id}-name-error` : undefined}
            onChange={(e) => onName(e.target.value)}
          />
          {nameError && (
            <p className="field-error" id={`${id}-name-error`} role="alert">
              {nameError}
            </p>
          )}
        </div>
        <fieldset className="circle-style-group">
          <legend className="field-label">Color</legend>
          <div className="circle-swatches">
            {CIRCLE_COLORS.map((c) => (
              <label key={c} className={`circle-swatch is-${c}`}>
                <input type="radio" name={`${id}-color`} value={c} checked={style.color === c} disabled={disabled} onChange={() => onStyle({ ...style, color: c })} />
                <span className="visually-hidden">{COLOR_LABEL[c]}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="circle-style-group">
          <legend className="field-label">Capi’s look</legend>
          <div className="circle-looks">
            {CIRCLE_MASCOTS.map((m) => (
              <label key={m} className="circle-look">
                <input type="radio" name={`${id}-look`} value={m} checked={style.mascot === m} disabled={disabled} onChange={() => onStyle({ ...style, mascot: m })} />
                <span>{MASCOT_LABEL[m]}</span>
              </label>
            ))}
          </div>
        </fieldset>
      </div>
      <div className={`circle-preview is-${style.color}`} aria-hidden="true">
        <span className="circle-preview-capy">
          <Mascot look={style.mascot} size={96} />
        </span>
        <span className="circle-preview-name">{name.trim() || 'Your new circle'}</span>
      </div>
    </div>
  );
}

/** "Edit circle" for owners: the same fields in a dialog. */
function EditCircleDialog({
  open,
  circleId,
  detail,
  onClose,
  onSaved,
}: {
  open: boolean;
  circleId: string;
  detail: CircleDetail;
  onClose: () => void;
  onSaved: (name: string, style: CircleStyle) => void;
}) {
  const [name, setName] = useState(detail.name);
  const [style, setStyle] = useState<CircleStyle>({ color: circleColor({ id: circleId, color: detail.color }), mascot: detail.mascot });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(detail.name);
    setStyle({ color: circleColor({ id: circleId, color: detail.color }), mascot: detail.mascot });
    setError(null);
  }, [open, detail, circleId]);

  async function save(event: FormEvent) {
    event.preventDefault();
    const checked = checkName(name);
    if (!checked.ok) return setError(checked.message);
    setSaving(true);
    const result = await updateCircle(circleId, checked.value, style);
    setSaving(false);
    if (!result.ok) return setError(result.message);
    onSaved(checked.value, style);
  }

  return (
    <Dialog open={open} onClose={onClose} title="Edit circle">
      {open && (
        <form className="dialog-form" onSubmit={save} noValidate>
          <CircleStyleFields
            name={name}
            onName={(v) => {
              setName(v);
              setError(null);
            }}
            nameError={error}
            style={style}
            onStyle={setStyle}
          />
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving...' : 'Save'}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

interface Loaded {
  detail: CircleDetail;
  board: CircleBoard;
  decks: CircleDeck[];
}

interface Props {
  circleId: string;
  name: string;
  offline: boolean;
  announce: (message: string) => void;
}

/** One circle's board: the scene, streak, leaderboard, shared decks, invite link and actions. */
export function CirclePanel({ circleId, name, offline, announce }: Props) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [report, setReport] = useState<ReportTarget | null>(null);
  const [picking, setPicking] = useState(false);

  const load = useCallback(async () => {
    const [detail, board, decks] = await Promise.all([loadCircle(circleId), loadCircleBoard(circleId), loadCircleDecks(circleId)]);
    if (!detail.ok) return setError(detail.message);
    setError(board.ok ? (decks.ok ? null : decks.message) : board.message);
    setLoaded({
      detail: detail.value,
      board: board.ok ? board.value : { streak: 0, studiedToday: 0, weekCards: {} },
      decks: decks.ok ? decks.value : [],
    });
  }, [circleId]);

  useEffect(() => {
    setLoaded(null);
    setError(null);
    if (!offline) void load();
  }, [load, offline]);

  const disabled = offline || busy;

  async function run<T>(call: () => Promise<{ ok: true; value: T } | { ok: false; message: string }>, done: string, reload = true) {
    setBusy(true);
    const result = await call();
    setBusy(false);
    if (!result.ok) {
      showToast(result.message, { tone: 'error' });
      return null;
    }
    announce(done);
    if (reload) await load();
    return result.value;
  }

  if (!loaded) {
    return (
      <div className="circle-panel">
        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : (
          <span className="spinner" role="status" aria-label="Loading the circle" />
        )}
      </div>
    );
  }

  const { detail, board, decks } = loaded;
  const owner = detail.isOwner;
  const link = detail.inviteToken ? circleInviteLink(detail.inviteToken) : null;
  const count = detail.members.length;

  return (
    <div className="circle-panel" style={{ '--circle-fill': `var(--fc-${circleColor({ id: circleId, color: detail.color })})` } as CSSProperties}>
      <Scene members={detail.members} />

      <div className="circle-panel-head">
        <span className="circle-panel-mascot" aria-hidden="true">
          <Mascot look={detail.mascot} size={48} />
        </span>
        <div className="circle-panel-title">
          <h3 className="circle-panel-name">{name}</h3>
          <p className="muted">
            {plural(count, 'member')}
            {owner && ' · You own this circle'}
          </p>
          {owner && (
            <button type="button" className="btn btn-sm" disabled={disabled} onClick={() => setEditing(true)}>
              <Pencil size={16} aria-hidden="true" />
              Edit circle
            </button>
          )}
        </div>
        <div className="circle-pills">
          <span className="circle-pill">
            <Flame size={14} aria-hidden="true" />
            {board.streak}-day circle streak
          </span>
          <span className="circle-pill">
            {board.studiedToday} of {count} studied today
          </span>
        </div>
      </div>

      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}

      <div className="circle-grid">
        <Leaderboard
          circleName={name}
          members={detail.members}
          board={board}
          owner={owner}
          disabled={disabled}
          onRemove={(m) =>
            setConfirm({
              title: `Remove ${m.displayName} from ${name}?`,
              body: 'They’ll stop seeing the circle. They can come back with an invite link.',
              label: 'Remove',
              run: async () => {
                await run(() => removeCircleMember(m.memberId), `Removed ${m.displayName} from ${name}.`);
              },
            })
          }
          onReport={(m) => setReport({ kind: 'circle_member', ref: m.memberId, name: m.displayName })}
        />

        <div className="circle-side">
          <SharedDecks
            circleName={name}
            decks={decks}
            disabled={disabled}
            onShare={() => {
              syncNow();
              setPicking(true);
            }}
            onTakeOff={(d) =>
              setConfirm({
                title: `Take ${d.title} off ${name}?`,
                body: 'People in the circle stop seeing it. Copies they already added stay with them.',
                label: 'Take it off',
                run: async () => {
                  await run(() => unshareCircleDeck(d.id), `Took ${d.title} off ${name}.`);
                },
              })
            }
            onReport={(d) => setReport({ kind: 'circle_deck', ref: d.id, name: d.title })}
          />

          {link && owner && (
            <InviteLink
              link={link}
              disabled={disabled}
              onRotate={() =>
                setConfirm({
                  title: 'Make a new invite link?',
                  body: 'The old link will stop working.',
                  label: 'Make new link',
                  run: async () => {
                    const token = await run(() => rotateCircleInvite(circleId), 'New invite link made. The old one stopped working.', false);
                    if (token) setLoaded((l) => (l ? { ...l, detail: { ...l.detail, inviteToken: token } } : l));
                  },
                })
              }
            />
          )}
        </div>
      </div>

      <div className="btn-row">
        <button
          type="button"
          className="btn btn-quiet btn-sm"
          disabled={disabled}
          onClick={() =>
            setConfirm({
              title: `Leave ${name}?`,
              body: owner
                ? 'You’ll stop seeing the circle. The member who joined first becomes the owner. If you’re the only one, the circle is deleted.'
                : 'You’ll stop seeing the circle. You can come back with an invite link.',
              label: 'Leave circle',
              run: async () => {
                await run(() => leaveCircle(circleId), `You left ${name}.`, false);
              },
            })
          }
        >
          <LogOut size={16} aria-hidden="true" />
          Leave circle
        </button>
        {!owner && (
          <button type="button" className="btn btn-quiet btn-sm" disabled={disabled} onClick={() => setReport({ kind: 'circle', ref: circleId, name })}>
            <Flag size={16} aria-hidden="true" />
            Report circle
          </button>
        )}
      </div>

      <ConfirmDialog
        open={confirm !== null}
        title={confirm?.title ?? ''}
        body={confirm?.body ?? ''}
        confirmLabel={confirm?.label ?? ''}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          const go = confirm?.run;
          setConfirm(null);
          void go?.();
        }}
      />
      <ReportDialog open={report !== null} onClose={() => setReport(null)} target={report} />
      {owner && (
        <EditCircleDialog
          open={editing}
          circleId={circleId}
          detail={detail}
          onClose={() => setEditing(false)}
          onSaved={(newName, style) => {
            setEditing(false);
            setLoaded((l) => (l ? { ...l, detail: { ...l.detail, name: newName, ...style } } : l));
            announce(`Saved ${newName}.`);
          }}
        />
      )}
      <ShareDeckPicker
        open={picking}
        circleName={name}
        onClose={() => setPicking(false)}
        onPick={async (deckId, title) => {
          setPicking(false);
          await run(() => shareDeckToCircle(circleId, deckId), `Shared ${title} with ${name}.`);
        }}
      />
    </div>
  );
}

/** One capybara per member on a strip of sky and water, each wearing their accessory. */
function Scene({ members }: { members: CircleMember[] }) {
  const shown = members.slice(0, SCENE_MAX);
  const more = members.length - shown.length;
  return (
    <div className="circle-scene">
      <ul className="circle-scene-row" role="list" aria-label="Members">
        {shown.map((m) => (
          <li key={m.memberId} className="circle-scene-member">
            <Capybara accessory={m.accessory} size={72} />
            <span className="circle-scene-name">{m.isMe ? 'You' : m.displayName}</span>
          </li>
        ))}
        {more > 0 && (
          <li className="circle-scene-member">
            <span className="circle-scene-name">+{more} more</span>
          </li>
        )}
      </ul>
    </div>
  );
}

function Leaderboard({
  circleName,
  members,
  board,
  owner,
  disabled,
  onRemove,
  onReport,
}: {
  circleName: string;
  members: CircleMember[];
  board: CircleBoard;
  owner: boolean;
  disabled: boolean;
  onRemove: (m: CircleMember) => void;
  onReport: (m: CircleMember) => void;
}) {
  const id = useId();
  const rows = useMemo(() => {
    const withCards = members.map((m) => ({ m, cards: board.weekCards[m.memberId] ?? null }));
    const shown = withCards.filter((r) => r.cards !== null).sort((a, b) => b.cards! - a.cards!);
    const hidden = withCards.filter((r) => r.cards === null);
    // Ties share a rank.
    let rank = 0;
    const ranked = shown.map((r, i) => {
      if (i === 0 || r.cards !== shown[i - 1].cards) rank = i + 1;
      return { ...r, rank: rank as number | null };
    });
    return [...ranked, ...hidden.map((r) => ({ ...r, rank: null }))];
  }, [members, board]);
  const max = Math.max(1, ...rows.map((r) => r.cards ?? 0));
  const together = rows.reduce((n, r) => n + (r.cards ?? 0), 0);

  return (
    <section className="circle-card-paper circle-board" aria-labelledby={`${id}-title`}>
      <div className="circle-card-paper-head">
        <h4 id={`${id}-title`}>Leaderboard</h4>
        <p className="muted">Cards studied this week · resets Monday</p>
      </div>
      <ol className="board-list" aria-label={`Leaderboard for ${circleName}`}>
        {rows.map(({ m, cards, rank }) => (
          <li key={m.memberId} className={`board-row${m.isMe ? ' is-me' : ''}`}>
            <span className="board-rank">
              <span aria-hidden="true">{rank ?? '–'}</span>
              <span className="visually-hidden">{rank === null ? 'No rank' : `Rank ${rank}`}</span>
            </span>
            <span className="board-capy" aria-hidden="true">
              <Capybara accessory={m.accessory} size={48} />
            </span>
            <div className="board-main">
              <p className="board-line">
                <span className="board-name">{m.isMe ? 'You' : m.displayName}</span>
                {m.role === 'owner' && <span className="tag">Owner</span>}
                <span className={cards === null ? 'board-cards muted' : 'board-cards'}>{cards === null ? 'Hidden by choice' : plural(cards, 'card')}</span>
              </p>
              <span className="board-bar" aria-hidden="true">
                <span className="board-bar-fill" style={{ width: `${cards === null ? 0 : Math.round((cards / max) * 100)}%` }} />
              </span>
            </div>
            {!m.isMe && (
              <div className="board-actions">
                {owner && (
                  <button type="button" className="btn btn-sm" disabled={disabled} onClick={() => onRemove(m)}>
                    Remove
                  </button>
                )}
                <button type="button" className="icon-btn" disabled={disabled} aria-label={`Report ${m.displayName}`} onClick={() => onReport(m)}>
                  <Flag size={16} aria-hidden="true" />
                </button>
              </div>
            )}
          </li>
        ))}
      </ol>
      <p className="muted board-foot">Together: {plural(together, 'card')}. People can hide their numbers in Privacy.</p>
    </section>
  );
}

function SharedDecks({
  circleName,
  decks,
  disabled,
  onShare,
  onTakeOff,
  onReport,
}: {
  circleName: string;
  decks: CircleDeck[];
  disabled: boolean;
  onShare: () => void;
  onTakeOff: (d: CircleDeck) => void;
  onReport: (d: CircleDeck) => void;
}) {
  const id = useId();
  const [copying, setCopying] = useState<string | null>(null);
  const [added, setAdded] = useState<Record<string, string>>({});

  async function copy(d: CircleDeck) {
    setCopying(d.id);
    const result = await getCircleDeck(d.id);
    setCopying(null);
    if (!result.ok) return showToast(result.message, { tone: 'error' });
    // Fresh ids on every copy; progress starts new, like a share link.
    const now = Date.now();
    const prepared = prepareSharedCopy(result.value, { now });
    if (!prepared.ok) return showToast('This deck couldn’t be added. Try again in a moment.', { tone: 'error' });
    importData(planImport(getSnapshot().data, { kind: 'backup', backup: prepared.backup, keepProgress: false }, { today: todayKey(), now }));
    setAdded((a) => ({ ...a, [d.id]: prepared.deckId }));
    showToast(`Added ${result.value.deck.name} to your decks.`);
  }

  return (
    <section className="circle-card-paper" aria-labelledby={`${id}-title`}>
      <h4 id={`${id}-title`} className="circle-card-paper-label">
        Shared decks
      </h4>
      <ul className="circle-decks" role="list" aria-label={`Decks shared in ${circleName}`}>
        {decks.map((d, i) => (
          <li key={d.id} className={`circle-deck ${TILE_TONES[i % TILE_TONES.length]}`}>
            <p className="circle-deck-title">{d.title}</p>
            <p className="circle-deck-meta">
              {plural(d.cardCount, 'card')}
              {d.sharedBy && !d.isMine && ` · ${d.sharedBy}`}
            </p>
            <div className="circle-deck-actions">
              {!d.isMine &&
                (added[d.id] ? (
                  <Link className="btn btn-sm" to={`/decks/${added[d.id]}`}>
                    Open the deck
                  </Link>
                ) : (
                  <button type="button" className="btn btn-sm" disabled={disabled || copying !== null} aria-label={`Copy ${d.title} to my decks`} onClick={() => void copy(d)}>
                    <CopyPlus size={16} aria-hidden="true" />
                    {copying === d.id ? 'Copying...' : 'Copy'}
                  </button>
                ))}
              {d.canRemove && (
                <button type="button" className="icon-btn" disabled={disabled} aria-label={`Take ${d.title} off ${circleName}`} onClick={() => onTakeOff(d)}>
                  <X size={16} aria-hidden="true" />
                </button>
              )}
              {!d.isMine && (
                <button type="button" className="icon-btn" disabled={disabled} aria-label={`Report ${d.title}`} onClick={() => onReport(d)}>
                  <Flag size={16} aria-hidden="true" />
                </button>
              )}
            </div>
          </li>
        ))}
        <li className="circle-deck is-add">
          <button type="button" className="circle-deck-add" disabled={disabled} onClick={onShare}>
            <Plus size={16} aria-hidden="true" />
            Share a deck
          </button>
        </li>
      </ul>
    </section>
  );
}

function InviteLink({ link, disabled, onRotate }: { link: string | null; disabled: boolean; onRotate: () => void }) {
  const id = useId();
  return (
    <section className="circle-card-paper">
      <label className="circle-card-paper-label" htmlFor={`${id}-link`}>
        Invite link
      </label>
      <div className="friends-inline">
        <input id={`${id}-link`} className="input" value={link ?? ''} readOnly disabled={!link} onFocus={(e) => e.currentTarget.select()} />
        <button type="button" className="btn" disabled={!link} onClick={() => link && void copyText(link)}>
          <Link2 size={16} aria-hidden="true" />
          Copy link
        </button>
      </div>
      <p className="field-hint">As owner, you can remove members. Anyone with the link can join, up to 30 people.</p>
      <div className="btn-row">
        <button type="button" className="btn btn-sm btn-quiet" disabled={disabled} onClick={onRotate}>
          <RefreshCw size={16} aria-hidden="true" />
          New invite link
        </button>
      </div>
    </section>
  );
}

/** "+ Share a deck": pick one of your own top-level decks. */
function ShareDeckPicker({ open, circleName, onClose, onPick }: { open: boolean; circleName: string; onClose: () => void; onPick: (deckId: string, title: string) => void }) {
  const id = useId();
  const data = useData();
  const decks = useMemo(() => topLevelDecks(data), [data]);
  const [choice, setChoice] = useState<string | null>(null);

  useEffect(() => {
    if (open) setChoice(null);
  }, [open]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const deck = decks.find((d) => d.id === choice);
    if (deck) onPick(deck.id, deck.name);
  }

  return (
    <Dialog open={open} onClose={onClose} title="Share a deck">
      {open && (
        <form className="dialog-form" onSubmit={submit}>
          <p className="muted">People in {circleName} can add their own copy. Changes you make later won’t reach copies people already added.</p>
          {decks.length === 0 ? (
            <p className="muted">You don’t have any decks yet.</p>
          ) : (
            <fieldset className="share-pick">
              <legend className="visually-hidden">Your decks</legend>
              {decks.map((d) => (
                <label key={d.id} className="check">
                  <input type="radio" name={`${id}-deck`} value={d.id} checked={choice === d.id} onChange={() => setChoice(d.id)} />
                  {d.name}
                </label>
              ))}
            </fieldset>
          )}
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={!choice}>
              Share
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
