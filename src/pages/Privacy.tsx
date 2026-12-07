import { Link } from 'react-router-dom';
import './Privacy.css';

/** Where people write to about their data, including deleting an account. */
export const CONTACT_EMAIL = 'saosevi@gmail.com';
const UPDATED = '4 December 2026';

export function Privacy() {
  return (
    <div className="page privacy">
      <header className="page-head">
        <h1>Privacy</h1>
        <p className="page-lede">What Capi’s Deck keeps, where it keeps it, and who can see it.</p>
      </header>

      <div className="sheet privacy-body">
        <p className="muted">Last updated {UPDATED}.</p>

        <h2>Without an account</h2>
        <p>
          Everything you make and do stays in this browser: decks, cards, answers, notes, settings and the files you open in Card studio.
          None of it is sent to us.
        </p>

        <h2>With an account</h2>
        <p>Signing in backs up your decks and keeps them in step across your devices. Our database provider, Supabase, stores:</p>
        <ul>
          <li>your email address, used only to sign you in</li>
          <li>your display name, your username if you pick one, and your friend code</li>
          <li>your privacy choices</li>
          <li>your decks and cards, and where each card is in its study schedule</li>
          <li>how many cards and quizzes you did each day</li>
          <li>your friends, circles, share links and any reports you send</li>
        </ul>
        <p>
          These stay in this browser only and are never uploaded: each separate answer, quiz history, sticky notes, images, settings and
          Card studio files. We never ask for your age, birthday, school or location.
        </p>

        <h2>Signing in with Google</h2>
        <p>
          If you choose “Continue with Google”, Google tells us your email address, your name and your profile picture. Capi’s Deck
          uses only the email address, to know which account is yours. Supabase keeps the basic profile Google sends with your sign-in
          record, but the app never shows your Google name or picture to anyone. We don’t ask Google for anything else, such as your
          contacts, files or calendar. We don’t sell Google user data, share it with anyone else, or use it for ads.
        </p>
        <p>
          The sign-in card shows Google’s own sign-in button, which loads from Google. It loads only while that card is on screen,
          and only for people who aren’t signed in, so Google learns of that visit under{' '}
          <a href="https://policies.google.com/privacy">Google’s own privacy policy</a>. Google’s button also sets a small cookie
          called g_state on this site, which Google uses for the state of its sign-in prompt.
        </p>

        <h2>What other people see</h2>
        <p>
          Friends and people in your circles see your display name, your username and only the stats you allow (streak, level,
          accuracy and cards this week). You can turn each one off under Friends. Nobody else ever sees your email address. A share link
          shows that one deck to anyone signed in who has the link, until you stop sharing it. The deck’s name is written into the
          link itself, so anyone who has the link, and the chat app it’s pasted into, can see the name.
        </p>

        <h2>Visits</h2>
        <p>
          The site is hosted by Vercel, which counts page visits with Vercel Web Analytics. It uses no cookies and gets only the page’s
          address, with deck ids and link codes taken out. There are no ads, and nothing else tracks visits apart from Google’s
          sign-in button on the sign-in card, described above.
        </p>

        <h2>Deleting your data</h2>
        <p>
          You can delete decks and cards at any time, and the deletion syncs to your other devices. To delete your account and
          everything stored with it, email us from the address you sign in with. To remove what’s kept in a browser, clear this site’s
          data in that browser’s settings.
        </p>

        <h2>Contact</h2>
        <p>
          Questions or requests: <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
        </p>

        <p>
          <Link to="/">Back to Capi’s Deck</Link>
        </p>
      </div>
    </div>
  );
}
