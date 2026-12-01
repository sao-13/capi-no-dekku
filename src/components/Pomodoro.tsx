import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, Ref } from 'react';
import { createPortal } from 'react-dom';
import { Coffee, Pause, Play, Timer, X } from 'lucide-react';
import {
  BREAK_DONE,
  chime,
  FOCUS_DONE,
  finishTimer,
  formatClock,
  pauseTimer,
  resumeTimer,
  startTimer,
  stopTimer,
  useTimer,
  type Phase,
} from '../lib/pomodoro';
import { useSettings } from '../lib/settings';
import { setTimerTitle } from '../lib/documentTitle';
import { ding } from '../lib/sound';
import { PomoClock } from './PomoClock';
import { DoneCard } from './DoneCard';
import './Pomodoro.css';

const LAST_KEY = 'margin:pomodoro:last';
const SLIDER_MAX = 60;
const MAX_MINUTES = 180;
const DEFAULTS: Record<Phase, number> = { focus: 25, break: 5 };

function lastMinutes(phase: Phase): number {
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_KEY) ?? '{}') as Partial<Record<Phase, number>>;
    const m = saved[phase];
    return typeof m === 'number' && m >= 0 && m <= MAX_MINUTES ? m : DEFAULTS[phase];
  } catch {
    return DEFAULTS[phase];
  }
}

function rememberMinutes(phase: Phase, minutes: number) {
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_KEY) ?? '{}');
    localStorage.setItem(LAST_KEY, JSON.stringify({ ...saved, [phase]: minutes }));
  } catch {
    // Not remembered, but the timer still starts.
  }
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const clampMinutes = (m: number) => Math.max(0, Math.min(MAX_MINUTES, Math.round(m) || 0));

/** Where the timer should fly in from when it starts (the Start button's position). */
let launchFrom: DOMRect | null = null;

/** Open the timer window, popping out of `from` (the Home tomato). */
export const openTimerPanel = (from?: Element | null) =>
  window.dispatchEvent(new CustomEvent<DOMRect | null>('capi:open-timer', { detail: from?.getBoundingClientRect() ?? null }));

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

/** The timer window, opened by `openTimerPanel` (the Home tomato). The running timer floats over the page (see FloatingTimer). */
export function Pomodoro() {
  const timer = useTimer();
  const { noFluff } = useSettings();
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [focusMin, setFocusMin] = useState(() => lastMinutes('focus'));
  const [breakMin, setBreakMin] = useState(() => lastMinutes('break'));
  const [shown, setShown] = useState<Phase>('focus');
  const [ringing, setRinging] = useState(false);
  const windowRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  /** Where focus goes back to when the window closes (the tomato, usually). */
  const returnRef = useRef<HTMLElement | null>(null);
  const startRef = useRef<HTMLButtonElement>(null);
  const firstRef = useRef<HTMLInputElement>(null);
  const origin = useRef<DOMRect | null>(null);
  const ringTimer = useRef(0);

  const popOut = !noFluff && !reducedMotion();

  const openWindow = useCallback((from: DOMRect | null) => {
    returnRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    origin.current = from;
    setClosing(false);
    setOpen(true);
  }, []);

  const close = useCallback(() => {
    const win = windowRef.current;
    const from = origin.current;
    if (!win || !from || !popOut) {
      setOpen(false);
      returnRef.current?.focus();
      return;
    }
    setClosing(true);
    const to = win.getBoundingClientRect();
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    scrimRef.current?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: 'ease', fill: 'forwards' });
    const anim = win.animate(
      [{ transform: 'none', opacity: 1 }, { transform: `translate(${dx}px, ${dy}px) scale(0.1)`, opacity: 0 }],
      { duration: 240, easing: 'cubic-bezier(0.5, 0, 0.75, 0)', fill: 'forwards' },
    );
    anim.onfinish = () => {
      setOpen(false);
      setClosing(false);
      returnRef.current?.focus();
    };
  }, [popOut]);

  useEffect(() => {
    const onOpen = (e: Event) => {
      openWindow((e as CustomEvent<DOMRect | null>).detail);
    };
    window.addEventListener('capi:open-timer', onOpen);
    return () => window.removeEventListener('capi:open-timer', onOpen);
  }, [openWindow]);

  // Pop out of the tomato: grow from its spot with a small overshoot.
  useLayoutEffect(() => {
    if (!open) return;
    firstRef.current?.focus({ preventScroll: true });
    const win = windowRef.current;
    const from = origin.current;
    if (!win || !from || !popOut) return;
    const to = win.getBoundingClientRect();
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    scrimRef.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: 'ease' });
    win.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) scale(0.08)`, opacity: 0, offset: 0 },
        { opacity: 1, offset: 0.35 },
        { transform: 'translate(0, 0) scale(1.03)', opacity: 1, offset: 0.78 },
        { transform: 'none', opacity: 1, offset: 1 },
      ],
      { duration: 520, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
  }, [open, popOut]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'Tab' && windowRef.current) {
        const items = [...windowRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, close]);

  useEffect(() => () => window.clearTimeout(ringTimer.current), []);

  function begin(phase: Phase) {
    const m = clampMinutes(phase === 'focus' ? focusMin : breakMin);
    if (m < 1) return;
    launchFrom = startRef.current?.getBoundingClientRect() ?? null;
    rememberMinutes('focus', clampMinutes(focusMin) || lastMinutes('focus'));
    rememberMinutes('break', clampMinutes(breakMin));
    startTimer(m, phase);
    setOpen(false);
    setClosing(false);
    returnRef.current?.focus();
  }

  function ring() {
    ding();
    setRinging(false);
    window.clearTimeout(ringTimer.current);
    requestAnimationFrame(() => {
      setRinging(true);
      ringTimer.current = window.setTimeout(() => setRinging(false), 560);
    });
  }

  const active = timer.status === 'running' || timer.status === 'paused';
  const clockMinutes = shown === 'focus' ? focusMin : breakMin;

  const row = (phase: Phase, label: string, value: number, set: (m: number) => void, ref?: Ref<HTMLInputElement>) => {
    const id = `${titleId}-${phase}`;
    return (
      <div className="pomo-row">
        <label className="pomo-row-label" htmlFor={`${id}-range`}>
          {label}
        </label>
        <div className="pomo-slider">
          <span className="pomo-end" aria-hidden="true">
            0
          </span>
          <input
            ref={ref}
            id={`${id}-range`}
            type="range"
            min={0}
            max={SLIDER_MAX}
            step={1}
            value={Math.min(SLIDER_MAX, value)}
            style={{ '--fill': `${(Math.min(SLIDER_MAX, value) / SLIDER_MAX) * 100}%` } as CSSProperties}
            aria-valuetext={`${value} minutes`}
            onChange={(e) => {
              set(Number(e.target.value));
              setShown(phase);
            }}
          />
          <span className="pomo-end" aria-hidden="true">
            {SLIDER_MAX}
          </span>
        </div>
        <label className="pomo-custom">
          <span>Or type your own</span>
          <input
            className="input"
            type="number"
            inputMode="numeric"
            min={0}
            max={MAX_MINUTES}
            value={value}
            onChange={(e) => {
              set(clampMinutes(Number(e.target.value)));
              setShown(phase);
            }}
            onKeyDown={(e) => e.key === 'Enter' && begin(phase)}
          />
          <span>min</span>
        </label>
      </div>
    );
  };

  return (
    <>
      {open &&
        createPortal(
          <div className="pomo-layer">
            <div ref={scrimRef} className="pomo-scrim" onClick={closing ? undefined : close} aria-hidden="true" />
            <div ref={windowRef} className="pomo-window" role="dialog" aria-modal="true" aria-labelledby={titleId}>
              <div className="pomo-bar">
                <h2 id={titleId} className="pomo-bar-title">
                  Timer <span lang="ja">タイマー</span>
                </h2>
                <button type="button" className="pomo-bar-close" onClick={close} aria-label="Close the timer">
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
              <div className="pomo-body">
                <div className="pomo-controls">
                  {row('focus', 'How long do you want to study?', focusMin, setFocusMin, firstRef)}
                  {row('break', 'Quick break!', breakMin, setBreakMin)}
                  <div className="pomo-actions">
                    <button ref={startRef} type="button" className="btn btn-primary" disabled={clampMinutes(focusMin) < 1} onClick={() => begin('focus')}>
                      {active ? 'Restart' : 'Start'} focusing
                    </button>
                    <button type="button" className="btn" disabled={clampMinutes(breakMin) < 1} onClick={() => begin('break')}>
                      Start a break
                    </button>
                  </div>
                </div>
                <div className="pomo-clock-wrap">
                  <button type="button" className="pomo-clock-btn" onClick={ring} aria-label="Ring the alarm clock">
                    <PomoClock minutes={clockMinutes} ringing={ringing} />
                  </button>
                  <span className="pomo-clock-note">lock in!!</span>
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

/** Render once, in the layout: the timer that floats over the page. */
export function TimerHost() {
  const timer = useTimer();
  return timer.status === 'idle' ? null : createPortal(<FloatingTimer />, document.body);
}

function FloatingTimer() {
  const timer = useTimer();
  const { noFluff } = useSettings();
  const [now, setNow] = useState(() => Date.now());
  const innerRef = useRef<HTMLDivElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const wasRunning = useRef(timer.status === 'running');

  // Tick while running, and finish at zero.
  useEffect(() => {
    if (timer.status !== 'running') return;
    const tick = () => {
      const t = Date.now();
      setNow(t);
      if (t >= timer.endAt) {
        finishTimer();
        chime();
      }
    };
    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [timer]);

  // Fly in from the Start button to the top of the screen.
  useLayoutEffect(() => {
    const el = innerRef.current;
    const from = launchFrom;
    launchFrom = null;
    if (!el || !from || reducedMotion()) return;
    const to = el.getBoundingClientRect();
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    el.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) scale(0.7)`, opacity: 0.3 },
        { transform: 'none', opacity: 1 },
      ],
      { duration: 600, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
    // Only on mount and on (re)start.
  }, [timer.status === 'running' && timer.endAt]);

  // Title countdown, and focus the message when the timer finishes.
  const remaining =
    timer.status === 'running' ? timer.endAt - now : timer.status === 'paused' ? timer.remainingMs : 0;
  useEffect(() => {
    const base = 'Capi’s Deck';
    if (timer.status === 'running' || timer.status === 'paused') {
      setTimerTitle(`${formatClock(remaining)} ${timer.phase === 'focus' ? 'focus' : 'break'} – ${base}`);
    } else if (timer.status === 'done') {
      setTimerTitle(`${timer.phase === 'focus' ? 'Time for a break' : 'Break’s over'} – ${base}`);
    }
    return () => {
      setTimerTitle(null);
    };
  }, [timer, remaining]);

  useEffect(() => {
    if (timer.status === 'done') {
      const t = window.setTimeout(() => primaryRef.current?.focus(), wasRunning.current ? 650 : 0);
      wasRunning.current = false;
      const onKey = (e: KeyboardEvent) => e.key === 'Escape' && stopTimer();
      document.addEventListener('keydown', onKey);
      return () => {
        window.clearTimeout(t);
        document.removeEventListener('keydown', onKey);
      };
    }
    wasRunning.current = true;
  }, [timer.status]);

  if (timer.status === 'idle') return null;

  const done = timer.status === 'done';
  const ending = timer.status === 'running' && remaining <= 60_000;
  const progress = timer.status === 'done' ? 1 : 1 - remaining / timer.durationMs;
  const msg = !done
    ? null
    : noFluff
      ? timer.phase === 'focus'
        ? { title: 'Focus session complete.', line: 'Take a short break before the next one.', lang: undefined }
        : { title: 'Break over.', line: 'Ready for the next focus session.', lang: undefined }
      : (timer.phase === 'focus' ? FOCUS_DONE : BREAK_DONE)[timer.messageIndex % (timer.phase === 'focus' ? FOCUS_DONE : BREAK_DONE).length];

  // One positioner element for every state, so finishing glides it from the top to the middle.
  return (
    <>
      {done ? <div className="pomo-backdrop" onClick={stopTimer} aria-hidden="true" /> : null}
      <div className={`pomo-float${done ? ' is-center' : ''}`}>
        {done && msg ? (
          <div
            ref={innerRef}
            className={`pomo-done${noFluff ? '' : ' has-card'}`}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="pomo-done-title"
            aria-describedby="pomo-done-line"
          >
            {noFluff ? (
              <>
                <span className="pomo-done-icon" aria-hidden="true">
                  {timer.phase === 'focus' ? <Coffee size={22} /> : <Timer size={22} />}
                </span>
                <h2 id="pomo-done-title" className="pomo-done-title" lang={msg.lang}>
                  {msg.title}
                </h2>
                <p id="pomo-done-line" className="pomo-done-line">
                  {msg.line}
                </p>
              </>
            ) : (
              <DoneCard
                title={msg.title}
                lang={msg.lang}
                line={msg.line}
                seal={timer.phase === 'focus' ? '休' : '始'}
                titleId="pomo-done-title"
                lineId="pomo-done-line"
                cheer={false}
              />
            )}
            <div className="btn-row pomo-done-actions">
              {timer.phase === 'focus' ? (
                <>
                  {lastMinutes('break') > 0 ? (
                    <button ref={primaryRef} type="button" className="btn btn-primary" onClick={() => startTimer(lastMinutes('break'), 'break')}>
                      Take a {lastMinutes('break')}-minute break
                    </button>
                  ) : null}
                  <button
                    ref={lastMinutes('break') > 0 ? undefined : primaryRef}
                    type="button"
                    className={lastMinutes('break') > 0 ? 'btn' : 'btn btn-primary'}
                    onClick={() => startTimer(lastMinutes('focus') || DEFAULTS.focus, 'focus')}
                  >
                    Another {lastMinutes('focus') || DEFAULTS.focus} minutes
                  </button>
                </>
              ) : (
                <button ref={primaryRef} type="button" className="btn btn-primary" onClick={() => startTimer(lastMinutes('focus') || DEFAULTS.focus, 'focus')}>
                  Focus for {lastMinutes('focus') || DEFAULTS.focus} minutes
                </button>
              )}
              <button type="button" className="btn btn-quiet" onClick={stopTimer}>
                Close
              </button>
            </div>
          </div>
        ) : timer.status === 'running' || timer.status === 'paused' ? (
          <div
            ref={innerRef}
            className={`pomo-pill${ending ? ' is-ending' : ''}${timer.status === 'paused' ? ' is-paused' : ''}${timer.phase === 'break' ? ' is-break' : ''}`}
            role="timer"
            aria-label={`${timer.phase === 'focus' ? 'Focus' : 'Break'} timer, ${formatClock(remaining)} left${timer.status === 'paused' ? ', paused' : ''}`}
          >
            <span className="pomo-pill-progress" style={{ transform: `scaleX(${Math.min(1, Math.max(0, progress))})` }} aria-hidden="true" />
            {timer.phase === 'focus' ? <Timer size={16} aria-hidden="true" /> : <Coffee size={16} aria-hidden="true" />}
            <span className="pomo-pill-label" aria-hidden="true">
              {timer.status === 'paused' ? 'Paused' : timer.phase === 'focus' ? 'Focus' : 'Break'}
            </span>
            <span className="pomo-pill-time" aria-hidden="true">
              {formatClock(remaining)}
            </span>
            {timer.status === 'running' ? (
              <button type="button" className="pomo-pill-btn" onClick={pauseTimer} aria-label="Pause timer" title="Pause">
                <Pause size={14} aria-hidden="true" />
              </button>
            ) : (
              <button type="button" className="pomo-pill-btn" onClick={resumeTimer} aria-label="Resume timer" title="Resume">
                <Play size={14} aria-hidden="true" />
              </button>
            )}
            <button type="button" className="pomo-pill-btn" onClick={stopTimer} aria-label="Stop timer" title="Stop">
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        ) : null}
      </div>
    </>
  );
}
