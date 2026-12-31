import { useEffect, useState } from 'react';
import { SettingRow } from '../ui/SettingRow';

/** What is being typed, by name. A display change draws the page again, and must not lose it. */
const typing = new Map<string, string>();

/** One line of text that is saved on Enter or when someone moves on. Escape puts it back. */
export function SettingText({ label, about, name, saved, placeholder, required = false, maxLength, className = 'w-full sm:w-64', onSave }: {
  label: string;
  about?: string;
  /** Unique on the page. */
  name: string;
  saved: string;
  placeholder?: string;
  /** Left empty, it goes back to what it was. */
  required?: boolean;
  maxLength?: number;
  className?: string;
  onSave: (value: string) => void;
}) {
  const [typed, setTyped] = useState(() => typing.get(name) ?? null);
  useEffect(() => {
    if (typed === null) return;
    typing.set(name, typed);
    return () => { typing.delete(name); };
  }, [name, typed]);
  const finish = () => {
    const next = typed?.trim();
    setTyped(null);
    if (next === undefined || next === saved || (required && !next)) return;
    onSave(next);
  };
  return (
    <SettingRow title={label} about={about}>
      <div className={className}>
        <input
          id={name} aria-label={label} className="hz-input" autoComplete="off" placeholder={placeholder} maxLength={maxLength} value={typed ?? saved}
          onChange={(event) => setTyped(event.target.value)}
          onBlur={finish}
          onKeyDown={(event) => { if (event.key === 'Enter') finish(); if (event.key === 'Escape') setTyped(null); }}
        />
      </div>
    </SettingRow>
  );
}
