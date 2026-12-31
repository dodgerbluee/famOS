import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';

export interface TabLink { id: string; label: string }

/** Sections of a page, each with its own address. */
export function TabLinks({ label, tabs, active, href }: { label: string; tabs: TabLink[]; active: string; href: (id: string) => string }) {
  const ref = useRef<HTMLElement>(null);
  // On a phone the open one can be further along than the screen is wide.
  useEffect(() => {
    const nav = ref.current;
    const link = nav?.querySelector<HTMLElement>('[aria-current=page]');
    if (nav && link) nav.scrollLeft = link.offsetLeft - nav.offsetLeft - (nav.clientWidth - link.offsetWidth) / 2;
  }, [active]);
  return (
    <nav ref={ref} aria-label={label} className="hz-tabs">
      {tabs.map(({ id, label: text }) => <Link key={id} to={href(id)} aria-current={id === active ? 'page' : undefined}>{text}</Link>)}
    </nav>
  );
}
