import { useEffect } from 'react';
import { useIdleReporter } from '../../contexts/IdleContext';
import { useIdleScreen } from '../../hooks/useIdleScreen';
import { useNow } from '../../hooks/useNow';
import { formatDate, formatTime, useTimezone } from '../../lib/timezone';

/** The time on a dark screen. It needs no photos, and moves a little so nothing burns in. */
export function ClockScreensaver({ timeout }: { timeout: number }) {
  const { active, resetIdle } = useIdleScreen(timeout);
  const report = useIdleReporter();
  const timezone = useTimezone();
  const now = useNow(60_000, active);
  useEffect(() => {
    report(active);
    return () => report(false);
  }, [active, report]);
  if (!active) return null;

  const minute = Math.floor(now.getTime() / 60_000);
  const [time, period] = formatTime(now, timezone).split(/\s/);
  return (
    <button
      type="button"
      autoFocus
      aria-label="Wake dashboard"
      onClick={resetIdle}
      className="dark-scene fixed inset-0 z-[9999] grid cursor-default place-items-center bg-black text-ink"
    >
      <span className="block text-center" style={{ transform: `translate(${(minute % 7 - 3) * 2}vw, ${(minute % 5 - 2) * 4}vh)` }}>
        <time dateTime={now.toISOString()} className="block text-[clamp(5rem,20vw,22rem)] font-bold leading-none tabular-nums">
          {time}{period && <span className="ml-[0.15em] text-[0.3em] text-ink-muted">{period}</span>}
        </time>
        <span className="mt-4 block text-[clamp(1.25rem,3vw,3rem)] text-ink-muted">{formatDate(now, timezone, { weekday: 'long', month: 'long', day: 'numeric' })}</span>
      </span>
    </button>
  );
}
