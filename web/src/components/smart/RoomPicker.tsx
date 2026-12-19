import { useState } from 'react';
import { Dialog } from '../ui/Dialog';
import { controls, type Area } from './model';

export function RoomPicker({
  names,
  room,
  matches,
  select,
  close,
}: {
  names: string[];
  room: number;
  matches: (Area | undefined)[];
  select: (i: number) => void;
  close: () => void;
}) {
  const [search, setSearch] = useState('');
  const results = names
    .map((name, i) => ({ name, i }))
    .filter(({ name }) => name.toLowerCase().includes(search.toLowerCase()));
  return (
    <Dialog title="Choose a room" onClose={close} className="smart-picker">
      <input
        type="search"
        aria-label="Find a room"
        placeholder="Find a room"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <div className="room-list">
        {results.map(({ name, i }) => (
          <button
            key={i}
            aria-pressed={i === room}
            onClick={() => {
              select(i);
              close();
            }}
          >
            {name}
            <small>{controls(matches[i]).filter((d) => d.state === 'on').length} on</small>
          </button>
        ))}
      </div>
      {!results.length && <p>No rooms match your search.</p>}
    </Dialog>
  );
}
