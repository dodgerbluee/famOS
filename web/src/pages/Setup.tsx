import { HorizonMark } from '../components/ui/HorizonLogo';
import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { ColorChoice } from '../components/ui/ColorChoice';
import { useAuth } from '../contexts/AuthContext';
import { api } from '../api/client';
import type { AuthUser } from '../contexts/AuthContext';

export function Setup() {
  const { setUser, user, needsSetup, loading } = useAuth();
  const navigate = useNavigate();
  const [familyName, setFamilyName] = useState('');
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [color, setColor] = useState('#89b4fa');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (loading) {
    return (
      <div className="horizon-entry flex items-center justify-center">
        <div className="w-8 h-8 border-2 border-brand border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }
  if (user) return <Navigate to="/" replace />;
  if (!needsSetup) return <Navigate to="/login" replace />;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await api.post('/api/setup', { familyName, name, username, password, color, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
      const me = await api.get<AuthUser>('/api/auth/me');
      setUser(me);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Setup failed. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="horizon-entry flex items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-6">
        <div className="text-center">
          <HorizonMark className="mx-auto mb-3 size-16" />
          <h1 className="text-3xl font-bold text-ink">Welcome to Horizon</h1>
          <p className="text-ink-muted mt-2">Create your family and your adult account</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="setup-family" className="block text-sm text-ink-muted mb-1">Family name</label>
            <input
              id="setup-family"
              type="text"
              value={familyName}
              onChange={(e) => setFamilyName(e.target.value)}
              required
              autoFocus
              placeholder="The Riveras"
              className="hz-input"
            />
          </div>
          <div>
            <label htmlFor="setup-name" className="block text-sm text-ink-muted mb-1">Your name</label>
            <input
              id="setup-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              className="hz-input"
            />
          </div>
          <div>
            <label htmlFor="setup-username" className="block text-sm text-ink-muted mb-1">Username</label>
            <input
              id="setup-username"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
              autoCapitalize="none"
              autoComplete="username"
              className="hz-input"
            />
          </div>
          <div>
            <label htmlFor="setup-password" className="block text-sm text-ink-muted mb-1">Password</label>
            <input
              id="setup-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={10}
              autoComplete="new-password"
              aria-describedby="setup-password-help"
              className="hz-input"
            />
            <p id="setup-password-help" className="text-ink-muted text-xs mt-1">At least 10 characters.</p>
          </div>
          <ColorChoice value={color} onChange={setColor} />

          {error && <p role="alert" className="text-negative text-sm">{error}</p>}

          <button
            type="submit"
            disabled={submitting}
            className="w-full bg-brand-strong text-on-brand font-bold py-3 rounded-xl min-h-[48px] active:scale-95 transition-transform disabled:opacity-50"
          >
            {submitting ? 'Setting up…' : 'Create family'}
          </button>
        </form>
      </div>
    </div>
  );
}
