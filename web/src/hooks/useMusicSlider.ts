import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { MUSIC_VOLUME_COMMIT_MS, musicSliderConfirmed } from '../api/music';

// Keep an edited value through the command and any stale status polls. A
// bounded wait still lets the speaker win if it clamps the requested value.
export function useMusicSlider(scope: string, observed: number | null, observedAt: number, commit: (value: number) => Promise<boolean>, tolerance = 0) {
  const [edit, setEdit] = useState<{ scope: string; value: number; acceptedAt?: number; previous?: number | null } | null>(null);
  const active = edit?.scope === scope ? edit : null;
  const pending = useRef<typeof edit>(null);
  const timer = useRef<number | null>(null);
  const dragging = useRef(false);

  const stopTimer = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };

  useEffect(() => () => {
    stopTimer();
    pending.current = null;
    dragging.current = false;
  }, [scope]);

  const acceptedAt = active?.acceptedAt;
  const confirmed = active !== null && acceptedAt !== undefined &&
    musicSliderConfirmed(active.value, acceptedAt, observed, observedAt, tolerance, active.previous);
  useEffect(() => {
    if (acceptedAt === undefined) return;
    const delay = confirmed ? 0 : Math.max(0, 15_000 - (performance.now() - acceptedAt));
    const timeout = window.setTimeout(() => setEdit((current) =>
      current?.scope === scope && current.acceptedAt === acceptedAt ? null : current), delay);
    return () => window.clearTimeout(timeout);
  }, [acceptedAt, confirmed, scope]);

  const flush = async () => {
    stopTimer();
    const next = pending.current;
    pending.current = null;
    if (!next || next.scope !== scope) return;
    const ok = await commit(next.value);
    const acceptedAt = performance.now();
    setEdit((current) => current === next ? (ok ? { ...next, acceptedAt, previous: observed } : null) : current);
  };
  const finish = () => { dragging.current = false; void flush(); };

  return {
    draft: confirmed ? null : active?.value ?? null,
    handlers: {
      onChange: (event: ChangeEvent<HTMLInputElement>) => {
        const next = { scope, value: Number(event.target.value) };
        pending.current = next;
        setEdit(next);
        stopTimer();
        if (!dragging.current) timer.current = window.setTimeout(flush, MUSIC_VOLUME_COMMIT_MS);
      },
      onPointerDown: () => { dragging.current = true; stopTimer(); },
      onPointerUp: finish,
      onPointerCancel: finish,
      onBlur: finish,
    },
  };
}
