import type { ReactNode } from 'react';

export type Status = 'on' | 'off' | 'error';

export function Badge({ status, children }: { status: Status; children?: ReactNode }) {
  return <span className="hz-badge" data-tone={status}>{children ?? { on: 'On', off: 'Off', error: 'Error' }[status]}</span>;
}

/** A titled part of Settings or Admin. */
export function Section({ title, badge, intro, action, children }: { title: string; badge?: ReactNode; intro?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="hz-section">
      <header>
        <div className="min-w-0 flex-1 basis-60">
          <div className="flex flex-wrap items-center gap-2"><h2>{title}</h2>{badge}</div>
          {intro && <p>{intro}</p>}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}

/** One setting: what it is, how it is now, and what you can do about it. */
export function SettingRow({ media, title, badge, about, children }: { media?: ReactNode; title: ReactNode; badge?: ReactNode; about?: ReactNode; children?: ReactNode }) {
  return (
    <div className="hz-row">
      {media}
      <div className="hz-row-copy">
        <b>{title}{badge}</b>
        {about && <p>{about}</p>}
      </div>
      {children && <div className="hz-row-actions">{children}</div>}
    </div>
  );
}
