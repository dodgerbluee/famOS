import type { ReactNode } from 'react';

export type Status = 'on' | 'off' | 'error';

export function Badge({ status, children }: { status: Status; children?: ReactNode }) {
  return <span className="hz-badge" data-tone={status}>{children ?? { on: 'On', off: 'Off', error: 'Error' }[status]}</span>;
}

/** A titled part of Settings or Admin. */
export function Section({ title, intro, action, children }: { title: string; intro?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="hz-section">
      <header>
        <div className="min-w-0 flex-1 basis-60">
          <h2>{title}</h2>
          {intro && <p>{intro}</p>}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}

/** One setting: what it is, how it is now, and what you can do about it. */
export function SettingRow({ title, badge, about, children }: { title: ReactNode; badge?: ReactNode; about?: ReactNode; children?: ReactNode }) {
  return (
    <div className="hz-row">
      <div className="hz-row-copy">
        <b>{title}{badge}</b>
        {about && <p>{about}</p>}
      </div>
      {children && <div className="hz-row-actions">{children}</div>}
    </div>
  );
}
