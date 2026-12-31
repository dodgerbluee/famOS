import { api } from '../api/client';
import { useQuery } from '../lib/query';

export interface Account {
  name: string;
  username: string;
  email: string;
  color: string;
  avatarUrl: string;
  hasPassword: boolean;
  provider: string;
  providerName: string;
  signedInUntil: string;
  otherDevices: number;
}

export function useAccount() {
  return useQuery<Account>('/api/account', () => api.get('/api/account'));
}
