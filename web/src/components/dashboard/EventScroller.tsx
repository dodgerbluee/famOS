import { useEffect, useRef, useState, type ReactNode } from 'react';

/** A list that says how many of its entries are out of sight, and scrolls to them when tapped. */
export function EventScroller({ className, label, count, children }: { className: string; label: string; count: number; children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null);
  const [below, setBelow] = useState(0);

  useEffect(() => {
    const element = list.current;
    if (!element) return;
    const measure = () => {
      const bottom = element.getBoundingClientRect().bottom;
      const rows = element.querySelectorAll('li');
      const entries = [...(rows.length ? rows : element.children)].filter((entry) => entry.checkVisibility());
      const below = (limit: number) => entries.filter((entry) => entry.getBoundingClientRect().bottom > limit + 4).length;
      // The count itself takes room. Without it everything may fit.
      const chip = element.nextElementSibling as HTMLElement | null;
      const room = chip?.matches('.horizon-more-events') && getComputedStyle(chip).position !== 'absolute' ? chip.offsetHeight : 0;
      setBelow(below(bottom + room) && below(bottom));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    element.addEventListener('scroll', measure, { passive: true });
    return () => { observer.disconnect(); element.removeEventListener('scroll', measure); };
  }, [count]);

  return (
    <>
      <div ref={list} className={className} role="region" aria-label={label} tabIndex={0}>{children}</div>
      {below > 0 && <button type="button" className="horizon-more-events" onClick={() => list.current?.scrollBy({ top: list.current.clientHeight * 0.8 })}>+{below} more</button>}
    </>
  );
}
