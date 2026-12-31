import type { ReactNode } from 'react';
import { TabLinks } from './TabLinks';

export interface SectionTab { id: string; label: string; page: ReactNode }

/** A page of settings: its sections in a menu beside it, or above it on a small screen. */
export function SectionPage({ title, label, tabs, active, base, wide = false }: {
  title: string;
  /** Names the menu. */
  label: string;
  tabs: SectionTab[];
  active: SectionTab;
  /** Address of the page, without the section. */
  base: string;
  /** For tables and logs. Settings read better narrow. */
  wide?: boolean;
}) {
  return (
    <div className="space-y-4 p-[var(--page-gutter)]">
      <h1 className="pt-2 text-2xl font-bold text-ink">{title}</h1>
      <div className="hz-sections">
        <TabLinks label={label} tabs={tabs} active={active.id} href={(id) => `${base}/${id}`} />
        <div key={active.id} className="hz-sections-page" data-wide={wide || undefined}>{active.page}</div>
      </div>
    </div>
  );
}
