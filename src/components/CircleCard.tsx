import { useCallback, useEffect, useId, useState } from 'react';
import { ChevronDown, Flag, Link2, LogOut, RefreshCw } from 'lucide-react';
import { ConfirmDialog } from './Dialog';
import { FriendRow } from './FriendRow';
import { ReportDialog, type ReportTarget } from './ReportDialog';
import { circleInviteLink, copyText, leaveCircle, loadCircle, removeCircleMember, rotateCircleInvite, type CircleDetail, type CircleMember, type CircleSummary } from '../lib/social';
import { showToast } from '../lib/toast';
import './CircleCard.css';

interface Confirm {
  title: string;
  body: string;
  label: string;
  run: () => Promise<void>;
}

interface Props {
  circle: CircleSummary;
  offline: boolean;
  /** Open (and load) on first render, e.g. a circle just made or joined. */
  startOpen?: boolean;
  announce: (message: string) => void;
}

/** One circle: a button header that opens its members, invite link and actions. */
export function CircleCard({ circle, offline, startOpen = false, announce }: Props) {
  const id = useId();
  const [open, setOpen] = useState(startOpen);
  const [detail, setDetail] = useState<CircleDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [report, setReport] = useState<ReportTarget | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const result = await loadCircle(circle.id);
    setLoading(false);
    if (result.ok) {
      setDetail(result.value);
      setError(null);
    } else setError(result.message);
  }, [circle.id]);

  useEffect(() => {
    if (startOpen) setOpen(true);
  }, [startOpen]);

  useEffect(() => {
    if (open && !offline) void load();
  }, [open, offline, load]);

  async function rotate() {
    setBusy(true);
    const result = await rotateCircleInvite(circle.id);
    setBusy(false);
    if (!result.ok) return showToast(result.message, { tone: 'error' });
    setDetail((d) => (d ? { ...d, inviteToken: result.value } : d));
    announce('New invite link made. The old one stopped working.');
  }

  async function remove(member: CircleMember) {
    setBusy(true);
    const result = await removeCircleMember(member.memberId);
    setBusy(false);
    if (!result.ok) return showToast(result.message, { tone: 'error' });
    announce(`Removed ${member.displayName} from ${circle.name}.`);
    await load();
  }

  async function leave() {
    setBusy(true);
    const result = await leaveCircle(circle.id);
    setBusy(false);
    if (!result.ok) return showToast(result.message, { tone: 'error' });
    announce(`You left ${circle.name}.`);
  }

  const disabled = offline || busy;
  const link = detail?.inviteToken ? circleInviteLink(detail.inviteToken) : null;
  const owner = detail?.isOwner ?? false;

  return (
    <li className="circle-card">
      <h3 className="circle-card-title">
        <button type="button" className="circle-card-head" aria-expanded={open} aria-controls={`${id}-panel`} onClick={() => setOpen((o) => !o)}>
          <ChevronDown size={18} aria-hidden="true" className="circle-card-chevron" />
          {circle.name}
        </button>
      </h3>
      {open && (
        <div id={`${id}-panel`} className="circle-card-panel">
          {offline && !detail && <p className="muted">Back online to see this circle.</p>}
          {loading && !detail && <span className="spinner" role="status" aria-label="Loading the circle" />}
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
          {detail && (
            <>
              {link && (
                <div className="field">
                  <label className="field-label" htmlFor={`${id}-link`}>
                    Invite link
                  </label>
                  <input id={`${id}-link`} className="input" value={link} readOnly onFocus={(e) => e.currentTarget.select()} />
                  <div className="btn-row">
                    <button type="button" className="btn btn-sm" onClick={() => void copyText(link)}>
                      <Link2 size={16} aria-hidden="true" />
                      Copy invite link
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-quiet"
                      disabled={disabled}
                      onClick={() =>
                        setConfirm({ title: 'Make a new invite link?', body: 'The old link will stop working.', label: 'Make new link', run: rotate })
                      }
                    >
                      <RefreshCw size={16} aria-hidden="true" />
                      New invite link
                    </button>
                  </div>
                  <p className="field-hint">Anyone with the link can join, up to 30 people.</p>
                </div>
              )}
              <ul className="friend-list" role="list" aria-label={`People in ${circle.name}`}>
                {detail.members.map((m) => (
                  <FriendRow
                    key={m.memberId}
                    name={m.displayName}
                    username={m.username}
                    stats={m}
                    tags={
                      <>
                        {m.role === 'owner' && <span className="tag">Owner</span>}
                        {m.isMe && <span className="tag">You</span>}
                      </>
                    }
                    actions={
                      m.isMe ? undefined : (
                        <>
                          {owner && (
                            <button
                              type="button"
                              className="btn btn-quiet btn-sm"
                              disabled={disabled}
                              onClick={() =>
                                setConfirm({
                                  title: `Remove ${m.displayName} from ${circle.name}?`,
                                  body: 'They’ll stop seeing the circle. They can come back with an invite link.',
                                  label: 'Remove',
                                  run: () => remove(m),
                                })
                              }
                            >
                              Remove
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-quiet btn-sm"
                            disabled={disabled}
                            onClick={() => setReport({ kind: 'circle_member', ref: m.memberId, name: m.displayName })}
                          >
                            Report
                          </button>
                        </>
                      )
                    }
                  />
                ))}
              </ul>
            </>
          )}
          <div className="btn-row">
            <button
              type="button"
              className="btn btn-quiet btn-sm"
              disabled={disabled || !detail}
              onClick={() =>
                setConfirm({
                  title: `Leave ${circle.name}?`,
                  body: owner
                    ? 'You’ll stop seeing the circle. The member who joined first becomes the owner. If you’re the only one, the circle is deleted.'
                    : 'You’ll stop seeing the circle. You can come back with an invite link.',
                  label: 'Leave circle',
                  run: leave,
                })
              }
            >
              <LogOut size={16} aria-hidden="true" />
              Leave circle
            </button>
            {detail && !owner && (
              <button
                type="button"
                className="btn btn-quiet btn-sm"
                disabled={disabled}
                onClick={() => setReport({ kind: 'circle', ref: circle.id, name: circle.name })}
              >
                <Flag size={16} aria-hidden="true" />
                Report circle
              </button>
            )}
          </div>
        </div>
      )}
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
    </li>
  );
}
