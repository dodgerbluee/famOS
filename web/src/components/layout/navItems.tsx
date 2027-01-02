import { type ReactNode } from 'react';

export interface NavItem {
  to: string;
  label: string;
  icon: (active: boolean) => ReactNode;
  permission: string;
  /** The service this page shows. It stays out of the menu until that is connected. */
  service?: string;
  /** Left out of a kid's menu: it is about running the house's computers. */
  grownUps?: boolean;
}

function strokeIcon(active: boolean, paths: ReactNode) {
  return (
    <svg className="w-[22px] h-[22px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={active ? 2.4 : 1.8} strokeLinecap="round" strokeLinejoin="round">
      {paths}
    </svg>
  );
}

export const navItems: NavItem[] = [
  {
    to: '/', label: 'Home', permission: 'dashboard.view',
    icon: (active) => strokeIcon(active, (
      <>
        <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        <polyline points="9 22 9 12 15 12 15 22" />
      </>
    )),
  },
  {
    to: '/calendar', label: 'Calendar', permission: 'calendar.view',
    icon: (active) => strokeIcon(active, (
      <>
        <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
        <line x1="16" y1="2" x2="16" y2="6" />
        <line x1="8" y1="2" x2="8" y2="6" />
        <line x1="3" y1="10" x2="21" y2="10" />
      </>
    )),
  },
  {
    to: '/chores', label: 'Chores', permission: 'chores.view',
    icon: (active) => strokeIcon(active, (
      <>
        <polyline points="9 11 12 14 22 4" />
        <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
      </>
    )),
  },
  {
    to: '/smart', label: 'Smart', permission: 'smart.view', service: 'smart',
    icon: (active) => strokeIcon(active, (
      <path d="M3 11 12 3l9 8v10H3zM8 13q4-4 8 0m-6 2.5q2-2 4 0M12 18h.01" />
    )),
  },
  {
    to: '/tasks', label: 'Tasks', permission: 'tasks.view',
    icon: (active) => strokeIcon(active, (
      <>
        <line x1="8" y1="6" x2="21" y2="6" />
        <line x1="8" y1="12" x2="21" y2="12" />
        <line x1="8" y1="18" x2="21" y2="18" />
        <line x1="3" y1="6" x2="3.01" y2="6" />
        <line x1="3" y1="12" x2="3.01" y2="12" />
        <line x1="3" y1="18" x2="3.01" y2="18" />
      </>
    )),
  },
  {
    to: '/notes', label: 'Notes', permission: 'notes.view',
    icon: (active) => strokeIcon(active, (
      <>
        <path d="M12 20h9" />
        <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
      </>
    )),
  },
  {
    to: '/countdowns', label: 'Countdowns', permission: 'countdowns.view',
    icon: (active) => strokeIcon(active, (
      <>
        <circle cx="12" cy="13" r="8" />
        <path d="M12 9v4l2.5 2.5M9 2h6" />
      </>
    )),
  },
  {
    to: '/music', label: 'Music', permission: 'music.view', service: 'music',
    icon: (active) => strokeIcon(active, (
      <>
        <path d="M9 18V5l12-2v13" />
        <circle cx="6" cy="18" r="3" />
        <circle cx="18" cy="16" r="3" />
      </>
    )),
  },
  {
    to: '/cameras', label: 'Cameras', permission: 'cameras.view', service: 'cameras',
    icon: (active) => strokeIcon(active, (
      <>
        <path d="M23 7l-7 5 7 5V7z" />
        <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
      </>
    )),
  },
  {
    to: '/cash', label: 'Cash', permission: 'sanders_cash.view',
    icon: (active) => strokeIcon(active, (
      <>
        <line x1="12" y1="1" x2="12" y2="23" />
        <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
      </>
    )),
  },
  {
    to: '/weather', label: 'Weather', permission: 'dashboard.view', service: 'weather',
    icon: (active) => strokeIcon(active, (
      <>
        <path d="M12 2v2M4.93 4.93l1.41 1.41M20 12h2M17.66 6.34l1.41-1.41M6.34 17.66l-1.41 1.41M2 12h2M4.93 19.07l1.41-1.41M17.66 17.66l1.41 1.41" />
        <circle cx="12" cy="12" r="4" />
      </>
    )),
  },
  {
    to: '/flights', label: 'Flights', permission: 'smart.view', service: 'smart',
    icon: (active) => strokeIcon(active, (
      <path d="M17.800 19.200 16 11l3.500-3.500C21 6 21.500 4 21 3c-1-.5-3 0-4.500 1.500L13 8 4.800 6.200c-.5-.1-.9.1-1.100.5l-.3.5c-.2.5-.1 1 .3 1.300L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.500 5.300c.3.4.8.5 1.300.3l.5-.2c.4-.3.6-.7.5-1.200z" />
    )),
  },
  {
    to: '/homelab', label: 'Homelab', permission: 'dashboard.view', service: 'homelab', grownUps: true,
    icon: (active) => strokeIcon(active, (
      <>
        <rect x="3" y="4" width="18" height="7" rx="2" />
        <rect x="3" y="13" width="18" height="7" rx="2" />
        <path d="M7 7.5h.01M7 16.5h.01M12 7.5h5m-5 9h5" />
      </>
    )),
  },
];
