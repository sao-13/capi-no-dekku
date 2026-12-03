import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Users } from 'lucide-react';
import { SignInForm } from '../components/AccountSection';
import { Capybara } from '../components/Capybara';
import { clearPendingLink, getPendingLink, isToken, joinCircle, savePendingLink, useSocialGate } from '../lib/social';
import { showToast } from '../lib/toast';
import './Friends.css';
import './JoinCircle.css';

/** `/join/:token`: a circle invite link. Signs a guest in on the spot, then one click joins and opens the circle. */
export function JoinCircle() {
  const { token: raw = '' } = useParams();
  const token = raw.trim().toLowerCase();
  const gate = useSocialGate();
  // If the sign-in email is opened in another browser, Friends still offers the invite there after signing in.
  useState(() => gate.mode === 'guest' && isToken(token) && savePendingLink('circle', token));

  let body;
  if (!isToken(token)) {
    body = <p>This invite link doesn’t work. Ask for a new one.</p>;
  } else if (gate.mode === 'unavailable') {
    body = <p>Accounts aren’t switched on in this version, so circles can’t be joined here.</p>;
  } else if (gate.mode === 'guest') {
    body = (
      <div className="fc-card is-paper join-signin">
        <SignInForm heading="Sign in to join" returnTo={`/join/${token}`} />
        <p className="muted">The link in the email brings you back here.</p>
      </div>
    );
  } else if (gate.mode === 'offline') {
    body = <p>You’re offline. Open this link again when you’re back online.</p>;
  } else {
    body = <JoinButton token={token} />;
  }

  return (
    <div className="page friends join">
      <section className="fc-card is-navy join-card" aria-labelledby="join-title">
        <span className="join-capy" aria-hidden="true">
          <Capybara accessory="flower" size={96} />
        </span>
        <h1 id="join-title">
          <Users size={24} aria-hidden="true" />
          You’re invited to a circle
        </h1>
        <p>A circle is a small study group. You’ll see each other’s streaks and can share decks.</p>
        {body}
      </section>
    </div>
  );
}

function JoinButton({ token }: { token: string }) {
  const navigate = useNavigate();
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function join() {
    setJoining(true);
    setError(null);
    const result = await joinCircle(token);
    setJoining(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    if (getPendingLink()?.value === token) clearPendingLink();
    showToast(result.value ? `You joined ${result.value.name}.` : 'You joined the circle.');
    navigate('/friends', { replace: true, state: { circleId: result.id } });
  }

  return (
    <>
      <div className="btn-row">
        <button type="button" className="btn btn-primary btn-lg" disabled={joining} onClick={() => void join()}>
          {joining ? 'Joining...' : 'Join the circle'}
        </button>
        <Link to="/friends" className="btn btn-quiet">
          Not now
        </Link>
      </div>
      {error && (
        <p className="field-error join-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
