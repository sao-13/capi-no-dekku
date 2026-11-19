import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { CircleAlert } from 'lucide-react';
import { requireAccount, useAccount } from '../lib/auth';

/** Re-render when the connection changes, since being offline closes the gate too. */
function useOnline() {
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);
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

/** Shows `children` only to signed-in people who are online; everyone else gets "Sign in to use this". */
export function SignInGate({ feature, children }: { feature: string; children: ReactNode }) {
  useAccount();
  useOnline();
  const gate = requireAccount();
  if (gate.allowed) return <>{children}</>;

  return (
    <div className="notice" role="group" aria-label={feature}>
      <CircleAlert size={18} aria-hidden="true" />
      <div>
        <p className="notice-title">Sign in to use this</p>
        {gate.reason === 'guest' && (
          <p className="muted">
            <Link to="/customize">Sign in on the Customizations page</Link>
          </p>
        )}
        {gate.reason === 'offline' && <p className="muted">You're offline. This needs the internet.</p>}
        {gate.reason === 'unavailable' && <p className="muted">Accounts aren't switched on in this version.</p>}
      </div>
    </div>
  );
}
