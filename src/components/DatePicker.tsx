import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { addDays, dayKey, formatMonthYear, parseDay } from '../lib/dates';
import { formatPickedDay } from '../lib/plan';
import { weekStart } from '../lib/stats';
import type { DayKey } from '../lib/types';
import './DatePicker.css';

const longDay = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
const longWeekday = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
const narrowWeekday = new Intl.DateTimeFormat(undefined, { weekday: 'narrow' });
// 2024-01-01 was a Monday; used only for weekday names in the reader's language.
const WEEKDAYS = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i));

const monthOf = (day: DayKey) => day.slice(0, 7);
const firstOfMonth = (day: DayKey) => `${monthOf(day)}-01`;
function shiftMonth(day: DayKey, months: number): DayKey {
  const d = parseDay(day);
  const target = new Date(d.getFullYear(), d.getMonth() + months, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(d.getDate(), last));
  return dayKey(target);
}

interface Props {
  label: string;
  value: DayKey | null;
  onChange: (day: DayKey) => void;
  /** Days up to and including this one can't be picked. */
  after: DayKey;
}

/**
 * A sunken date field that opens a month grid under it. In the grid, arrows move a day or a week,
 * PageUp/PageDown a month, Home/End the week's ends, Enter or Space picks, Escape closes.
 */
export function DatePicker({ label, value, onChange, after }: Props) {
  const id = useId();
  const first = addDays(after, 1);
  const [open, setOpen] = useState(false);
  const [focus, setFocus] = useState<DayKey>(value ?? first);
  const [month, setMonth] = useState<DayKey>(firstOfMonth(value ?? first));
  const gridRef = useRef<HTMLTableElement>(null);
  const fieldRef = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);

  function pick(day: DayKey) {
    onChange(day);
    setOpen(false);
    fieldRef.current?.focus();
  }

  function toggle() {
    if (!open) {
      moved.current = true;
      setFocus(value ?? first);
      setMonth(firstOfMonth(value ?? first));
    }
    setOpen(!open);
  }

  useEffect(() => {
    if (value) {
      setFocus(value);
      setMonth(firstOfMonth(value));
    }
  }, [value]);

  // Keyboard moves keep focus on the day they land on.
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-day="${focus}"]`)?.focus();
  }, [focus, month, open]);

  const rows = useMemo(() => {
    const start = month;
    const last = dayKey(new Date(parseDay(start).getFullYear(), parseDay(start).getMonth() + 1, 0));
    const out: DayKey[][] = [];
    let cursor = weekStart(start);
    while (cursor <= last) {
      out.push(Array.from({ length: 7 }, (_, i) => addDays(cursor, i)));
      cursor = addDays(cursor, 7);
    }
    return out;
  }, [month]);

  const pickable = (day: DayKey) => day > after;
  const canGoBack = monthOf(month) > monthOf(first);

  function moveTo(day: DayKey) {
    const target = day < first ? first : day;
    moved.current = true;
    setFocus(target);
    if (monthOf(target) !== monthOf(month)) setMonth(firstOfMonth(target));
  }

  function onKey(e: KeyboardEvent<HTMLButtonElement>, day: DayKey) {
    const weekday = (parseDay(day).getDay() + 6) % 7;
    const moves: Record<string, () => DayKey> = {
      ArrowLeft: () => addDays(day, -1),
      ArrowRight: () => addDays(day, 1),
      ArrowUp: () => addDays(day, -7),
      ArrowDown: () => addDays(day, 7),
      PageUp: () => shiftMonth(day, e.shiftKey ? -12 : -1),
      PageDown: () => shiftMonth(day, e.shiftKey ? 12 : 1),
      Home: () => addDays(day, -weekday),
      End: () => addDays(day, 6 - weekday),
    };
    const move = moves[e.key];
    if (move) {
      e.preventDefault();
      moveTo(move());
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (pickable(day)) pick(day);
    }
  }

  const quick = [
    { label: 'In 2 weeks', day: addDays(after, 14) },
    { label: 'In a month', day: shiftMonth(after, 1) },
  ];
  const focusInMonth = monthOf(focus) === monthOf(month) ? focus : pickable(month) ? month : first;

  return (
    <div
      className="date-picker"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
          fieldRef.current?.focus();
        }
      }}
    >
      <span id={`${id}-label`} className="field-label">
        {label}
      </span>
      <button
        ref={fieldRef}
        type="button"
        className="input date-field"
        aria-labelledby={`${id}-label ${id}-value`}
        aria-expanded={open}
        aria-controls={`${id}-cal`}
        onClick={toggle}
      >
        <span id={`${id}-value`} className={value ? undefined : 'date-field-empty'}>
          {value ? formatPickedDay(value) : 'Pick a date'}
        </span>
        <CalendarDays size={18} aria-hidden="true" />
      </button>
      <div id={`${id}-cal`} className="date-picker-cal" hidden={!open}>
        <div className="date-picker-head">
          <button type="button" className="icon-btn" onClick={() => setMonth(shiftMonth(month, -1))} disabled={!canGoBack} aria-label="Previous month">
            <ChevronLeft size={18} aria-hidden="true" />
          </button>
          <p className="date-picker-month" id={`${id}-month`} aria-live="polite">
            {formatMonthYear(parseDay(month))}
          </p>
          <button type="button" className="icon-btn" onClick={() => setMonth(shiftMonth(month, 1))} aria-label="Next month">
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        </div>
        <table ref={gridRef} className="date-picker-grid" aria-labelledby={`${id}-month`}>
          <thead>
            <tr>
              {WEEKDAYS.map((d) => (
                <th key={d.getDay()} scope="col">
                  <abbr title={longWeekday.format(d)}>{narrowWeekday.format(d)}</abbr>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((week) => (
              <tr key={week[0]}>
                {week.map((day) => {
                  if (monthOf(day) !== monthOf(month)) return <td key={day} />;
                  const ok = pickable(day);
                  const picked = day === value;
                  return (
                    <td key={day}>
                      <button
                        type="button"
                        data-day={day}
                        className={`date-picker-day${picked ? ' is-picked' : ''}${day === after ? ' is-today' : ''}`}
                        tabIndex={day === focusInMonth ? 0 : -1}
                        aria-pressed={picked}
                        aria-disabled={!ok || undefined}
                        aria-current={day === after ? 'date' : undefined}
                        aria-label={`${longDay.format(parseDay(day))}${ok ? '' : ', can’t be picked'}`}
                        onClick={() => ok && pick(day)}
                        onKeyDown={(e) => onKey(e, day)}
                        onFocus={() => setFocus(day)}
                      >
                        {parseDay(day).getDate()}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <div className="date-picker-quick">
          {quick.map((q) => (
            <button key={q.label} type="button" className="btn btn-sm" onClick={() => pick(q.day)}>
              {q.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
