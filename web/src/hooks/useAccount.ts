import { api, type Connection, type OAuthPublicProvider } from '../api/client';
import { useQuery } from '../lib/query';

export interface Account {
  name: string;
  username: string;
  email: string;
  color: string;
  avatarUrl: string;
  hasPassword: boolean;
  connections: Connection[];
  /** Providers that are on, and that they could connect. */
  notConnected: OAuthPublicProvider[];
  signedInUntil: string;
  otherDevices: number;
}

/** What someone without a password does first, to change what a password protects. */
export function needsPassword(role?: string) {
  return role === 'admin'
    ? 'Ask another admin to set one under Admin > Users, or run reset-password on the server.'
    : 'Ask an admin to set one under Admin > Users.';
}

export function useAccount() {
  return useQuery<Account>('/api/account', () => api.get('/api/account'));
}
