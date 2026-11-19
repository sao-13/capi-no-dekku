import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CloudAlert, CloudCheck, CloudOff, RefreshCw, type LucideIcon } from 'lucide-react';
import { statusText, useAccount } from '../lib/auth';
import { useSyncStatus, type SyncStatus as Status } from '../lib/sync';
import './SyncStatus.css';

const ICONS: Record<Exclude<Status['state'], 'off'>, LucideIcon> = {
  synced: CloudCheck,
  syncing: RefreshCw,
  offline: CloudOff,
  error: CloudAlert,
  blocked: CloudAlert,
};

const WORRYING = new Set<Status['state']>(['offline', 'error', 'blocked']);

/**
 * Speaks only on the way into offline, error or blocked, and back to synced after one of those.
 * Routine syncing stays quiet.
 */
function useAnnouncement(state: Status['state'] | null, text: string | null) {
  const [message, setMessage] = useState('');
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (!state || !text) {
      if (!state) last.current = null;
      return;
    }
    if (WORRYING.has(state)) {
      if (last.current !== text) {
        last.current = text;
        setMessage(text);
      }
    } else if (state === 'synced' && last.current && last.current !== text) {
      last.current = text;
      setMessage(text);
    }
  }, [state, text]);
  return message;
}

/** Sync state for signed-in people; nothing for guests, builds without accounts, or while sync is off. */
export function SyncStatus({ compact = false }: { compact?: boolean }) {
  const account = useAccount();
  const status = useSyncStatus();
  const signedIn = account.status === 'signed-in';
  const text = signedIn ? statusText(status) : null;
  const message = useAnnouncement(signedIn ? status.state : null, text);
  const Icon = status.state === 'off' ? null : ICONS[status.state];
  const tone = `is-${status.state}${status.state === 'error' || status.state === 'blocked' ? ' is-alert' : ''}`;

  return (
    <>
      {/* Mounted even when empty, so screen readers pick up the first change. */}
      <p className="visually-hidden" aria-live="polite">
        {message}
      </p>
      {text && Icon && (compact ? (
        <Link to="/customize" className={`icon-btn sync-status-compact ${tone}`} aria-label={text} title={text}>
          <Icon size={18} aria-hidden="true" />
        </Link>
      ) : (
        <Link to="/customize" className={`sync-status ${tone}`}>
          <Icon size={16} aria-hidden="true" />
          <span>{text}</span>
        </Link>
      ))}
    </>
  );
}
