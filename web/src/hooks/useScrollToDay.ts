import { useEffect, useRef, type RefObject } from 'react';

/** Opens a list of days at one of them. It moves once for each period, so a refresh leaves the reader's place alone. */
export function useScrollToDay(
  container: RefObject<HTMLElement | null>,
  days: RefObject<Array<HTMLElement | null>>,
  index: number,
  period: string,
) {
  const shown = useRef('');
  useEffect(() => {
    const box = container.current;
    if (!box || shown.current === period) return;
    const day = index >= 0 ? days.current[index] : null;
    if (index >= 0 && !day) return;
    box.scrollTo({ top: day ? box.scrollTop + day.getBoundingClientRect().top - box.getBoundingClientRect().top - 4 : 0, behavior: 'instant' });
    // Without days yet, the events are still on their way.
    if (day) shown.current = period;
  }, [container, days, index, period]);
}
