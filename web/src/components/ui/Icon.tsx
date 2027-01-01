import type { ReactNode } from 'react';

const SHAPES = {
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  calendar: <><rect x="3" y="4" width="18" height="17" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></>,
  compass: <><circle cx="12" cy="12" r="9" /><path d="m15.5 8.5-2 5-5 2 2-5z" /></>,
  gift: <><path d="M4 12v8h16v-8M3 8h18v4H3zM12 8v12" /><path d="M12 8C9 8 7 7 7 5.2 7 3 10.500 3 12 8Zm0 0c3 0 5-1 5-2.800C17 3 13.500 3 12 8Z" /></>,
  list: <><path d="M9 6h11M9 12h11M9 18h11" /><path d="M4.500 6h.01M4.500 12h.01M4.500 18h.01" /></>,
  lock: <><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>,
  people: <><circle cx="9" cy="8" r="3.500" /><path d="M3 20a6 6 0 0 1 12 0M16 5a3.500 3.500 0 0 1 0 6.500M18 14.500a6 6 0 0 1 3 5.500" /></>,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M4.900 4.900l1.400 1.400m11.400 11.400 1.400 1.400M2 12h2m16 0h2M4.900 19.100l1.400-1.400M17.700 6.300l1.400-1.400" /></>,
  target: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></>,
  wallet: <><path d="M4 7h15a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h12v3" /><path d="M16.500 13.500h.01" /></>,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof SHAPES;

/** An outline in the color of the text around it. The words beside it say what it means. */
export function Icon({ name, className = 'size-5' }: { name: IconName; className?: string }) {
  return (
    <svg aria-hidden="true" className={`shrink-0 ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{SHAPES[name]}</svg>
  );
}
