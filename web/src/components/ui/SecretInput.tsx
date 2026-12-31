import { useId, useState } from 'react';

/** A password or key that can be replaced but never read back. */
export function SecretInput({ label, saved, value, onChange, onRemove, help, required = false }: {
  label: string;
  /** The server has one, which stays when this is left empty. */
  saved: boolean;
  value: string;
  onChange: (value: string) => void;
  /** Leave out when the service cannot do without one. */
  onRemove?: () => void;
  help?: string;
  required?: boolean;
}) {
  const id = useId();
  const [removed, setRemoved] = useState(false);
  return (
    <div className="hz-field">
      <label htmlFor={id}>{label}</label>
      <div className="flex gap-2">
        <input id={id} type="password" autoComplete="new-password" className="hz-input min-w-0 flex-1" required={required && !saved} value={value} aria-describedby={`${id}-help`} onChange={(event) => { setRemoved(false); onChange(event.target.value); }} />
        {saved && onRemove && !(removed && !value) && <button type="button" className="hz-button hz-button--ghost text-negative" aria-label={`Remove the saved ${label.toLowerCase()}`} onClick={(event) => { setRemoved(true); onRemove(); event.currentTarget.dispatchEvent(new Event('input', { bubbles: true })); }}>Remove</button>}
      </div>
      <span id={`${id}-help`}>{removed && saved && !value ? 'Will be removed when you save. ' : saved ? 'Saved. Leave blank to keep it. ' : ''}{help}</span>
    </div>
  );
}
