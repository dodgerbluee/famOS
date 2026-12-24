import { useState } from 'react';
import type { useChecklist } from './useChecklist';

import type { usePlans } from './usePlans';
import { Icon } from './Magic';

export function Timeline({ plans, full = false }: { plans: ReturnType<typeof usePlans>; full?: boolean }) {
  const { entries, notice } = plans;
  if (notice) return <p className="notice">{notice}</p>;
  return (
    <div className="timeline">
      {entries.slice(0, full ? entries.length : 3).map(({ title, time, detail }, i) => (
        <div className="event" key={i}>
          <time>{time}</time>
          <i />
          <div title={title}>
            {title}
            {full && detail && <p>{detail}</p>}
          </div>
        </div>
      ))}
    </div>
  );
}

export function Checklist({
  tasks,
  full = false,
}: {
  tasks: ReturnType<typeof useChecklist>;
  full?: boolean;
}) {
  const [value, setValue] = useState('');
  const { list, busy, loading, failed, save, refetch } = tasks;
  return (
    <>
      <div className="chores">
        {loading && <p className="notice">Loading checklist…</p>}
        {failed && (
          <button onClick={refetch} role="alert">
            Couldn’t sync. Retry
          </button>
        )}
        {list.slice(0, full ? list.length : 3).map(({ id, title, done }) => (
          <button
            key={id}
            disabled={busy}
            className="chore"
            role="checkbox"
            aria-checked={done}
            onClick={() => void save({ id, done: !done })}
          >
            <i>{done && <Icon id="check" size={16} />}</i>
            <span>{title}</span>
          </button>
        ))}
      </div>
      {full && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (value.trim() && (await save({ title: value.trim() }))) setValue('');
          }}
        >
          <input
            value={value}
            disabled={busy}
            maxLength={70}
            onChange={(e) => setValue(e.target.value)}
            placeholder="Add a family task"
            aria-label="Family task"
          />
          <button type="submit" disabled={busy || !value.trim()} aria-label="Add task">
            <Icon id="plus" />
          </button>
        </form>
      )}
    </>
  );
}
