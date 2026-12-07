import { useEffect, useState, type MouseEvent } from 'react';
import { Link } from 'react-router-dom';
import { BODY, PALETTE } from '../components/capiSprite';
import { Capi, sayCapi } from '../components/Capi';
import { PixelSprite, Tomato } from '../components/Doodles';
import { CAPI_IMPORT, TOMATO_NOTES } from '../content/messages';
import { rainTo } from '../lib/capiRain';
import { useSettings } from '../lib/settings';
import { ding } from '../lib/sound';
import { useRouteFocus } from '../lib/useRouteFocus';
import { markWelcomed } from '../lib/welcome';
import './Welcome.css';

const DEMO_CARDS = [
  { front: 'Water is made of two hydrogen atoms and one _____ atom.', back: 'oxygen' },
  { front: 'What is the chemical symbol for gold?', back: 'Au' },
  { front: 'What gas do plants take in from the air to make their food?', back: 'Carbon dioxide' },
];

const SOURCE_LINE = 'The mitochondrion makes most of the cell’s ATP.';

const CARD_TYPES = [
  { name: 'Basic', sample: 'What is the powerhouse of the cell?', about: 'A question on the front, the answer on the back.' },
  { name: 'Reversed', sample: 'Na ⇄ Sodium', about: 'One card, asked both ways.' },
  { name: 'Cloze', sample: 'The powerhouse of the cell is the _____.', about: 'Hide words in a sentence and fill in the blank.' },
  { name: 'Image occlusion', sample: 'Name the hidden part of the diagram.', about: 'Draw boxes over a picture and guess what’s under each.' },
  { name: 'Multiple choice', sample: 'What is the pH of pure water at 25 °C?', about: 'One right answer and three wrong ones.' },
  { name: 'Type-in', sample: 'What gas do plants take in?', about: 'Type the answer. Small typos are forgiven.' },
];

// Made-up shading for the progress picture: 0 is an empty day.
const HEAT = [0, 2, 0, 4, 2, 0, 0, 2, 4, 4, 0, 2, 0, 0, 4, 2, 2, 0, 4, 4, 2, 0, 2, 4, 0, 2, 4, 4];

function StartButton({ large }: { large?: boolean }) {
  const { noFluff } = useSettings();

  function onClick(e: MouseEvent) {
    // New-tab clicks stay ordinary links, and calm settings skip the show.
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (noFluff || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    e.preventDefault();
    rainTo('/');
  }

  return (
    <Link to="/" className={`btn btn-primary${large ? ' btn-lg' : ' btn-sm'}`} onClick={onClick}>
      Start studying
    </Link>
  );
}

/** Capi answers; with him hidden there'd be nothing to answer with, so the button goes too. */
function ImportButton() {
  const { capi, noFluff } = useSettings();
  if (!capi || noFluff) return null;
  return (
    <button type="button" className="btn btn-lg" onClick={() => sayCapi(CAPI_IMPORT)}>
      Coming from another app?
    </button>
  );
}

/** Capi, bigger than in the app. */
function BigCapi() {
  const wide = () => window.innerWidth > 860;
  const [big, setBig] = useState(wide);
  useEffect(() => {
    const onResize = () => setBig(wide());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return <Capi size={big ? 192 : 120} awake perch=".lp-perch" motto={TOMATO_NOTES[0]} />;
}

function Window({ title, id, className, children }: { title: string; id?: string; className?: string; children: React.ReactNode }) {
  return (
    <section id={id} className={`lp-window${className ? ` ${className}` : ''}`} aria-label={title}>
      <h2 className="lp-bar">{title}</h2>
      {children}
    </section>
  );
}

function DemoCard() {
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const card = DEMO_CARDS[index];

  function flip() {
    ding();
    setFlipped((f) => !f);
  }

  function rate() {
    ding();
    setFlipped(false);
    setIndex((i) => (i + 1) % DEMO_CARDS.length);
  }

  return (
    <Window title="Tutorial Cards | Chemistry" className="lp-demo">
      <div className="lp-body">
        <button type="button" key={index} className={`lp-flip${flipped ? ' is-flipped' : ''}`} onClick={flip}>
          <span className="lp-face" aria-hidden={flipped}>
            <span className="lp-question">{card.front}</span>
            <span className="lp-hint">Click to flip</span>
          </span>
          <span className="lp-face lp-face-back" aria-hidden={!flipped}>
            <span className="lp-question">{card.back}</span>
            <span className="lp-hint">Click to flip back</span>
          </span>
        </button>
        <div className="lp-ratings">
          <button type="button" className="btn btn-danger" onClick={rate}>
            Didn’t understand
          </button>
          <button type="button" className="btn" onClick={rate}>
            Almost
          </button>
          <button type="button" className="btn lp-good" onClick={rate}>
            Understood well
          </button>
        </div>
      </div>
    </Window>
  );
}

function StudioDemo() {
  const [back, setBack] = useState('The mitochondrion');
  return (
    <Window title="Card studio" id="card-studio" className="lp-studio">
      <div className="lp-split">
        <div className="lp-body lp-doc">
          <p className="lp-file">bio-notes.pdf · page 3</p>
          <i className="lp-line" />
          <i className="lp-line lp-line-short" />
          <p>
            <mark>{SOURCE_LINE}</mark>
          </p>
          <i className="lp-line" />
          <i className="lp-line lp-line-shorter" />
          <button type="button" className="btn btn-sm" onClick={() => setBack(SOURCE_LINE)}>
            Send to card
          </button>
        </div>
        <div className="lp-body lp-editor">
          <label>
            Front
            <input className="input" readOnly value="What makes most of the cell’s ATP?" />
          </label>
          <label>
            Back
            <input className="input" readOnly value={back} />
          </label>
          <p className="lp-caption">Open a PDF, Word file, image or text file beside the editor, highlight what matters and send it into a card.</p>
        </div>
      </div>
    </Window>
  );
}

function TypesDemo() {
  const [chosen, setChosen] = useState(0);
  const type = CARD_TYPES[chosen];
  return (
    <Window title="New card" id="card-types" className="lp-types">
      <span className="lp-tape lp-tape-top" aria-hidden="true" />
      <div className="lp-body">
        <div className="lp-tabs" role="group" aria-label="Card type">
          {CARD_TYPES.map((t, i) => (
            <button key={t.name} type="button" className="btn btn-sm" aria-pressed={i === chosen} onClick={() => setChosen(i)}>
              {t.name}
            </button>
          ))}
        </div>
        <div className="lp-preview" aria-live="polite">
          <p className="lp-sheet lp-question">{type.sample}</p>
          <p>{type.about}</p>
        </div>
      </div>
    </Window>
  );
}

export function Welcome() {
  const mainRef = useRouteFocus();
  useEffect(markWelcomed, []);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  return (
    <div className="lp">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="lp-nav">
        <span className="lp-brand">
          <img className="wordmark-logo" src="/favicon.svg" alt="" width={48} height={48} />
          Capi’s Deck
        </span>
        <nav aria-label="On this page">
          <a href="#card-studio">Card studio</a>
          <a href="#card-types">Card types</a>
          <a href="#extras">Extras</a>
        </nav>
        <span className="lp-nav-end">
          <span className="wordmark-ja" lang="ja">
            capiのデッキ
          </span>
          <StartButton />
        </span>
      </header>

      <main id="main" ref={mainRef} tabIndex={-1}>
        <div className="lp-hero">
          <div className="lp-intro">
            <span className="lp-tape lp-tape-left" aria-hidden="true" />
            <span className="lp-tape lp-tape-right" aria-hidden="true" />
            <h1>Make flashcards with Capi!</h1>
            <p>Unlimited hearts, Unlimited hints, everything free! Also, it’s offline so you can study whenever u want.</p>
            <div className="lp-actions">
              <StartButton large />
              <ImportButton />
            </div>
          </div>
          <div className="lp-pinned">
            <p className="lp-note lp-note-pink lp-note-hearts">Infinite hearts, no need 2 pay!</p>
            <DemoCard />
          </div>
        </div>

        {/* Room for Capi to start out in; its floor is his first perch. */}
        <div className="lp-lane" aria-hidden="true">
          <div className="lp-perch" />
        </div>

        <div className="lp-pinned">
          <p className="lp-note lp-note-yellow lp-note-files">files never leave your device!!</p>
          <StudioDemo />
        </div>

        <TypesDemo />

        <div id="extras" className="lp-extras">
          <Window title="Pomodoro" className="lp-tilt-left">
            <div className="lp-body">
              <p className="lp-time">
                <Tomato size={40} />
                30:00
              </p>
              <p className="lp-caption">Click the pixel tomato for a timer with a twin-bell alarm clock.</p>
            </div>
          </Window>
          <ul className="lp-note lp-note-pink lp-list">
            <li>quiz mode = unlimited hearts</li>
            <li>sticky notes on any card</li>
            <li>import from anki + quizlet</li>
          </ul>
          <Window title="Progress" className="lp-tilt-right">
            <div className="lp-body">
              <div className="lp-heat" aria-hidden="true">
                {HEAT.map((level, i) => (
                  <i key={i} data-level={level} />
                ))}
              </div>
              <p className="lp-caption">Streaks, a study calendar, accuracy per deck, EXP and levels. One switch hides it all.</p>
            </div>
          </Window>
        </div>

        <section className="lp-ready" aria-labelledby="lp-ready-heading">
          <span className="lp-ready-capy">
            <PixelSprite rows={BODY.walk1} palette={PALETTE} size={96} />
          </span>
          <div>
            <h2 id="lp-ready-heading">Ready when you are.</h2>
            <p className="lp-caption">Your decks stay in this browser. Install it as an app if you like.</p>
          </div>
          <div className="lp-ready-action">
            <StartButton large />
          </div>
        </section>

        <p className="lp-caption lp-foot">
          <Link to="/privacy">Privacy</Link> · <Link to="/terms">Terms</Link>
        </p>
      </main>
      {/* Not in the pre-rendered copy (src/prerender.tsx), so he arrives once the page is live. */}
      {mounted && <BigCapi />}
    </div>
  );
}
