/** A few choices side by side. Picking one applies it at once. */
export function Segmented<T extends string>({ label, name, options, value, onChange }: {
  label: string;
  /** Unique on the page. */
  name: string;
  options: readonly (readonly [value: T, label: string])[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="hz-segmented">
      {options.map(([id, text]) => <button key={id} id={`${name}-${id}`} type="button" aria-pressed={value === id} onClick={() => { if (value !== id) onChange(id); }}>{text}</button>)}
    </div>
  );
}
