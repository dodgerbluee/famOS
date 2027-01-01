import type { Connection, DashboardPayload, FamilyMember } from '../api/client';
import { invalidateQueriesWithPrefix, updateQueryData } from './query';

export interface AdminUser extends FamilyMember { hasPassword: boolean; connections: Connection[]; lastSignInAt?: string | null }

/** Shows what was saved about someone at once, so that opening them again does not start from before. */
export function showMember(id: string, change: Partial<AdminUser>) {
  const { hasPassword, connections, ...known } = change;
  const member = { ...known, ...(hasPassword === undefined ? {} : { canLogin: hasPassword }), ...(connections === undefined ? {} : { singleSignOn: connections.length > 0 }) };
  const inFamily = (list: FamilyMember[]) => list.map((item) => (item.id === id ? { ...item, ...member } : item));
  updateQueryData<FamilyMember[]>('/api/family', inFamily);
  updateQueryData<DashboardPayload>('/api/dashboard', (dashboard) => ({ ...dashboard, family: inFamily(dashboard.family) }));
  updateQueryData<AdminUser[]>('/api/admin/users', (list) => list.map((item) => (item.id === id ? { ...item, ...change } : item)));
}

/** After someone was added, changed or removed. */
export function refreshFamily() {
  for (const path of ['/api/family', '/api/admin/users', '/api/countdowns', '/api/dashboard', '/api/cash', '/api/friends-and-family', '/api/account', '/api/admin/oauth-providers']) invalidateQueriesWithPrefix(path);
}

export const ROLES: Record<string, string> = { admin: 'Admin', parent: 'Parent', kid: 'Kid', kiosk: 'Wall screen' };

export const shortestPassword = (role: string) => (role === 'kid' ? 4 : 10);

export const REMOVAL = {
  kid: (name: string) => `This permanently deletes ${name}'s cash history, savings goals, private notes and task list. It cannot be undone.`,
  adult: (name: string) => `${name} can no longer sign in, and their task list and private notes are deleted. Cash they gave to kids stays. It cannot be undone.`,
};
