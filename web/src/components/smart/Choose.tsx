import { useState } from 'react';
import { Dialog } from '../ui/Dialog';

type Choice = { value: string; label: string };
export function Choose({
  title,
  value,
  choices,
  onChange,
}: {
  title: string;
  value: string;
  choices: Choice[];
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const filtered = choices.filter((c) => c.label.toLowerCase().includes(query.toLowerCase()));
  return (
    <>
      <button
        className="assign"
        aria-haspopup="dialog"
        aria-label={title}
        onClick={() => {
          setQuery('');
          setOpen(true);
        }}
      >
        <span>{choices.find((c) => c.value === value)?.label ?? 'Missing · reassign'}</span> <span>›</span>
      </button>
      {open && (
        <Dialog title={title} className="smart-picker" onClose={() => setOpen(false)}>
          <input
            aria-label="Search choices"
            type="search"
            placeholder="Search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="room-list">
            {filtered.map((c) => (
              <button
                key={c.value}
                aria-pressed={value === c.value}
                onClick={() => {
                  onChange(c.value);
                  setOpen(false);
                }}
              >
                {c.label}
              </button>
            ))}
          </div>
          {!filtered.length && <p>No matches</p>}
        </Dialog>
      )}
    </>
  );
}
