const TITLES: [prefix: string, title: string][] = [
  ['/calendar', 'Calendar'], ['/chores/manage', 'Manage chores'], ['/chores', 'Chores'], ['/tasks', 'Tasks'],
  ['/notes', 'Notes'], ['/countdowns', 'Countdowns'], ['/music', 'Music'], ['/cameras', 'Cameras'],
  ['/cash/store', 'Rewards'], ['/cash', 'Cash'], ['/weather', 'Weather'], ['/homelab', 'Homelab'],
  ['/smart', 'Smart home'], ['/flights', 'Flights'], ['/admin', 'Admin'], ['/settings', 'Settings'], ['/integrations', 'Integrations'], ['/login', 'Sign in'],
  ['/setup', 'Set up'], ['/join', 'Join'], ['/kiosk', 'Wall screen'],
];

export function titleFor(pathname: string) {
  const match = TITLES.find(([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`));
  return match ? `${match[1]} · Horizon` : 'Horizon';
}
