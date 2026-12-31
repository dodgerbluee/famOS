import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth, type AuthUser } from '../contexts/AuthContext';

export function OAuthComplete() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { setUser } = useAuth();

  const linkRequired = params.get('linkRequired') === 'true';
  const linkToken = params.get('linkToken') || '';
  const targetUsername = params.get('username') || '';
  const errorParam = params.get('error');

  const [status, setStatus] = useState<'processing' | 'link' | 'error'>(errorParam ? 'error' : linkRequired ? 'link' : 'processing');
  const [errorMsg, setErrorMsg] = useState(errorParam ?? '');
  const [linkPassword, setLinkPassword] = useState('');
  const [linkSubmitting, setLinkSubmitting] = useState(false);
  const [linkError, setLinkError] = useState('');

  useEffect(() => {
    if (errorParam || linkRequired) return;
    api.get<AuthUser>('/api/auth/me')
      .then((user) => {
        setUser(user);
        navigate('/', { replace: true });
      })
      .catch(() => {
        setErrorMsg('Sign-in did not complete. Your session may have expired — please try again.');
        setStatus('error');
      });
  }, [errorParam, linkRequired, navigate, setUser]);

  const handleLinkSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!linkPassword) {
      setLinkError('Password is required');
      return;
    }
    setLinkSubmitting(true);
    setLinkError('');
    try {
      const user = await api.post<AuthUser>('/api/auth/oauth/link', {
        linkToken,
        password: linkPassword,
      });
      const me = await api.get<AuthUser>('/api/auth/me').catch(() => user);
      setUser(me);
      navigate('/', { replace: true });
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : 'Linking failed. Please try again.');
    } finally {
      setLinkSubmitting(false);
    }
  };

  return (
    <div className="horizon-entry flex items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-6">
        {status === 'processing' && (
          <div className="text-center space-y-3">
            <div className="w-8 h-8 border-2 border-brand border-t-transparent rounded-full animate-spin mx-auto" />
            <h1 className="text-2xl font-bold text-ink">Signing you in…</h1>
            <p className="text-ink-muted">One moment while we finish setting up your session.</p>
          </div>
        )}

        {status === 'error' && (
          <>
            <div className="text-center space-y-2">
              <h1 className="text-2xl font-bold text-ink">Sign-in failed</h1>
              <p className="text-ink-muted">{errorMsg}</p>
            </div>
            <button
              type="button"
              onClick={() => navigate('/login', { replace: true })}
              className="w-full bg-brand-strong text-white font-bold py-3 rounded-xl min-h-[48px]"
            >
              Back to sign in
            </button>
          </>
        )}

        {status === 'link' && (
          <>
            <div className="text-center space-y-2">
              <h1 className="text-2xl font-bold text-ink">Link your account</h1>
              <p className="text-ink-muted">
                An account already exists for <strong className="text-ink">{targetUsername}</strong>.
                Enter your password to link it to your SSO identity.
              </p>
            </div>
            {linkError && <p className="text-negative text-sm">{linkError}</p>}
            <form onSubmit={handleLinkSubmit} className="space-y-4">
              <div>
                <label htmlFor="o-auth-complete-password" className="block text-sm text-ink-muted mb-1">Password</label>
                <input id="o-auth-complete-password"
                  type="password"
                  value={linkPassword}
                  onChange={(e) => setLinkPassword(e.target.value)}
                  required
                  autoFocus
                  autoComplete="current-password"
                  className="hz-input"
                />
              </div>
              <button
                type="submit"
                disabled={linkSubmitting}
                className="w-full bg-brand-strong text-white font-bold py-3 rounded-xl min-h-[48px] disabled:opacity-50"
              >
                {linkSubmitting ? 'Linking…' : 'Link account'}
              </button>
              <button
                type="button"
                disabled={linkSubmitting}
                onClick={() => navigate('/login', { replace: true })}
                className="w-full bg-panel-hover text-ink font-medium py-3 rounded-xl min-h-[48px]"
              >
                Cancel
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
