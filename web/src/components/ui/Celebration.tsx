import { useEffect, type CSSProperties } from 'react';

const COLORS = ['var(--color-positive)', 'var(--color-warning)', 'var(--color-highlight)', 'var(--color-info)', 'var(--color-brand)'];

/** A short burst of confetti. It is hidden when the device asks for less motion. */
export function Celebration({ onDone }: { onDone: () => void }) {
  useEffect(() => {
    const timer = setTimeout(onDone, 2_200);
    return () => clearTimeout(timer);
  }, [onDone]);
  return (
    <div className="horizon-confetti" aria-hidden="true">
      {Array.from({ length: 28 }, (_, index) => (
        <i key={index} style={{
          '--x': `${(index * 37) % 100}%`, '--drift': `${((index * 53) % 90) - 45}px`, '--spin': `${360 + (index * 97) % 540}deg`,
          '--wait': `${(index * 41) % 400}ms`, background: COLORS[index % COLORS.length],
        } as CSSProperties} />
      ))}
    </div>
  );
}
