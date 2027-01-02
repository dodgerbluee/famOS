import { firstWeekday } from '../../lib/display';
import { Select } from '../ui/Select';
import { repeatDays, repeatLabel, REPEATS, repeatsByWeek, WEEK_DAYS, type Repeat } from './repeats';

const SHORT = { SU: 'Sun', MO: 'Mon', TU: 'Tue', WE: 'Wed', TH: 'Thu', FR: 'Fri', SA: 'Sat' } as Record<string, string>;

export function RepeatFields({ value, onChange, firstDay, custom = false }: {
  value: Repeat;
  onChange: (value: Repeat) => void;
  firstDay: string;
  /** Offers to keep a rule that is not in the list. */
  custom?: boolean;
}) {
  const days = repeatDays(value, firstDay);
  const toggle = (day: string) => {
    const next = days.includes(day) ? days.filter((other) => other !== day) : [...days, day];
    if (next.length > 0) onChange({ ...value, days: WEEK_DAYS.filter((other) => next.includes(other)) });
  };
  return (
    <>
      <label className="hz-field">Repeats
        <Select value={value.repeat} onValueChange={(repeat) => onChange({ ...value, repeat, days: repeatsByWeek(repeat) ? value.days : [] })} className="w-full px-3">
          {custom && <option value="custom">As it does now</option>}
          {REPEATS.map(([repeat]) => <option key={repeat} value={repeat}>{repeatLabel(repeat, firstDay)}</option>)}
        </Select>
      </label>
      {repeatsByWeek(value.repeat) && (
        <div role="group" aria-label="On these days" className="grid grid-cols-7 gap-1">
          {WEEK_DAYS.map((_, index) => WEEK_DAYS[(index + firstWeekday()) % 7]).map((day) => (
            <button key={day} type="button" aria-pressed={days.includes(day)} onClick={() => toggle(day)} className="min-h-11 rounded-control border border-border bg-panel text-sm font-semibold text-ink-muted aria-pressed:border-brand aria-pressed:bg-brand-strong aria-pressed:text-on-brand">
              {SHORT[day]}
            </button>
          ))}
        </div>
      )}
      {value.repeat && value.repeat !== 'custom' && <label className="hz-field">Last day (optional)
        <input type="date" className="hz-input" min={firstDay} value={value.until} onChange={(event) => onChange({ ...value, until: event.target.value })} />
      </label>}
    </>
  );
}
