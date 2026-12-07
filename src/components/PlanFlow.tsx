import { useId, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { FlowWindow, type FlowWindowHandle } from './FlowWindow';
import { DatePicker } from './DatePicker';
import { PaceControl, StepHead, StudyPlanStep, StyleControl, SurenessControl } from './PlanSteps';
import { todayKey } from '../lib/dates';
import { formatPlanDay, PACES, PLAN_DEFAULTS, recallOf } from '../lib/plan';
import { ding } from '../lib/sound';
import { setDeckPlan, useData } from '../lib/store';
import type { Deck, PlanStyle, StudyPlan } from '../lib/types';

type Step = 'change' | 'advanced' | 'passed';

/** Switching plans keeps the other numbers, so switching back finds them again. */
function withStyle(plan: StudyPlan, style: PlanStyle, today: string): StudyPlan {
  const next: StudyPlan = { ...plan, style };
  if (style === 'steady' && !PACES.some((p) => p.value === next.newPerDay)) next.newPerDay = PLAN_DEFAULTS.newPerDay;
  if (style === 'exam' && next.examDate && next.examDate <= today) delete next.examDate;
  if (style === 'custom' && next.retention === undefined) next.retention = recallOf(plan);
  return next;
}

/** "Change your plan" (and "Pick a plan"), its Advanced settings, and "Your test day has passed". */
export function PlanFlow({
  deck,
  mode,
  opener,
  onClose,
}: {
  deck: Deck;
  mode: 'change' | 'passed';
  opener: HTMLElement | null;
  onClose: () => void;
}) {
  const data = useData();
  const id = useId();
  const today = todayKey();
  const win = useRef<FlowWindowHandle>(null);
  const first: Step = mode;
  const [step, setStep] = useState<Step>(first);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [draft, setDraft] = useState<StudyPlan>(() => deck.plan ?? { style: 'steady', newPerDay: PLAN_DEFAULTS.newPerDay });
  const go = (next: Step, dir: 1 | -1) => {
    setDirection(dir);
    setStep(next);
  };
  const close = () => win.current?.close();

  function save(plan: StudyPlan) {
    setDeckPlan(deck.id, plan);
    ding();
    close();
  }

  function after(plan: StudyPlan) {
    setDeckPlan(deck.id, { ...plan, examPassedSeen: true });
    ding();
    close();
  }

  const heading = `${id}-${step}`;
  const canSave = draft.style !== 'exam' || (!!draft.examDate && draft.examDate > today);
  const passedPlan = deck.plan ?? draft;

  return (
    <FlowWindow
      ref={win}
      open
      opener={opener}
      step={step}
      direction={direction}
      scrimCloses={step === first}
      labelledBy={heading}
      size={step === 'advanced' ? 'plan' : 'medium'}
      onClose={onClose}
    >
      {step === 'change' && (
        <form
          className="flow-step"
          onSubmit={(e) => {
            e.preventDefault();
            if (canSave) save(draft);
          }}
        >
          <StepHead id={heading} kicker={deck.name} title="Change your plan" />
          <StyleControl value={draft.style} onChange={(s) => setDraft(withStyle(draft, s, today))} />
          {draft.style === 'steady' && <PaceControl value={draft.newPerDay} onChange={(n) => setDraft({ ...draft, newPerDay: n })} />}
          {draft.style === 'exam' && (
            <DatePicker
              label="When’s your exam?"
              value={draft.examDate && draft.examDate > today ? draft.examDate : null}
              onChange={(d) => setDraft({ ...draft, examDate: d, examPassedSeen: undefined })}
              after={today}
            />
          )}
          {draft.style !== 'practice' && <SurenessControl plan={draft} onChange={setDraft} />}
          {draft.style !== 'practice' && (
            <button type="button" className="plan-advanced" onClick={() => go('advanced', 1)}>
              Advanced settings
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          )}
          <div className="flow-actions">
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={!canSave}>
              Save
            </button>
          </div>
        </form>
      )}

      {step === 'advanced' && (
        <StudyPlanStep
          headingId={heading}
          deckName={deck.name}
          plan={draft}
          onPlan={setDraft}
          data={data}
          rootId={deck.id}
          today={today}
          onBack={() => go('change', -1)}
          onSave={() => save(draft)}
        />
      )}

      {step === 'passed' && (
        <div className="flow-step">
          <StepHead
            id={heading}
            kicker={`Exam prep · ${passedPlan.examDate ? formatPlanDay(passedPlan.examDate, today) : ''}`}
            title="Your test day has passed"
          />
          <p>What should happen to these cards now?</p>
          <div className="plan-passed-actions">
            <button
              type="button"
              className="btn btn-primary btn-lg"
              onClick={() => after({ ...passedPlan, style: 'steady', paused: undefined, newPerDay: PACES.some((p) => p.value === passedPlan.newPerDay) ? passedPlan.newPerDay : PLAN_DEFAULTS.newPerDay })}
            >
              Switch to Steady learning
            </button>
            <button type="button" className="btn btn-lg" onClick={() => after({ ...passedPlan, style: 'practice', paused: undefined })}>
              Switch to Just practicing
            </button>
            <button type="button" className="btn btn-lg" onClick={() => after({ ...passedPlan, paused: true })}>
              Pause the plan
            </button>
          </div>
        </div>
      )}
    </FlowWindow>
  );
}
