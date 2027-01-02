import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth, type AuthUser } from '../contexts/AuthContext';
import { useQuery } from '../lib/query';

const PATH = '/api/auth/oauth/link';

/**
 * Someone signed in at the provider with a username that exists here. The server knows
 * who from a cookie, so nothing about it is in the address.
 */
export function OAuthConnect() {
  const navigate = useNavigate();
  const { setUser } = useAuth();
  const { data: offer, error: gone } = useQuery<{ username: string; provider: string }>(PATH, () => api.get(PATH));
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const toSignIn = () => navigate('/login', { replace: true });
  const cancel = () => { api.delete(PATH).catch(() => undefined).finally(toSignIn); };
  const connect = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.post(PATH, { password });
      setUser(await api.get<AuthUser>('/api/auth/me'));
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work. Try again.');
      setBusy(false);
    }
  };

  return (
    <div className="horizon-entry flex items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-6">
        {!offer && !gone && <div role="status" aria-label="Loading" className="w-8 h-8 border-2 border-brand border-t-transparent rounded-full animate-spin mx-auto" />}
        {!offer && gone && (
          <>
            <div className="text-center space-y-2">
              <h1 className="text-2xl font-bold text-ink">Sign-in failed</h1>
              <p className="text-ink-muted">{gone.message}</p>
            </div>
            <button type="button" onClick={toSignIn} className="w-full bg-brand-strong text-on-brand font-bold py-3 rounded-xl min-h-[48px]">Back to sign in</button>
          </>
        )}
        {offer && (
          <>
            <div className="text-center space-y-2">
              <h1 className="text-2xl font-bold text-ink">Connect your account</h1>
              <p className="text-ink-muted">An account named <strong className="text-ink">{offer.username}</strong> already exists. Enter its password to connect it.</p>
            </div>
            {error && <p role="alert" className="text-negative text-sm">{error}</p>}
            <form onSubmit={(event) => void connect(event)} className="space-y-4">
              <div>
                <label htmlFor="connect-password" className="block text-sm text-ink-muted mb-1">Password</label>
                <input id="connect-password" type="password" required autoFocus autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} className="hz-input" />
              </div>
              <button type="submit" disabled={busy} className="w-full bg-brand-strong text-on-brand font-bold py-3 rounded-xl min-h-[48px] disabled:opacity-50">{busy ? 'Connecting…' : 'Connect account'}</button>
              <button type="button" disabled={busy} onClick={cancel} className="w-full bg-panel-hover text-ink font-medium py-3 rounded-xl min-h-[48px]">Cancel</button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
