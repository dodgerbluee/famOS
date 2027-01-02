import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth, type AuthUser } from '../contexts/AuthContext';

export function OAuthComplete() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { setUser } = useAuth();

  const errorParam = params.get('error');

  const [status, setStatus] = useState<'processing' | 'error'>(errorParam ? 'error' : 'processing');
  const [errorMsg, setErrorMsg] = useState(errorParam ?? '');

  useEffect(() => {
    if (errorParam) return;
    api.get<AuthUser>('/api/auth/me')
      .then((user) => {
        setUser(user);
        navigate('/', { replace: true });
      })
      .catch(() => {
        setErrorMsg('Sign-in did not complete. Your session may have expired — please try again.');
        setStatus('error');
      });
  }, [errorParam, navigate, setUser]);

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
              className="w-full bg-brand-strong text-on-brand font-bold py-3 rounded-xl min-h-[48px]"
            >
              Back to sign in
            </button>
          </>
        )}
      </div>
    </div>
  );
}
