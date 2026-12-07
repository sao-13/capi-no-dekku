import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { CalendarCheck, Check, Dumbbell, FolderOpen, Lightbulb, ListChecks, RotateCcw, X } from 'lucide-react';
import { EmptyState } from '../components/EmptyState';
import { answerPractice, answerStudy, useData } from '../lib/store';
import { deckFamilyIds } from '../lib/deckStats';
import { describeInterval, itemsOf, nextDueDay, nextIntervalDays, typeOf, TYPE_LABEL, type Item } from '../lib/srs';
import { isPaced, learningStepsOf, nextIntervalUnder, planFor, practiceQueue, rootDeck, slipAfterOf, studyQueue, tomorrowFor } from '../lib/plan';
import { fmt } from '../components/PlanSteps';
import { useSettings } from '../lib/settings';
import { ding } from '../lib/sound';
import { faces } from '../components/CardContent';
import { RichText } from '../components/RichText';
import { OcclusionView } from '../components/OcclusionView';
import { clozeAnswer, plainText } from '../lib/markup';
import { shuffle } from '../lib/quiz';
import { useSessionCheers } from '../lib/useSessionCheers';
import { whoosh } from '../lib/sound';
import { gradeTyped, type TypeinResult } from '../lib/typein';
import { SessionBar } from '../components/SessionBar';
import { SessionDone } from '../components/SessionDone';
import { StickyNotes } from '../components/StickyNotes';
import { Capybara } from '../components/Capybara';
import { tutorialLine } from '../lib/sample';
import { setNotesOpen, useCardNote, useNotesOpen } from '../lib/notes';
import { formatRelativeDay, plural, todayKey } from '../lib/dates';
import type { AppData, DayKey, Grade } from '../lib/types';
import './Study.css';

/** How long the next card takes to slide in; presses meanwhile are ignored, so none skips a card. */
const ARRIVE_MS = 180;

/**
 * Due reviews first (oldest first), then new items in the order they were written: up to 20 a session
 * without a plan, today's share under one (lib/plan.ts). Practice: every card, due first.
 */
function buildQueue(data: AppData, deckId: string | undefined, today: DayKey, ahead: boolean, practice: boolean): string[] {
  return practice ? practiceQueue(data, deckId) : studyQueue(data, deckId, today, ahead);
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Reveal part of each word: a third per hint level, at least the first letter. */
function hintFor(answer: string, level: number): string {
  return answer
    .split(/(\s+)/)
    .map((w) =>
      /^\s+$/.test(w)
        ? w
        : [...w].map((ch, i) => (i < Math.max(1, Math.ceil((w.length * level) / 3)) || !/[\p{L}\p{N}]/u.test(ch) ? ch : '_')).join(''),
    )
    .join('');
}

interface Tally {
  firstTry: Map<string, boolean>;
  answers: number;
}

export function Study() {
  const { deckId } = useParams();
  const [params, setParams] = useSearchParams();
  const ahead = params.get('ahead') === '1';
  const data = useData();
  const deck = deckId ? data.decks.find((d) => d.id === deckId) : undefined;
  const today = todayKey();
  const { noFluff } = useSettings();
  const treePlan = deckId ? planFor(data, deckId) : undefined;
  // Studying ahead never runs past a paced plan: it becomes practice, which leaves the plan alone.
  const practice = params.get('practice') === '1' || (ahead && isPaced(treePlan));
  /** Today's cards under a plan: the plan's pill, hints and end screen. */
  const planned = !practice && !!deckId && isPaced(treePlan);

  // The queue is fixed when the session starts (or restarts); answers update the store without reshuffling it.
  const [sessionKey, setSessionKey] = useState(0);
  const [queue, setQueue] = useState<string[]>(() => buildQueue(data, deckId, today, ahead, practice));
  const [position, setPosition] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [tally, setTally] = useState<Tally>({ firstTry: new Map(), answers: 0 });
  const stageRef = useRef<HTMLDivElement>(null);
  const answerRef = useRef<HTMLDivElement>(null);
  const cheers = useSessionCheers();
  const [hintLevel, setHintLevel] = useState(0);
  const [ruledOut, setRuledOut] = useState<Set<number>>(new Set());
  const [chosen, setChosen] = useState<number | null>(null);
  const [typed, setTyped] = useState('');
  const [typedResult, setTypedResult] = useState<TypeinResult | null>(null);
  const typedRef = useRef<HTMLTextAreaElement>(null);
  /** Queue keys rated "Almost", with the time they may come back. */
  const holds = useRef(new Map<string, number>());
  /** How many times each queue key was rated "Almost", for the plan's learning steps. */
  const almosts = useRef(new Map<string, number>());
  /** Until when the next card is still sliding in. */
  const arriving = useRef(0);
  const settling = () => Date.now() < arriving.current;
  // The position last answered and last revealed: two key presses in one tick see the same stale state,
  // so these keep a card from being answered (or checked) twice whatever the motion setting.
  const answeredAt = useRef(-1);
  const revealedAt = useRef(-1);
  const notesOpen = useNotesOpen();

  const restart = useCallback(
    (studyAhead: boolean) => {
      setQueue(buildQueue(data, deckId, todayKey(), studyAhead, practice));
      setPosition(0);
      answeredAt.current = -1;
      revealedAt.current = -1;
      setFlipped(false);
      setTyped('');
      setTypedResult(null);
      holds.current = new Map();
      almosts.current = new Map();
      setTally({ firstTry: new Map(), answers: 0 });
      setSessionKey((k) => k + 1);
      cheers.reset();
    },
    [data, deckId, cheers, practice],
  );

  // Rebuild when the route, "study ahead" or practice changes.
  const routeKey = `${deckId ?? 'all'}:${ahead}:${practice}`;
  const lastRoute = useRef(routeKey);
  useEffect(() => {
    if (lastRoute.current !== routeKey) {
      lastRoute.current = routeKey;
      restart(ahead);
    }
  }, [routeKey, ahead, restart]);

  const itemsByKey = useMemo(() => new Map(data.cards.flatMap(itemsOf).map((i) => [i.key, i])), [data.cards]);
  // Skip cards that were deleted mid-session.
  const liveQueue = queue.filter((key) => itemsByKey.has(key));
  const current: Item | undefined = itemsByKey.get(liveQueue[position]);
  const finished = liveQueue.length > 0 && position >= liveQueue.length;
  const isMcq = current ? typeOf(current.card) === 'mcq' : false;
  const isTypein = current ? typeOf(current.card) === 'typein' : false;
  const currentNote = useCardNote(current?.card.id ?? '');
  // Multiple Choice options, shuffled afresh each time the card comes up.
  const options = useMemo(
    () => (current && isMcq ? shuffle([current.card.back, ...(current.card.wrong ?? [])]) : []),
    [current?.key, position, isMcq],
  );

  // The answer box grows with the text, so nothing scrolls inside it.
  useLayoutEffect(() => {
    const box = typedRef.current;
    if (!box) return;
    box.style.height = 'auto';
    box.style.height = `${box.scrollHeight}px`;
  }, [typed, current?.key, position]);

  // Type-in cards start in the answer box.
  useEffect(() => {
    if (!isTypein || flipped) return;
    // A frame later, so it lands after FocusLayout moves focus to <main> on arriving at the page.
    const frame = requestAnimationFrame(() => typedRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [current?.key, position, isTypein, flipped]);

  const flip = useCallback(() => {
    if (settling()) return;
    setFlipped(true);
    whoosh();
    requestAnimationFrame(() => answerRef.current?.focus({ preventScroll: true }));
  }, []);

  const answer = useCallback(
    (grade: Grade) => {
      if (!current || !flipped || settling() || answeredAt.current === position) return;
      answeredAt.current = position;
      // Multiple Choice and Type-in answers are cheered when checked; the rest when rated.
      if (!isMcq && !isTypein) cheers.record(grade === 1);
      (practice ? answerPractice : answerStudy)(current.card.id, current.variant, grade);
      // Learning steps and the slip gap come from the card's plan; without one they are 5 minutes and 3 cards.
      const cardPlan = practice ? undefined : planFor(data, current.card.deckId);
      setTally((t) => {
        const firstTry = new Map(t.firstTry);
        if (!firstTry.has(current.key)) firstTry.set(current.key, grade === 1);
        return { firstTry, answers: t.answers + 1 };
      });

      const now = Date.now();
      const holdUntil = holds.current;
      holdUntil.delete(current.key);
      const rest = liveQueue.slice(position + 1);
      if (grade === 3) rest.splice(isTypein ? 0 : Math.min(slipAfterOf(cardPlan), rest.length), 0, current.key);
      if (grade === 2) {
        const steps = learningStepsOf(cardPlan);
        const nth = almosts.current.get(current.key) ?? 0;
        almosts.current.set(current.key, nth + 1);
        rest.push(current.key);
        holdUntil.set(current.key, now + steps[Math.min(nth, steps.length - 1)] * 60_000);
      }
      // A card on hold waits behind any ready card; if every card left is on hold, the soonest comes now.
      const held = (key: string) => (holdUntil.get(key) ?? 0) > now;
      if (rest.length > 1 && held(rest[0])) {
        const ready = rest.findIndex((key) => !held(key));
        const pick = ready >= 0 ? ready : rest.reduce((soonest, key, i) => (holdUntil.get(key)! < holdUntil.get(rest[soonest])! ? i : soonest), 0);
        rest.unshift(...rest.splice(pick, 1));
      }
      if (rest.length) holdUntil.delete(rest[0]);
      const nextQueue = [...liveQueue.slice(0, position + 1), ...rest];
      setQueue(nextQueue);
      cheers.progress((position + 1) / nextQueue.length);

      setFlipped(false);
      setHintLevel(0);
      setRuledOut(new Set());
      setChosen(null);
      setTyped('');
      setTypedResult(null);
      setPosition((p) => p + 1);
      if (!noFluff && !reducedMotion()) arriving.current = Date.now() + ARRIVE_MS;
      requestAnimationFrame(() => (typedRef.current ?? stageRef.current)?.focus({ preventScroll: true }));
    },
    [current, flipped, isMcq, isTypein, cheers, position, liveQueue, practice, data, noFluff],
  );

  const choose = useCallback(
    (i: number) => {
      if (!current || chosen !== null || ruledOut.has(i) || settling() || revealedAt.current === position) return;
      revealedAt.current = position;
      setChosen(i);
      setFlipped(true);
      whoosh();
      cheers.record(options[i] === current.card.back);
      requestAnimationFrame(() => answerRef.current?.querySelector<HTMLButtonElement>('.mcq-next')?.focus());
    },
    [current, chosen, ruledOut, options, cheers, position],
  );

  const checkTyped = useCallback(() => {
    if (!current || flipped || !isTypein || settling() || revealedAt.current === position) return;
    revealedAt.current = position;
    const result = gradeTyped(typed, faces(current.card, current.variant).answer);
    setTypedResult(result);
    setFlipped(true);
    whoosh();
    cheers.record(result.correct);
    // Focus leaves the answer box so 1/2/3, Space and Enter rate the card.
    requestAnimationFrame(() => answerRef.current?.focus({ preventScroll: true }));
  }, [current, flipped, isTypein, typed, cheers, position]);

  const hint = useCallback(() => {
    if (!current || flipped) return;
    if (isMcq) {
      const wrongIdx = options.map((o, i) => (o === current.card.back || ruledOut.has(i) ? -1 : i)).filter((i) => i >= 0);
      if (wrongIdx.length <= 1) return;
      setRuledOut((r) => new Set(r).add(wrongIdx[Math.floor(Math.random() * wrongIdx.length)]));
      return;
    }
    if (hintLevel >= 2) return;
    setHintLevel((l) => l + 1);
    if (isTypein) requestAnimationFrame(() => typedRef.current?.focus({ preventScroll: true }));
  }, [current, flipped, isMcq, isTypein, options, ruledOut, hintLevel]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement;
      if (target.closest('input, textarea, select, dialog')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (!current) return;
      // A held-down key must not flip a card and then rate or skip it, nor a press while the next card slides in.
      if (e.repeat || settling()) {
        if ([' ', 'Enter', '1', '2', '3'].includes(e.key)) e.preventDefault();
        return;
      }
      const onControl = !!target.closest('button, a');
      if (isMcq) {
        const n = Number(e.key);
        if (!flipped && n >= 1 && n <= options.length) {
          e.preventDefault();
          choose(n - 1);
        } else if (!flipped && e.key.toLowerCase() === 'h') {
          e.preventDefault();
          hint();
        } else if (flipped && chosen !== null && e.key === 'Enter' && !onControl) {
          e.preventDefault();
          answer(options[chosen] === current.card.back ? 1 : 3);
        }
        return;
      }
      // Once checked, a Type-in card is rated like the self-graded ones below.
      if (isTypein && !flipped) {
        if (e.key.toLowerCase() === 'h') {
          e.preventDefault();
          hint();
        }
        return;
      }
      if (!flipped && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        hint();
        return;
      }
      if (!flipped && (e.key === ' ' || e.key === 'Enter') && !onControl) {
        e.preventDefault();
        flip();
      } else if (flipped && (e.key === '1' || ((e.key === ' ' || e.key === 'Enter') && !onControl))) {
        e.preventDefault();
        answer(1);
      } else if (flipped && e.key === '2') {
        e.preventDefault();
        answer(2);
      } else if (flipped && e.key === '3') {
        e.preventDefault();
        answer(3);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current, flipped, flip, answer, isMcq, isTypein, options, choose, chosen, hint]);

  // Today's plan done: the same ding as a finished deck.
  useEffect(() => {
    if (finished && planned) ding();
  }, [finished, planned]);

  const backTo = deck ? `/decks/${deck.id}` : '/';
  const backLabel = deck ? deck.name : 'Today';

  if (deckId && !deck) {
    return (
      <div className="sheet">
        <div className="page">
          <EmptyState
            icon={FolderOpen}
            title="This deck isn't here anymore"
            headingLevel="h1"
            actions={
              <Link to="/decks" className="btn">
                See all decks
              </Link>
            }
          >
            It may have been deleted. Your study history is still counted in your streak.
          </EmptyState>
        </div>
      </div>
    );
  }

  const family = deckId ? deckFamilyIds(data, deckId) : null;
  const pool = data.cards.filter((c) => !family || family.has(c.deckId));

  if (liveQueue.length === 0) {
    if (pool.length === 0) {
      return (
        <div className="sheet">
          <div className="page">
            <EmptyState
              icon={FolderOpen}
              title={deck ? 'There are no cards to study in this deck' : 'You have no cards yet'}
              headingLevel="h1"
              actions={
                <Link to={deck ? backTo : '/decks'} className="btn btn-primary">
                  {deck ? 'Add cards' : 'Go to decks'}
                </Link>
              }
            >
              Studying works on cards you've written or imported. Add a few, then come back here.
            </EmptyState>
          </div>
        </div>
      );
    }
    const nextDue = pool.map(nextDueDay).sort()[0];
    const nextCount = pool.flatMap(itemsOf).filter((i) => i.srs.due === nextDue).length;
    const treeRoot = deck && treePlan && treePlan.style !== 'practice' ? rootDeck(data, deck.id) : undefined;
    const next = treeRoot && !treePlan?.paused ? tomorrowFor(data, treeRoot.id, today) : null;
    // A paced or paused plan decides what comes up, so the next-due day and "study ahead" don't apply there.
    const caughtUpLine = treePlan?.paused
      ? 'Your plan is paused, so no cards come up until you resume it.'
      : next
        ? `Nothing is left on today’s plan. Tomorrow: ${fmt(next.fresh)} new · ${fmt(next.reviews)} to refresh.`
        : `Nothing is due ${deck ? 'in this deck ' : ''}today. ${
            nextCount === 1 ? 'One card comes' : `${nextCount} cards come`
          } back ${formatRelativeDay(nextDue)}. Studying ahead still counts toward your streak.`;
    return (
      <div className="sheet">
        <div className="page">
          <EmptyState
            icon={CalendarCheck}
            title="You're caught up"
            headingLevel="h1"
            actions={
              <>
                {deck && treePlan && treePlan.style !== 'practice' ? (
                  <Link to={`/decks/${deck.id}/study?practice=1`} className="btn btn-primary">
                    <Dumbbell size={16} aria-hidden="true" />
                    Just practice
                  </Link>
                ) : (
                  <button type="button" className="btn btn-primary" onClick={() => setParams({ ahead: '1' })}>
                    Study ahead anyway
                  </button>
                )}
                <Link to={backTo} className="btn">
                  Back to {backLabel}
                </Link>
              </>
            }
          >
            {caughtUpLine}
          </EmptyState>
        </div>
      </div>
    );
  }

  if (finished) {
    const firstTryKnown = [...tally.firstTry.values()].filter(Boolean).length;
    const unique = tally.firstTry.size;
    const upcoming = pool.flatMap(itemsOf).filter((i) => i.srs.due > today);
    const nextDue = upcoming.map((i) => i.srs.due).sort()[0];
    const nextCount = nextDue ? upcoming.filter((i) => i.srs.due === nextDue).length : 0;
    const lede =
      unique === firstTryKnown
        ? `You knew all ${plural(unique, 'card')} on the first try.`
        : unique - firstTryKnown === 1
          ? `You knew ${firstTryKnown} of ${plural(unique, 'card')} on the first try, and went back over the other one until it stuck.`
          : `You knew ${firstTryKnown} of ${plural(unique, 'card')} on the first try, and went back over the other ${unique - firstTryKnown} until they stuck.`;
    const summary = (
      <>
        <p className="page-lede">{lede}</p>
        <dl className="session-facts">
          <div>
            <dt>Cards reviewed</dt>
            <dd>{unique}</dd>
          </div>
          <div>
            <dt>Answers given</dt>
            <dd>{tally.answers}</dd>
          </div>
          <div>
            <dt>Next review</dt>
            <dd className="session-next">{nextDue ? `${plural(nextCount, 'card')} ${formatRelativeDay(nextDue)}` : 'Nothing scheduled'}</dd>
          </div>
        </dl>
      </>
    );
    if (planned && deck) {
      const root = rootDeck(data, deck.id) ?? deck;
      const tomorrow = tomorrowFor(data, root.id, today);
      return (
        <SessionDone
          backTo={backTo}
          backLabel={backLabel}
          kicker="Session"
          deckName={deck.name}
          cardKey={sessionKey}
          pills={
            <>
              <p className="session-pill session-exp">+{cheers.earned} EXP</p>
              <p className="session-pill">{plural(unique, 'card')}</p>
            </>
          }
          actions={
            <>
              <Link to={`/decks/${deck.id}/study?practice=1`} className="btn">
                Practice more (won’t change your plan)
              </Link>
              <Link to={backTo} className="btn btn-primary btn-lg">
                Back to the deck
              </Link>
            </>
          }
        >
          <p className="page-lede">{lede}</p>
          <dl className="session-facts session-facts-plan">
            <div>
              <dt>Today’s plan</dt>
              <dd>Done</dd>
            </div>
            <div>
              <dt>Tomorrow</dt>
              <dd>
                {fmt(tomorrow.fresh)} new · {fmt(tomorrow.reviews)} to refresh
              </dd>
            </div>
          </dl>
        </SessionDone>
      );
    }
    return (
      <SessionDone
        backTo={backTo}
        backLabel={backLabel}
        kicker="Session"
        deckName={deck?.name ?? 'All decks'}
        cardKey={sessionKey}
        pills={
          <>
            <p className="session-pill session-exp">+{cheers.earned} EXP</p>
            <p className="session-pill">{plural(unique, 'card')}</p>
          </>
        }
        actions={
          <>
            {deck && (
              <Link to={`/decks/${deck.id}/quiz`} className="btn">
                <ListChecks size={16} aria-hidden="true" />
                Test yourself with a quiz
              </Link>
            )}
            <button type="button" className="btn btn-primary btn-lg" onClick={() => restart(true)}>
              <RotateCcw size={16} aria-hidden="true" />
              Continue studying
            </button>
          </>
        }
      >
        {summary}
      </SessionDone>
    );
  }

  if (!current) return null;

  const remaining = liveQueue.length - position;
  // The plan's pill: new, coming back this session, and old ones to refresh.
  const waiting = [...new Set(liveQueue.slice(position))].map((key) => itemsByKey.get(key)).filter((i): i is Item => !!i);
  const tryAgain = waiting.filter((i) => tally.firstTry.has(i.key)).length;
  const fresh = waiting.filter((i) => !tally.firstTry.has(i.key) && i.srs.reps === 0).length;
  const refresh = waiting.length - tryAgain - fresh;
  const plannedLeft = (
    <>
      <span className="pill-new">{fmt(fresh)} new</span> · <span className="pill-again">{fmt(tryAgain)} to try again</span> ·{' '}
      <strong>{fmt(refresh)} to refresh</strong>
    </>
  );
  const cardPlan = planFor(data, current.card.deckId);
  const hints =
    practice
      ? ['Next card', 'Seen again soon', 'Seen again soon']
      : isPaced(cardPlan)
        ? [`Earns the point. Back ${describeInterval(nextIntervalUnder(cardPlan, current.srs, today))}`, 'Back in a few minutes', 'Back in a moment']
        : [
            `Earns the point. Next review ${describeInterval(nextIntervalDays(current.srs))}`,
            'Comes back in 5 minutes',
            isTypein ? 'Comes back right after this' : 'Comes back after a few cards',
          ];
  const cardDeck = deck ?? data.decks.find((d) => d.id === current.card.deckId);
  const { question, answer: answerText, extra } = faces(current.card, current.variant);
  const occlusion = typeOf(current.card) === 'occlusion' ? current.card.occlusion : undefined;
  const spoken = (t: string) => plainText(t) || 'Image card';
  const type = typeOf(current.card);
  const hintSource =
    type === 'cloze' ? plainText(clozeAnswer(current.card.front, Number(current.variant.slice(1)) || 1)) : plainText(answerText);
  const canHint = !flipped && type !== 'occlusion' && (isMcq ? options.length - 1 - ruledOut.size > 1 : hintLevel < 2);
  const mcqRight = chosen !== null && options[chosen] === current.card.back;
  const tip = tutorialLine(current.card, current.variant, flipped || chosen !== null || typedResult !== null);
  const typedSpoken =
    typedResult &&
    [
      `You typed: ${typedResult.typed.map((w) => w.text).join(' ') || 'nothing'}`,
      typedResult.typed.some((w) => !w.right) && `Wrong: ${typedResult.typed.filter((w) => !w.right).map((w) => w.text).join(' ')}`,
      typedResult.answer.some((p) => p.missed) && `Missed: ${typedResult.answer.filter((p) => p.missed).map((p) => p.text).join(' ')}`,
    ]
      .filter(Boolean)
      .join('. ');

  // Type-in suggests a grade from the check by marking that button, but the learner picks.
  const ratings = (suggest: Grade) => (
    <div className="study-answers" role="group" aria-label="How did you do?">
      <button type="button" className={`answer-btn${suggest === 1 ? ' is-good' : ''}`} onClick={() => answer(1)}>
        <span className="answer-label">
          Understood well <kbd>1</kbd>
        </span>
        <span className="answer-hint">{hints[0]}</span>
      </button>
      <button type="button" className="answer-btn" onClick={() => answer(2)}>
        <span className="answer-label">
          Almost <kbd>2</kbd>
        </span>
        <span className="answer-hint">{hints[1]}</span>
      </button>
      <button type="button" className={`answer-btn${suggest === 3 ? ' is-good' : ''}`} onClick={() => answer(3)}>
        <span className="answer-label">
          Didn't understand <kbd>3</kbd>
        </span>
        <span className="answer-hint">{hints[2]}</span>
      </button>
    </div>
  );

  return (
    <div className="study" key={sessionKey}>
      <SessionBar
        backTo={backTo}
        backLabel={`End session, back to ${backLabel}`}
        title={deck?.name ?? 'All decks'}
        progress={{ value: position, max: liveQueue.length, label: 'Session progress' }}
        left={
          practice ? (
            <>
              <strong className="pill-mode">Practice</strong> {plural(remaining, 'card')} · won’t change your plan
            </>
          ) : planned ? (
            plannedLeft
          ) : (
          <>
            {plural(remaining, 'card')} left
            {tally.firstTry.size > 0 && (
              <span className="serious-only">
                {', '}
                {Math.round(([...tally.firstTry.values()].filter(Boolean).length / tally.firstTry.size) * 100)}% right first try
              </span>
            )}
          </>
          )
        }
        earned={cheers.earned}
        gain={cheers.gain}
        notes={{ open: notesOpen, hasNote: currentNote.trim() !== '', onToggle: () => setNotesOpen(!notesOpen) }}
      />

      {tip && (
        <div className="capi-tip">
          <Capybara size={72} className="capi-tip-pet" />
          <p className="capi-tip-text" aria-live="polite">
            <span className="visually-hidden">Capi says: </span>
            {tip}
          </p>
        </div>
      )}

      <div className="sticky-host">
        <div className="study-stage" ref={stageRef} tabIndex={-1} aria-label="Flashcard">
          <p className="visually-hidden" aria-live="polite">
            {flipped
              ? `Answer: ${spoken(answerText)}${extra ? `. ${plainText(extra)}` : ''}${typedSpoken ? `. ${typedSpoken}.` : ''}`
              : `Card ${position + 1} of ${liveQueue.length}. ${spoken(question)}`}
          </p>
          <div key={position} className={`index-card${flipped ? ' is-flipped' : ''}${occlusion ? ' has-image' : ''}${position > 0 ? ' is-next' : ''}`}>
            <div className="index-card-inner">
              <section className="index-face index-front" aria-hidden={flipped}>
                <header className="index-meta">
                  <span>{cardDeck?.name}</span>
                  <span>
                    {typeOf(current.card) !== 'basic' && `${TYPE_LABEL[typeOf(current.card)]}, `}
                    {current.srs.reps === 0 ? 'new' : 'review'}
                  </span>
                </header>
                <div className="index-text">
                  {question && <RichText text={question} as="div" />}
                  {occlusion && <OcclusionView occlusion={occlusion} active={current.variant} />}
                  {hintLevel > 0 && !isMcq && (
                    <p className="index-hint">
                      <span className="visually-hidden">Hint: </span>
                      {hintFor(hintSource, hintLevel)}
                    </p>
                  )}
                </div>
              </section>
              <section className="index-face index-back" aria-hidden={!flipped}>
                <header className="index-meta">
                  <RichText className="index-prompt" text={occlusion ? cardDeck?.name ?? '' : question} />
                </header>
                <div className="index-text index-answer">
                  {typedResult?.answer.some((p) => p.missed) ? (
                    <div>{typedResult.answer.map((p, i) => (p.missed ? <u key={i}>{p.text}</u> : <Fragment key={i}>{p.text}</Fragment>))}</div>
                  ) : (
                    answerText && <RichText text={answerText} as="div" />
                  )}
                  {occlusion && <OcclusionView occlusion={occlusion} active={current.variant} revealed />}
                  {extra && <RichText text={extra} as="div" className="index-extra" />}
                  {typedResult && (
                    <p className="index-extra typein-typed">
                      You typed:{' '}
                      {typedResult.typed.length
                        ? typedResult.typed.map((w, i) => (
                            <Fragment key={i}>
                              {i > 0 && ' '}
                              <span className={w.right ? 'is-right' : 'is-wrong'}>{w.text}</span>
                            </Fragment>
                          ))
                        : 'Nothing typed'}
                    </p>
                  )}
                </div>
              </section>
            </div>
          </div>
        </div>

        <div className="study-controls" ref={answerRef} tabIndex={-1}>
          {isMcq && (
            <ol className="mcq-options" aria-label="Choose the answer">
              {options.map((o, i) => {
                const isRight = o === current.card.back;
                const state =
                  chosen === null ? (ruledOut.has(i) ? ' is-out' : '') : isRight ? ' is-answer' : i === chosen ? ' is-wrong' : ' is-dim';
                return (
                  <li key={i}>
                    <button type="button" className={`mcq-option${state}`} onClick={() => choose(i)} disabled={ruledOut.has(i) || (chosen !== null && !isRight && i !== chosen)}>
                      <span className="mcq-key" aria-hidden="true">
                        {i + 1}
                      </span>
                      <RichText text={o} className="mcq-text" />
                      {chosen !== null && isRight && (
                        <span className="mcq-mark">
                          <Check size={15} aria-hidden="true" /> {i === chosen ? 'Your answer' : 'Right answer'}
                        </span>
                      )}
                      {chosen !== null && !isRight && i === chosen && (
                        <span className="mcq-mark">
                          <X size={15} aria-hidden="true" /> Your answer
                        </span>
                      )}
                      {ruledOut.has(i) && chosen === null && <span className="mcq-mark">Ruled out</span>}
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
          {isMcq ? (
            chosen !== null && (
              <div className="mcq-foot">
                <p className={`mcq-result ${mcqRight ? 'is-right' : 'is-wrong'}`} role="status">
                  {mcqRight ? 'Right!' : 'Not this one. It comes back later this session.'}
                </p>
                <button type="button" className="btn btn-primary mcq-next" onClick={() => answer(mcqRight ? 1 : 3)}>
                  Next card <kbd>Enter</kbd>
                </button>
              </div>
            )
          ) : isTypein ? (
            typedResult ? (
              <div className="typein-rate">
                <p className={`mcq-result typein-result ${typedResult.correct ? 'is-right' : 'is-wrong'}`} role="status">
                  {typedResult.correct ? 'Right!' : 'Not quite. Rate how close you were.'}
                </p>
                {ratings(typedResult.correct ? 1 : 3)}
              </div>
            ) : (
              <form
                className="field"
                onSubmit={(e) => {
                  e.preventDefault();
                  checkTyped();
                }}
              >
                <div className="typein-note">
                  <div className="typein-bar" aria-hidden="true">
                    Your answer
                  </div>
                  <label htmlFor="typein-answer" className="visually-hidden">
                    Your answer
                  </label>
                  <textarea
                    ref={typedRef}
                    id="typein-answer"
                    className="typein-paper"
                    rows={2}
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                      // Enter checks rather than starting a new line; one held down from the previous card must not check this one blank.
                      e.preventDefault();
                      if (!e.repeat) checkTyped();
                    }}
                    autoComplete="off"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                </div>
                <button type="submit" className="btn btn-lg study-reveal">
                  Check <kbd>Enter</kbd>
                </button>
                <p className="field-hint study-legend">
                  Then rate it: <kbd>1</kbd> Understood well, <kbd>2</kbd> Almost, <kbd>3</kbd> Didn't understand
                </p>
              </form>
            )
          ) : !flipped ? (
            <>
              <button type="button" className="btn btn-lg study-reveal" onClick={flip}>
                Show answer <kbd>Space</kbd>
              </button>
              <p className="field-hint study-legend">
                Then rate it: <kbd>1</kbd> Understood well, <kbd>2</kbd> Almost, <kbd>3</kbd> Didn't understand
              </p>
            </>
          ) : (
            ratings(1)
          )}
          {(canHint || (!flipped && type !== 'occlusion')) && (
            <div className="hint-row">
              <button type="button" className="btn btn-quiet btn-sm hint-btn" onClick={hint} disabled={!canHint}>
                <Lightbulb size={14} aria-hidden="true" />
                {isMcq ? 'Rule out a wrong answer' : hintLevel === 0 ? 'Show a hint' : 'Show more'} {!isTypein && <kbd>H</kbd>}
              </button>
            </div>
          )}
        </div>

        <StickyNotes cardId={current.card.id} scope={deckId ?? 'all'} open={notesOpen} onOpenChange={setNotesOpen} />
      </div>
    </div>
  );
}
