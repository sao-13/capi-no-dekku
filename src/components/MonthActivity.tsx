import './MonthActivity.css';
import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { addDays, formatLongDate, formatShortDate, parseDay, plural } from '../lib/dates';
import { HEAT_LEVELS, activityMonth, heatLevel, type DayActivity } from '../lib/stats';
import type { DayKey } from '../lib/types';

function describeDay(day: DayKey, activity?: DayActivity): string {
  if (!activity) return `${formatLongDate(day)}: no studying`;
  return `${formatLongDate(day)}: ${plural(activity.count, 'card')}, ${activity.correct} right`;
}

interface Props {
  activity: Map<DayKey, DayActivity>;
  /** The learner's first day (see `activityStart`); null before they make anything. */
  start: DayKey | null;
  today: DayKey;
  titleId: string;
  /** Shown under the facts, such as a link to the full history. */
  footer?: ReactNode;
}

/**
 * A retro window holding one month of days, seven to a row, read left to right from the day the
 * learner began. Hover or arrow keys read a day out; the grid is one tab stop.
 */
export function MonthActivity({ activity, start, today, titleId, footer }: Props) {
  const liveId = useId();
  const { month, days } = useMemo(() => activityMonth(start ?? today, today), [start, today]);
  const first = days[0];
  const last = days[days.length - 1];
  const dayNumber = days.indexOf(today) + 1;

  const [active, setActive] = useState<DayKey | null>(null);
  const [cursor, setCursor] = useState<DayKey>(today);
  const [usingKeys, setUsingKeys] = useState(false);

  const totals = useMemo(() => {
    let studied = 0;
    let cards = 0;
    for (const day of days) {
      const a = activity.get(day);
      if (a) {
        studied += 1;
        cards += a.count;
      }
    }
    return { studied, cards };
  }, [activity, days]);

  function onKeyDown(e: KeyboardEvent) {
    const moves: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    let next: DayKey | null = null;
    if (e.key in moves) next = addDays(cursor, moves[e.key]);
    else if (e.key === 'Home') next = first;
    else if (e.key === 'End') next = today;
    if (!next) return;
    e.preventDefault();
    if (next < first) next = first;
    if (next > today) next = today;
    setCursor(next);
    setActive(next);
    setUsingKeys(true);
  }

  const readDay = active ?? today;

  return (
    <div className="act-window">
      <div className="act-bar">
        <h2 id={titleId} className="act-bar-title">
          Activity<span>Month {month}</span>
        </h2>
      </div>

      <div className="act-body">
        <div
          className="act-grid"
          role="group"
          tabIndex={0}
          aria-label={`Study activity for month ${month}, ${formatLongDate(first)} to ${formatLongDate(last)}: ${plural(totals.studied, 'day')} studied, ${plural(totals.cards, 'card')} in all. Use the arrow keys to read each day.`}
          aria-describedby={liveId}
          onKeyDown={onKeyDown}
          onFocus={() => setActive(cursor)}
          onBlur={() => {
            setActive(null);
            setUsingKeys(false);
          }}
          onMouseLeave={() => !usingKeys && setActive(null)}
        >
          {days.map((day) => {
            const date = parseDay(day).getDate();
            if (day > today) {
              return (
                <span key={day} className="act-cell is-ahead" aria-hidden="true">
                  {date}
                </span>
              );
            }
            const level = heatLevel(activity.get(day)?.count ?? 0);
            return (
              <span
                key={day}
                className={`act-cell level-${level}${day === today ? ' is-today' : ''}${active === day ? ' is-active' : ''}`}
                onMouseEnter={() => {
                  setUsingKeys(false);
                  setActive(day);
                }}
                aria-hidden="true"
              >
                {date}
              </span>
            );
          })}
        </div>

        <div className="act-side">
          <p className="act-range">
            {formatShortDate(first)} – {formatShortDate(last)}
          </p>
          <dl className="act-facts">
            <div>
              <dt>Day</dt>
              <dd>
                {dayNumber} <small>of {days.length}</small>
              </dd>
            </div>
            <div>
              <dt>Days studied</dt>
              <dd>{totals.studied}</dd>
            </div>
            <div>
              <dt>Cards</dt>
              <dd>{totals.cards}</dd>
            </div>
          </dl>
          <p className="act-readout" aria-hidden="true">
            {describeDay(readDay, activity.get(readDay))}
          </p>
          <p id={liveId} className="visually-hidden" aria-live="polite">
            {usingKeys && active ? describeDay(active, activity.get(active)) : ''}
          </p>
          <ul className="act-legend" aria-label="Shade key, cards a day">
            <li aria-hidden="true">Cards a day</li>
            {HEAT_LEVELS.map((level, i) => (
              <li key={level.short}>
                <span className={`act-swatch level-${i}`} aria-hidden="true" />
                {level.short}
              </li>
            ))}
          </ul>
          {footer}
        </div>
      </div>
    </div>
  );
}
