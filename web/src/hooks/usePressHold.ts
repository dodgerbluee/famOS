import { useEffect, useRef, type PointerEvent } from 'react';

export function usePressHold(onHold: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef({ x: 0, y: 0 });

  function clear() {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }

  useEffect(() => clear, []);

  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (!event.isPrimary || event.button !== 0 || (event.target as HTMLElement).closest('[data-skip-hold]')) return;
      clear();
      start.current = { x: event.clientX, y: event.clientY };
      timer.current = setTimeout(() => { timer.current = null; onHold(); }, 500);
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      if (Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > 10) clear();
    },
    onPointerUp: clear,
    onPointerLeave: clear,
    onPointerCancel: clear,
  };
}
