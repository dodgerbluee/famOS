import { moveStart, moveStartTime, type EventTimes } from './eventTimes';

export function EventTimeFields({ times, onChange }: { times: EventTimes; onChange: (times: EventTimes) => void }) {
  return (
    <>
      <label className="flex min-h-11 items-center gap-3 text-sm text-ink">
        <input type="checkbox" className="size-5" checked={times.allDay} onChange={(event) => onChange({ ...times, allDay: event.target.checked })} />All day
      </label>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(8.5rem,1fr))] gap-3">
        <label className="hz-field">Start date
          <input type="date" className="hz-input" value={times.startDate} onChange={(event) => onChange(moveStart(times, event.target.value))} />
        </label>
        {!times.allDay && <label className="hz-field">Start time
          <input type="time" className="hz-input" value={times.startTime} onChange={(event) => onChange(moveStartTime(times, event.target.value))} />
        </label>}
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(8.5rem,1fr))] gap-3">
        <label className="hz-field">End date
          <input type="date" className="hz-input" min={times.startDate} value={times.endDate} onChange={(event) => onChange({ ...times, endDate: event.target.value })} />
        </label>
        {!times.allDay && <label className="hz-field">End time
          <input type="time" className="hz-input" value={times.endTime} onChange={(event) => onChange({ ...times, endTime: event.target.value })} />
        </label>}
      </div>
    </>
  );
}
