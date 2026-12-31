const COLORS = ['#f38ba8', '#89b4fa', '#a6e3a1', '#f9e2af', '#f5c2e7', '#fab387', '#94e2d5', '#cba6f7'];
const NAMES = ['Red', 'Blue', 'Green', 'Yellow', 'Pink', 'Orange', 'Teal', 'Purple'];

export const FIRST_COLOR = COLORS[0];

export function ColorChoice({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  return (
    <div role="group" aria-label="Color" className="hz-field">
      <span>Color</span>
      <div className="flex flex-wrap gap-2">
        {COLORS.map((color, i) => (
          <button key={color} type="button" aria-label={NAMES[i]} aria-pressed={value === color} onClick={() => onChange(color)} className="size-11 rounded-full aria-pressed:ring-2 aria-pressed:ring-ink aria-pressed:ring-offset-2 aria-pressed:ring-offset-panel" style={{ backgroundColor: color }} />
        ))}
      </div>
    </div>
  );
}
