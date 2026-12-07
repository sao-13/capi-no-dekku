import type { MouseEvent, ReactNode } from 'react';
import { examPassed, finishDay, formatPlanDay, minutesFor, PLAN_NAME, type TreeToday } from '../lib/plan';
import { ding } from '../lib/sound';
import { setDeckPlan } from '../lib/store';
import { plural } from '../lib/dates';
import type { Deck, DayKey } from '../lib/types';
import { fmt } from './PlanSteps';
import './PlanPanel.css';

/** "Your plan · Steady learning": one row of facts (today's share, the time, when every card is met), then the deck's buttons. */
export function PlanPanel({
  deck,
  today,
  t,
  cards,
  onChange,
  onPassed,
  actions,
}: {
  deck: Deck;
  today: DayKey;
  t: TreeToday;
  /** Cards in the deck and its sub decks. */
  cards: number;
  onChange: (e: MouseEvent<HTMLButtonElement>) => void;
  /** Resume on an exam plan whose day has gone by: ask again what happens next. */
  onPassed: () => void;
  actions: ReactNode;
}) {
  const plan = deck.plan!;
  const finish = finishDay(today, t.newLeft, t.newPerDay);
  function resume() {
    if (examPassed(plan, today)) return onPassed();
    setDeckPlan(deck.id, { ...plan, paused: undefined });
    ding();
  }
  return (
    <section className="plan-panel" aria-labelledby="plan-panel-title">
      <div className="plan-panel-bar">
        <h2 id="plan-panel-title" className="plan-panel-title">
          Your plan · {PLAN_NAME[plan.style]}
        </h2>
        <button type="button" className="plan-panel-change" onClick={onChange}>
          Change plan
        </button>
      </div>
      <div className="plan-panel-body">
      {plan.paused ? (
        <div className="plan-panel-facts plan-panel-paused">
          <p>Plan paused</p>
          <button type="button" className="btn btn-sm" onClick={resume}>
            Resume
          </button>
        </div>
      ) : plan.style === 'practice' ? (
        <ul className="plan-panel-facts">
          <li>
            Today: <strong>all {plural(cards, 'card')}</strong>
          </li>
        </ul>
      ) : (
        <ul className="plan-panel-facts">
          <li>
            Today:{' '}
            <strong>
              {t.catchUp
                ? `${fmt(t.newCount)} new · ${fmt(t.reviewCount)} of ${fmt(t.catchUp.waiting)} · catching up`
                : `${fmt(t.newCount)} new · ${fmt(t.reviewCount)} to refresh`}
            </strong>
          </li>
          {t.dayLoad > 0 && (
            <li>
              About <strong>{minutesFor(t.dayLoad)} min</strong> a day
            </li>
          )}
          {plan.style === 'exam' && plan.examDate ? (
            <li>
              Exam on <strong>{formatPlanDay(plan.examDate, today)}</strong>
            </li>
          ) : (
            finish && (
              <li>
                Every card met by <strong>{formatPlanDay(finish, today)}</strong>
              </li>
            )
          )}
        </ul>
      )}
        <div className="btn-row plan-panel-actions">{actions}</div>
      </div>
    </section>
  );
}
