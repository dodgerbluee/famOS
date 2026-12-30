export type CountdownView = 'list' | 'grid';

const views = [
  { value: 'list', label: 'List view', icon: <path d="M4 6h2m3 0h11M4 12h2m3 0h11M4 18h2m3 0h11" /> },
  { value: 'grid', label: 'Photo card view', icon: <path d="M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z" /> },
] as const;

export function CountdownViewToggle({ view, onChange }: { view: CountdownView; onChange: (view: CountdownView) => void }) {
  return (
    <div role="group" aria-label="Countdown layout" className="flex gap-0.5 rounded-control border border-border-subtle bg-panel p-0.5">
      {views.map(({ value, label, icon }) => (
        <button
          key={value}
          type="button"
          aria-label={label}
          title={label}
          aria-pressed={view === value}
          onClick={() => onChange(value)}
          className="grid size-11 place-items-center rounded-lg text-ink-muted hover:bg-panel-hover aria-pressed:bg-brand/20 aria-pressed:text-brand-soft"
        >
          <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{icon}</svg>
        </button>
      ))}
    </div>
  );
}
