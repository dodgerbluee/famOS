import { HorizonLogo } from '../components/ui/HorizonLogo';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, ApiError, type OAuthProvidersResponse } from '../api/client';
import { useAuth } from '../contexts/AuthContext';

const BASE_URL = import.meta.env.VITE_API_URL || '';

export function Login() {
  const { login, user } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const nextRaw = searchParams.get('next') || '/';
  const next = /^\/(?![/\\])/.test(nextRaw) ? nextRaw : '/';
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [withPassword, setWithPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [providers, setProviders] = useState<OAuthProvidersResponse>({
    providers: [],
    allowLocalLogin: true,
  });

  useEffect(() => {
    api.get<OAuthProvidersResponse>('/api/auth/oauth/providers')
      .then(setProviders)
      .catch(() => {});
  }, []);

  if (user) {
    navigate(next, { replace: true });
    return null;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await login(username, password);
      navigate(next, { replace: true });
    } catch (err) {
      if (!(err instanceof ApiError)) setError('Horizon is not answering. Check the connection and try again.');
      else if (err.status === 401) setError('That username and password do not match.');
      else if (err.status === 503) setError('Horizon is busy. Try again in a moment.');
      else if (err.status === 429) setError('Too many tries. Wait 15 minutes, then try again.');
      else setError('Horizon had a problem signing you in. Try again in a moment.');
    } finally {
      setSubmitting(false);
    }
  };

  // Single sign-on can be the usual way in, but a password always works beside it.
  const showPasswordForm = withPassword || providers.allowLocalLogin || providers.providers.length === 0;

  return (
    <div className="horizon-entry flex items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-6">
        <div className="text-center">
          <h1 className="text-4xl"><HorizonLogo /></h1>
          <p className="text-ink-muted mt-2">Sign in to continue</p>
        </div>

        {providers.providers.length > 0 && (
          <div className="space-y-3">
            {providers.providers.map((p) => (
              <button
                key={p.name}
                type="button"
                onClick={() => {
                  window.location.href = `${BASE_URL}/api/auth/oauth/login?provider=${encodeURIComponent(p.name)}`;
                }}
                className="w-full bg-panel-hover text-ink font-medium py-3 rounded-xl min-h-[48px] active:scale-95 transition-transform"
              >
                Sign in with {p.displayName}
              </button>
            ))}
            {showPasswordForm && (
              <div className="flex items-center gap-3 text-ink-muted text-sm">
                <span className="flex-1 border-t border-panel-hover" />
                or
                <span className="flex-1 border-t border-panel-hover" />
              </div>
            )}
          </div>
        )}

        {!showPasswordForm && <button type="button" className="mx-auto block min-h-11 px-4 text-brand-soft underline" onClick={() => setWithPassword(true)}>Use a password</button>}

        {showPasswordForm && (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="login-username" className="block text-sm text-ink-muted mb-1">Username</label>
              <input
                id="login-username"
                autoCapitalize="none"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
                autoFocus
                autoComplete="username"
                className="hz-input"
              />
            </div>
            <div>
              <label htmlFor="login-password" className="block text-sm text-ink-muted mb-1">Password</label>
              <input
                id="login-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoComplete="current-password"
                className="hz-input"
              />
            </div>

            {error && <p role="alert" className="text-negative text-sm">{error}</p>}

            <button
              type="submit"
              disabled={submitting}
              className="w-full bg-brand-strong text-on-brand font-bold py-3 rounded-xl min-h-[48px] active:scale-95 transition-transform disabled:opacity-50"
            >
              {submitting ? 'Signing in…' : 'Sign in'}
            </button>
          </form>
        )}

        <p className="text-center text-sm text-ink-muted">
          Setting up a wall tablet?{' '}
          <Link to="/kiosk/setup" className="inline-flex min-h-11 items-center text-brand-soft underline">Use as kiosk</Link>
        </p>
      </div>
    </div>
  );
}
