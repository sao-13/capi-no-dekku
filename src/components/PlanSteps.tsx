import { useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { CAPI_EXAM, CAPI_PLAN_PICK } from '../content/messages';
import { addDays, daysBetween } from '../lib/dates';
import {
  examNewPerDay,
  finishDay,
  formatPlanDay,
  formatSteps,
  LIMITS,
  LONGEST_GAPS,
  minutesFor,
  PACES,
  parseSteps,
  PLAN_CHIPS,
  PLAN_DEFAULTS,
  PLAN_NAME,
  PLAN_STYLES,
  PLAN_TEXT,
  recallOf,
  stubbornActionOf,
  SURENESS,
  tunePlan,
  type TuneResult,
} from '../lib/plan';
import type { AppData, DayKey, PlanStyle, StudyPlan } from '../lib/types';
import { Capybara } from './Capybara';
import { DatePicker } from './DatePicker';
import './PlanSteps.css';

export const fmt = (n: number) => n.toLocaleString('en-US');

/** The step's heading: FlowWindow moves focus to it when the step changes. */
export function StepHead({ id, kicker, title }: { id: string; kicker?: ReactNode; title: ReactNode }) {
  return (
    <div className="flow-head">
      {kicker && <p className="flow-kicker">{kicker}</p>}
      <h2 id={id} className="flow-title" tabIndex={-1} data-flow-heading>
        {title}
      </h2>
    </div>
  );
}

/** Capi beside a speech bubble. No fluff hides the sprite (.capybara) and keeps the line. */
export function CapiLine({ children }: { children: ReactNode }) {
  return (
    <div className="plan-capi">
      <Capybara size={48} className="plan-capi-pet" />
      <p className="plan-capi-text">
        <span className="visually-hidden">Capi says: </span>
        {children}
      </p>
    </div>
  );
}

/** "Capi’s plan for you": a small window with a note-bar title. */
export function PlanBox({ lines }: { lines: ReactNode[] }) {
  const id = useId();
  return (
    <section className="plan-box" aria-labelledby={id}>
      <p id={id} className="plan-box-bar">
        Capi’s plan for you
      </p>
      <ul className="plan-box-lines" aria-live="polite">
        {lines.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
    </section>
  );
}

export function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
  wide,
}: {
  label: string;
  value: T | null;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  wide?: boolean;
}) {
  const id = useId();
  return (
    <div className="field">
      <span className="field-label plan-q" id={id}>
        {label}
      </span>
      <div className={`segmented plan-segmented${wide ? ' is-wide' : ''}`} role="group" aria-labelledby={id}>
        {options.map((o) => (
          <button key={String(o.value)} type="button" className="segmented-option" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export const PaceControl = ({ value, onChange }: { value: number; onChange: (n: number) => void }) => (
  <Segmented label="How many new cards a day?" value={PACES.some((p) => p.value === value) ? value : null} options={PACES} onChange={onChange} />
);

/* Capi's pick for an import */

export const capiPick = (count: number): PlanStyle => (count >= 50 ? 'steady' : 'practice');
export function capiPickLine(count: number): ReactNode {
  const line = count >= 200 ? CAPI_PLAN_PICK.big : count >= 50 ? CAPI_PLAN_PICK.steady : CAPI_PLAN_PICK.practice;
  // The count and the plan's name in bold, as on the canvas.
  return line
    .replace('{n}', fmt(count))
    .split(/(\S+ cards|Steady learning|Just practicing)/)
    .map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part));
}

/* Step: how do you want to study it? */

function choosePreview(style: PlanStyle, count: number | null, pace: number, today: DayKey): string {
  switch (style) {
    case 'steady': {
      const finish = count ? finishDay(today, count, pace) : null;
      return `Your first week: ${pace} new cards a day (about ${minutesFor(pace)} minutes). From day 2, a few old ones come back to refresh.${
        finish ? ` You’ll have met every card by ${formatPlanDay(finish, today)}.` : ''
      }`;
    }
    case 'practice':
      return count
        ? `Your first week: open the deck any time and go through all ${fmt(count)} cards. Nothing is saved for later.`
        : 'Your first week: open the deck any time and go through every card. Nothing is saved for later.';
    case 'exam':
      return 'Your first week: pick the test date on the next screen, and Capi works out how many new cards you need each day.';
    case 'custom':
      return 'Your first week: you’ll set the numbers on the next screen. Everything starts from the Steady learning settings.';
  }
}

export function ChooseStep({
  headingId,
  deckName,
  style,
  onStyle,
  count,
  pace,
  today,
  onBack,
  onNext,
}: {
  headingId: string;
  deckName: string;
  style: PlanStyle;
  onStyle: (s: PlanStyle) => void;
  /** Cards in an import; null for a deck made by hand. */
  count: number | null;
  pace: number;
  today: DayKey;
  onBack: () => void;
  onNext: () => void;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  function onKey(e: KeyboardEvent, index: number) {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (index + step + PLAN_STYLES.length) % PLAN_STYLES.length;
    onStyle(PLAN_STYLES[next]);
    refs.current[next]?.focus();
  }
  return (
    <form
      className="flow-step"
      onSubmit={(e) => {
        e.preventDefault();
        onNext();
      }}
    >
      <StepHead id={headingId} title={`How do you want to study “${deckName}”?`} />
      <div className="plan-tiles" role="radiogroup" aria-labelledby={headingId}>
        {PLAN_STYLES.map((s, i) => (
          <button
            key={s}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={style === s}
            tabIndex={style === s ? 0 : -1}
            className="plan-tile"
            onClick={() => onStyle(s)}
            onKeyDown={(e) => onKey(e, i)}
          >
            <span className="plan-tile-name">{PLAN_NAME[s]}</span>
            <span className="plan-tile-for">Best for:</span>
            <span className="plan-chips">
              {PLAN_CHIPS[s].map((c) => (
                <span key={c} className="plan-chip">
                  {c}
                </span>
              ))}
            </span>
            <span className="plan-tile-text">{PLAN_TEXT[s]}</span>
          </button>
        ))}
      </div>
      <p className="plan-preview" aria-live="polite">
        {choosePreview(style, count, pace, today)}
      </p>
      {count !== null && <CapiLine>{capiPickLine(count)}</CapiLine>}
      <div className="flow-actions">
        <button type="button" className="btn" onClick={onBack}>
          Back
        </button>
        <button type="submit" className="btn btn-primary">
          Let’s go
        </button>
      </div>
    </form>
  );
}

/* Step: Steady learning, how many a day */

export function steadyLines(pace: number, count: number | null, today: DayKey): ReactNode[] {
  const finish = count ? finishDay(today, count, pace) : null;
  return [
    <>
      <strong>{pace} new cards a day</strong>, about {minutesFor(pace)} minutes
    </>,
    ...(finish
      ? [
          <>
            You’ll have met every card by <strong>{formatPlanDay(finish, today)}</strong>
          </>,
        ]
      : []),
    'Old cards come back right before you’d forget them',
  ];
}

export function PaceStep({
  headingId,
  count,
  pace,
  onPace,
  today,
  onBack,
  onSubmit,
  submitLabel,
}: {
  headingId: string;
  count: number | null;
  pace: number;
  onPace: (n: number) => void;
  today: DayKey;
  onBack: () => void;
  onSubmit: () => void;
  submitLabel: string;
}) {
  return (
    <form
      className="flow-step"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <StepHead id={headingId} kicker={count !== null ? `Steady learning · ${fmt(count)} cards` : 'Steady learning'} title="How many new cards a day?" />
      <div className="segmented plan-segmented" role="group" aria-labelledby={headingId}>
        {PACES.map((p) => (
          <button key={p.value} type="button" className="segmented-option" aria-pressed={pace === p.value} onClick={() => onPace(p.value)}>
            {p.label}
          </button>
        ))}
      </div>
      <PlanBox lines={steadyLines(pace, count, today)} />
      <div className="flow-actions">
        <button type="button" className="btn" onClick={onBack}>
          Back
        </button>
        <button type="submit" className="btn btn-primary">
          {submitLabel}
        </button>
      </div>
    </form>
  );
}

/* Step: Exam prep */

const SOON = 'Less than a week to go: every card comes in now';

export function examLines(examDate: DayKey | null, count: number | null, today: DayKey): ReactNode[] {
  const soon = !!examDate && daysBetween(today, examDate) < 8;
  if (count === null) return ['Add your cards and Capi works out how many a day', soon ? SOON : 'You’ll have seen every card a week before the test'];
  if (!examDate) return ['Pick the date and Capi works out how many a day'];
  const perDay = Math.min(count, examNewPerDay(count, today, examDate));
  const head = (
    <>
      <strong>{fmt(perDay)} new cards a day</strong>, about {minutesFor(perDay)} minutes
    </>
  );
  if (soon) return [head, SOON];
  return [
    head,
    <>
      You’ll have seen every card by <strong>{formatPlanDay(addDays(examDate, -7), today)}</strong>
    </>,
    'The last week is only for going over things',
  ];
}

export function ExamStep({
  headingId,
  count,
  examDate,
  onDate,
  today,
  onBack,
  onSubmit,
  submitLabel,
}: {
  headingId: string;
  count: number | null;
  examDate: DayKey | null;
  onDate: (d: DayKey) => void;
  today: DayKey;
  onBack: () => void;
  onSubmit: () => void;
  submitLabel: string;
}) {
  return (
    <form
      className="flow-step"
      onSubmit={(e) => {
        e.preventDefault();
        if (examDate) onSubmit();
      }}
    >
      <StepHead id={headingId} title="Exam prep" />
      <DatePicker label="When’s your exam?" value={examDate} onChange={onDate} after={today} />
      <PlanBox lines={examLines(examDate, count, today)} />
      {count !== null && <CapiLine>{CAPI_EXAM}</CapiLine>}
      <div className="flow-actions">
        <button type="button" className="btn" onClick={onBack}>
          Back
        </button>
        <button type="submit" className="btn btn-primary" disabled={!examDate}>
          {submitLabel}
        </button>
      </div>
    </form>
  );
}

/* Step: Just practicing, a big import */

export function AllAtOnceStep({ headingId, count, onSwitch, onImport }: { headingId: string; count: number; onSwitch: () => void; onImport: () => void }) {
  return (
    <div className="flow-step">
      <StepHead id={headingId} kicker="Just practicing" title={`All ${fmt(count)} at once?`} />
      <p>Just practicing has no schedule, so all {fmt(count)} cards are there from day one.</p>
      <div className="flow-actions">
        <button type="button" className="btn" onClick={onSwitch}>
          Switch to Steady learning
        </button>
        <button type="button" className="btn btn-primary" onClick={onImport}>
          Import all {fmt(count)}
        </button>
      </div>
    </div>
  );
}

/* The Study plan window: every number */

const clampInt = (v: string, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(Number(v)) || 0));

function tuneLine(result: TuneResult): string {
  if (result.kind === 'needs') return `Capi needs about ${result.more} more answers first.`;
  const pct = Math.round(result.rate * 100);
  if (result.direction === 'longer') return `You remembered ${pct}%. Cards now come back a little later.`;
  if (result.direction === 'shorter') return `You remembered ${pct}%. Cards now come back a little sooner.`;
  return `You remembered ${pct}%, right on target.`;
}

/** Custom, and Advanced settings. Editing a number makes the plan Custom, the only plan that keeps every number. */
export function StudyPlanStep({
  headingId,
  deckName,
  plan,
  onPlan,
  data,
  rootId,
  today,
  onBack,
  onSave,
}: {
  headingId: string;
  deckName: string;
  plan: StudyPlan;
  onPlan: (p: StudyPlan) => void;
  data: AppData;
  /** The deck whose answers "Tune to my answers" reads; none yet for a new deck. */
  rootId: string | null;
  today: DayKey;
  onBack: () => void;
  onSave: () => void;
}) {
  const id = useId();
  const [stepsText, setStepsText] = useState(() => formatSteps(plan.learningSteps ?? PLAN_DEFAULTS.learningSteps));
  const [stepsError, setStepsError] = useState<string | null>(null);
  const [tuned, setTuned] = useState<string | null>(null);
  const recall = Math.round(recallOf(plan) * 100);
  // Opened from Change your plan, the plan keeps its style: Exam prep keeps its pacing, Steady its pace.
  const set = (patch: Partial<StudyPlan>) => onPlan({ ...plan, ...patch });

  function save() {
    const steps = parseSteps(stepsText);
    if (!steps) {
      setStepsError('Write minutes like 5m, or 1m 10m.');
      document.getElementById(`${id}-steps`)?.focus();
      return;
    }
    onSave();
  }

  return (
    <form
      className="plan-window"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className="plan-window-bar">
        <h2 id={headingId} className="plan-window-title" tabIndex={-1} data-flow-heading>
          Study plan · {deckName}
        </h2>
        <span className="plan-window-tag">{PLAN_NAME[plan.style]}</span>
      </div>
      <div className="plan-window-body">
        <fieldset className="plan-group plan-group-sure">
          <legend>How sure do you want to be?</legend>
          <div className="plan-field">
            <label htmlFor={`${id}-recall`}>Remember target</label>
            <output htmlFor={`${id}-recall`} className="plan-range-value">
              {recall}%
            </output>
          </div>
          <input
            id={`${id}-recall`}
            type="range"
            className="plan-range"
            min={LIMITS.retention[0] * 100}
            max={LIMITS.retention[1] * 100}
            step={1}
            value={recall}
            style={{ '--fill': `${((recall - 70) / 27) * 100}%` } as CSSProperties}
            aria-valuetext={`${recall}%`}
            onChange={(e) => set({ retention: Number(e.target.value) / 100 })}
          />
        </fieldset>

        <fieldset className="plan-group">
          <legend>Each day</legend>
          {/* Exam prep works the number out from the date. */}
          {plan.style !== 'exam' && (
            <NumberField id={`${id}-new`} label="New cards a day" value={plan.newPerDay} max={LIMITS.newPerDay} onChange={(n) => set({ newPerDay: n })} />
          )}
          <NumberField
            id={`${id}-reviews`}
            label="Most reviews a day"
            value={plan.maxReviewsPerDay ?? PLAN_DEFAULTS.maxReviewsPerDay}
            max={LIMITS.maxReviewsPerDay}
            onChange={(n) => set({ maxReviewsPerDay: n })}
          />
        </fieldset>

        <fieldset className="plan-group">
          <legend>First steps and slips</legend>
          <div className="plan-field">
            <label htmlFor={`${id}-steps`}>Learning steps</label>
            <input
              id={`${id}-steps`}
              className="input plan-input"
              value={stepsText}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={stepsError ? true : undefined}
              aria-describedby={stepsError ? `${id}-steps-error` : undefined}
              onChange={(e) => {
                setStepsText(e.target.value);
                const steps = parseSteps(e.target.value);
                setStepsError(null);
                if (steps) set({ learningSteps: steps });
              }}
              onBlur={() => !parseSteps(stepsText) && setStepsError('Write minutes like 5m, or 1m 10m.')}
            />
          </div>
          {stepsError && (
            <p id={`${id}-steps-error`} className="field-error">
              {stepsError}
            </p>
          )}
          <NumberField
            id={`${id}-slip`}
            label="After a slip"
            unit="cards"
            value={plan.slipAfterCards ?? PLAN_DEFAULTS.slipAfterCards}
            max={LIMITS.slipAfterCards}
            onChange={(n) => set({ slipAfterCards: n })}
          />
        </fieldset>

        <fieldset className="plan-group">
          <legend>Stubborn cards</legend>
          <NumberField
            id={`${id}-stubborn`}
            label="Stubborn after"
            unit="slips"
            min={1}
            value={plan.stubbornAfter ?? PLAN_DEFAULTS.stubbornAfter}
            max={LIMITS.stubbornAfter}
            onChange={(n) => set({ stubbornAfter: n })}
          />
          <div className="plan-field">
            <label htmlFor={`${id}-then`}>Then</label>
            <select
              id={`${id}-then`}
              className="select plan-input"
              value={stubbornActionOf(plan)}
              onChange={(e) => set({ stubbornAction: e.target.value as 'aside' | 'mark' })}
            >
              <option value="aside">Set aside</option>
              <option value="mark">Just mark it</option>
            </select>
          </div>
        </fieldset>

        <fieldset className="plan-group">
          <legend>Fine tuning</legend>
          <div className="plan-field">
            <label htmlFor={`${id}-gap`}>Longest gap</label>
            <select
              id={`${id}-gap`}
              className="select plan-input"
              value={String(plan.maxIntervalDays ?? '')}
              onChange={(e) => set({ maxIntervalDays: e.target.value ? Number(e.target.value) : null })}
            >
              {LONGEST_GAPS.map((g) => (
                <option key={g.label} value={g.value ?? ''}>
                  {g.label}
                </option>
              ))}
            </select>
          </div>
          <div className="plan-field">
            <label htmlFor={`${id}-sides`}>Sides on different days</label>
            <select
              id={`${id}-sides`}
              className="select plan-input"
              value={(plan.sidesApart ?? true) ? 'on' : 'off'}
              onChange={(e) => set({ sidesApart: e.target.value === 'on' })}
            >
              <option value="on">On</option>
              <option value="off">Off</option>
            </select>
          </div>
        </fieldset>
      </div>
      <div className="plan-window-foot">
        <div className="plan-tune">
          <button
            type="button"
            className="btn"
            onClick={() => {
              const result = rootId ? tunePlan(data, rootId, plan, today) : ({ kind: 'needs', more: 50 } as const);
              if (result.kind === 'tuned') set({ tune: result.tune });
              setTuned(tuneLine(result));
            }}
          >
            Tune to my answers
          </button>
          <p className="plan-tune-line" role="status">
            {tuned}
          </p>
        </div>
        <div className="flow-actions">
          <button type="button" className="btn" onClick={onBack}>
            Back
          </button>
          <button type="submit" className="btn btn-primary">
            Save plan
          </button>
        </div>
      </div>
    </form>
  );
}

function NumberField({
  id,
  label,
  value,
  onChange,
  min = 0,
  max,
  unit,
}: {
  id: string;
  label: string;
  value: number;
  onChange: (n: number) => void;
  min?: number;
  max: number;
  unit?: string;
}) {
  const [text, setText] = useState(String(value));
  const shown = Number(text) === value || text === '' ? text : String(value);
  return (
    <div className="plan-field">
      <label htmlFor={id}>{label}</label>
      <span className={`plan-number${unit ? ' has-unit' : ''}`}>
        <input
          id={id}
          className="input plan-input"
          type="number"
          inputMode="numeric"
          aria-describedby={unit ? `${id}-unit` : undefined}
          min={min}
          max={max}
          value={shown}
          onChange={(e) => {
            setText(e.target.value);
            if (e.target.value !== '') onChange(clampInt(e.target.value, min, max));
          }}
          onBlur={() => setText(String(value))}
        />
        {unit && (
          <span id={`${id}-unit`} className="plan-unit">
            {unit}
          </span>
        )}
      </span>
    </div>
  );
}

/** The four plan names as a segmented control (Change your plan). */
export const StyleControl = ({ value, onChange }: { value: PlanStyle; onChange: (s: PlanStyle) => void }) => (
  <Segmented label="How do you want to study it?" value={value} options={PLAN_STYLES.map((s) => ({ value: s, label: PLAN_NAME[s] }))} onChange={onChange} wide />
);

export const SurenessControl = ({ plan, onChange }: { plan: StudyPlan; onChange: (p: StudyPlan) => void }) => {
  const recall = recallOf(plan);
  const value = SURENESS.find((s) => Math.abs(s.recall - recall) < 0.001)?.value ?? null;
  return (
    <Segmented
      label="How sure do you want to be?"
      value={value}
      options={SURENESS}
      onChange={(v) => {
        const r = SURENESS.find((s) => s.value === v)!.recall;
        onChange({ ...plan, sureness: v, retention: r });
      }}
    />
  );
};
