import { useId, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { FlowWindow, type FlowWindowHandle } from './FlowWindow';
import { ImportForm, type PlanRequest } from './ImportDialog';
import { AllAtOnceStep, capiPick, ChooseStep, ExamStep, PaceStep, StepHead, StudyPlanStep, fmt } from './PlanSteps';
import { todayKey } from '../lib/dates';
import { PLAN_DEFAULTS } from '../lib/plan';
import { ding } from '../lib/sound';
import { createDeck, useData } from '../lib/store';
import type { DayKey, PlanStyle, StudyPlan } from '../lib/types';

type Step = 'name' | 'import' | 'choose' | 'steady' | 'exam' | 'custom' | 'all';

const SIZE: Record<Step, 'narrow' | 'medium' | 'wide' | 'plan'> = {
  name: 'narrow',
  import: 'narrow',
  choose: 'wide',
  steady: 'medium',
  exam: 'medium',
  custom: 'plan',
  all: 'medium',
};

const NAME_MAX = 80;
const DESCRIPTION_MAX = 240;
/** Just practicing asks "All N at once?" from this many cards. */
const BIG_PRACTICE = 50;

const customStart = (pace: number): StudyPlan => ({ style: 'custom', newPerDay: pace, retention: PLAN_DEFAULTS.retention });

/**
 * My decks: "New deck" and "Import" as one window. A new deck, a text import into a new deck, or an Anki deck,
 * goes on to pick a study plan; JSON backups and imports into a deck that exists don't ask.
 */
interface FlowProps {
  /** 'new' asks for the name first; 'named' (Home's Create a deck box) starts at the plans with `name`; 'import' starts with the import form. */
  kind: 'new' | 'named' | 'import';
  opener: HTMLElement | null;
  onClose: () => void;
  name?: string;
  /** Where focus goes on Cancel or Back from the first step, if not the opener. */
  returnFocus?: HTMLElement | null;
  /** Called once the deck is made, before the deck page opens. */
  onCreated?: () => void;
}

export function DeckFlow({ open, ...props }: FlowProps & { open: boolean }) {
  return open ? <Flow {...props} /> : null;
}

function Flow({ kind, opener, onClose, name: startName = '', returnFocus, onCreated }: FlowProps) {
  const data = useData();
  const navigate = useNavigate();
  const id = useId();
  const today = todayKey();
  const win = useRef<FlowWindowHandle>(null);
  const first: Step = kind === 'new' ? 'name' : kind === 'named' ? 'choose' : 'import';
  const [step, setStep] = useState<Step>(first);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [name, setName] = useState(startName);
  const [description, setDescription] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [style, setStyle] = useState<PlanStyle>('steady');
  const [pace, setPace] = useState(PLAN_DEFAULTS.newPerDay);
  const [examDate, setExamDate] = useState<DayKey | null>(null);
  const [custom, setCustom] = useState<StudyPlan>(() => customStart(PLAN_DEFAULTS.newPerDay));
  const [request, setRequest] = useState<PlanRequest | null>(null);
  const pickedFor = useRef<number | null>(null);
  const customEdited = useRef(false);

  const go = (next: Step, dir: 1 | -1 = 1) => {
    setDirection(dir);
    setStep(next);
  };
  const close = () => win.current?.close();
  const count = request ? request.count : null;
  const deckName = request ? request.deckName : name.trim();
  const submitLabel = request ? `Import ${fmt(request.count)} cards` : 'Create deck';

  function finish(plan: StudyPlan) {
    if (request) {
      request.finish(plan);
      return;
    }
    const deck = createDeck({ name, description, plan });
    ding();
    onCreated?.();
    onClose();
    navigate(`/decks/${deck.id}`, { replace: kind !== 'named' });
  }

  function submitName(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setNameError('Give the deck a name so you can find it later.');
      document.getElementById(`${id}-name`)?.focus();
      return;
    }
    go('choose');
  }

  function letsGo() {
    if (style === 'practice') {
      if (count !== null && count >= BIG_PRACTICE) go('all');
      else finish({ style: 'practice', newPerDay: PLAN_DEFAULTS.newPerDay });
      return;
    }
    // Custom starts from the Steady learning settings, until its numbers are changed.
    if (style === 'custom' && !customEdited.current) setCustom(customStart(pace));
    go(style === 'steady' ? 'steady' : style === 'exam' ? 'exam' : 'custom');
  }

  const heading = `${id}-${step}`;
  return (
    <FlowWindow
      ref={win}
      open
      opener={opener}
      returnFocus={returnFocus}
      step={step}
      direction={direction}
      scrimCloses={step === first}
      labelledBy={heading}
      size={SIZE[step]}
      onClose={onClose}
    >
      {step === 'name' && (
        <form className="flow-step" onSubmit={submitName} noValidate>
          <StepHead id={heading} title="New deck" />
          <div className="field">
            <label className="field-label" htmlFor={`${id}-name`}>
              Name
            </label>
            <input
              id={`${id}-name`}
              className="input"
              value={name}
              maxLength={NAME_MAX}
              autoComplete="off"
              data-autofocus
              placeholder="For example, Organic chemistry: reactions"
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? `${id}-name-error` : undefined}
              onChange={(e) => {
                setName(e.target.value);
                setNameError(null);
              }}
            />
            {nameError && (
              <p id={`${id}-name-error`} className="field-error">
                {nameError}
              </p>
            )}
          </div>
          <div className="field">
            <label className="field-label" htmlFor={`${id}-description`}>
              What it covers <span className="muted">(optional)</span>
            </label>
            <textarea
              id={`${id}-description`}
              className="textarea"
              rows={3}
              value={description}
              maxLength={DESCRIPTION_MAX}
              placeholder="Which course, chapter or exam it's for"
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <div className="flow-actions">
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary">
              Next
            </button>
          </div>
        </form>
      )}

      {kind === 'import' && (
        // Kept mounted under the later steps, so Back finds the file and choices as they were.
        <div className="flow-step" hidden={step !== 'import'}>
          <StepHead id={`${id}-import`} title="Import cards" />
          <ImportForm
            onClose={close}
            onDone={onClose}
            onNext={(req) => {
              setRequest(req);
              if (pickedFor.current !== req.count) {
                pickedFor.current = req.count;
                setStyle(capiPick(req.count));
              }
              go('choose');
            }}
          />
        </div>
      )}

      {step === 'choose' && (
        <ChooseStep
          headingId={heading}
          deckName={deckName}
          style={style}
          onStyle={setStyle}
          count={count}
          pace={pace}
          today={today}
          onBack={() => (first === 'choose' ? close() : go(first, -1))}
          onNext={letsGo}
        />
      )}

      {step === 'steady' && (
        <PaceStep
          headingId={heading}
          count={count}
          pace={pace}
          onPace={setPace}
          today={today}
          onBack={() => go('choose', -1)}
          onSubmit={() => finish({ style: 'steady', newPerDay: pace })}
          submitLabel={submitLabel}
        />
      )}

      {step === 'exam' && (
        <ExamStep
          headingId={heading}
          count={count}
          examDate={examDate}
          onDate={setExamDate}
          today={today}
          onBack={() => go('choose', -1)}
          onSubmit={() => examDate && finish({ style: 'exam', newPerDay: PLAN_DEFAULTS.newPerDay, examDate })}
          submitLabel={submitLabel}
        />
      )}

      {step === 'custom' && (
        <StudyPlanStep
          headingId={heading}
          deckName={deckName}
          plan={custom}
          onPlan={(p) => {
            customEdited.current = true;
            setCustom(p);
          }}
          data={data}
          rootId={null}
          today={today}
          onBack={() => go('choose', -1)}
          onSave={() => finish(custom)}
        />
      )}

      {step === 'all' && count !== null && (
        <AllAtOnceStep
          headingId={heading}
          count={count}
          onSwitch={() => {
            setStyle('steady');
            go('steady');
          }}
          // They just said no to a few a day, so Card studio's 50-card offer doesn't ask again.
          onImport={() => finish({ style: 'practice', newPerDay: PLAN_DEFAULTS.newPerDay, offered50: true })}
        />
      )}
    </FlowWindow>
  );
}
