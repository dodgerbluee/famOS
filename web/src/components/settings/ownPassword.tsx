import { useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { needsPassword, useAccount } from '../../hooks/useAccount';

/**
 * Asks for the password of whoever is signed in, for a change that gives a way in
 * that lasts longer than this session. The server checks it.
 */
export function useOwnPassword(needed: boolean, why: string) {
  const { user } = useAuth();
  const { data: account } = useAccount();
  const [typed, setTyped] = useState('');
  const missing = needed && account?.hasPassword === false;
  return {
    canSave: !missing,
    sent: needed ? { currentPassword: typed } : {},
    field: needed && (missing
      ? <p role="status" className="text-warning">You need a password of your own to confirm this. {needsPassword(user?.role)}</p>
      : <label className="hz-field">Your current password<input type="password" className="hz-input" required autoComplete="current-password" value={typed} onChange={(event) => setTyped(event.target.value)} /><span>{why}</span></label>),
  };
}
