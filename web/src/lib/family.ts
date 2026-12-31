import { invalidateQueriesWithPrefix } from './query';

/** After someone was added, changed or removed. */
export function refreshFamily() {
  for (const path of ['/api/family', '/api/admin/users', '/api/countdowns', '/api/dashboard', '/api/sanders-cash', '/api/friends-and-family', '/api/account']) invalidateQueriesWithPrefix(path);
}

export const ROLES: Record<string, string> = { admin: 'Admin', parent: 'Parent', kid: 'Kid', kiosk: 'Wall screen' };

export const shortestPassword = (role: string) => (role === 'kid' ? 4 : 10);

export const REMOVAL = {
  kid: (name: string) => `This permanently deletes ${name}'s cash history, savings goals, private notes and task list. It cannot be undone.`,
  adult: (name: string) => `${name} can no longer sign in, and their task list and private notes are deleted. Cash they gave to kids stays. It cannot be undone.`,
};
