import { useId, useState, type FormEvent } from 'react';
import { Dialog } from './Dialog';
import { REPORT_DETAILS_MAX } from '../lib/nameFilter';
import { submitReport, type ReportKind, type ReportReason } from '../lib/social';
import { showToast } from '../lib/toast';

export interface ReportTarget {
  kind: ReportKind;
  ref: string | null;
  token?: string;
  name: string;
}

const REASONS: [ReportReason, string][] = [
  ['spam', 'Spam'],
  ['harassment', 'Bullying or harassment'],
  ['inappropriate_name', 'Inappropriate name'],
  ['inappropriate_content', 'Inappropriate content'],
  ['other', 'Something else'],
];

export function ReportDialog({ open, onClose, target }: { open: boolean; onClose: () => void; target: ReportTarget | null }) {
  return (
    <Dialog open={open && target !== null} onClose={onClose} title={`Report ${target?.name ?? ''}`}>
      {open && target && <ReportForm target={target} onClose={onClose} />}
    </Dialog>
  );
}

function ReportForm({ target, onClose }: { target: ReportTarget; onClose: () => void }) {
  const id = useId();
  const [reason, setReason] = useState<ReportReason>('spam');
  const [details, setDetails] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const length = [...details.trim()].length;

  async function send(event: FormEvent) {
    event.preventDefault();
    if (length > REPORT_DETAILS_MAX) {
      setError('Use at most 500 characters.');
      return;
    }
    setSending(true);
    setError(null);
    const result = await submitReport({
      kind: target.kind,
      ref: target.kind === 'deck_share' ? null : target.ref,
      reason,
      ...(details.trim() && { details: details.trim() }),
      ...(target.token && { token: target.token }),
    });
    setSending(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    onClose();
    showToast('Thanks. Your report was sent.');
  }

  return (
    <form className="dialog-form" onSubmit={send} noValidate>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-reason`}>
          What’s wrong?
        </label>
        <select id={`${id}-reason`} className="select" value={reason} onChange={(e) => setReason(e.target.value as ReportReason)} autoFocus>
          {REASONS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-details`}>
          Anything else? (optional)
        </label>
        <textarea
          id={`${id}-details`}
          className="textarea"
          rows={4}
          value={details}
          maxLength={REPORT_DETAILS_MAX}
          aria-describedby={`${id}-count${error ? ` ${id}-error` : ''}`}
          onChange={(e) => setDetails(e.target.value)}
        />
        <p className="field-hint" id={`${id}-count`}>
          {length} of 500
        </p>
      </div>
      {target.kind === 'friend' && <p className="muted">You can also block them.</p>}
      {error && (
        <p className="field-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={sending}>
          {sending ? 'Sending...' : 'Send report'}
        </button>
      </div>
    </form>
  );
}
