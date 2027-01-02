import { useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { ColorChoice } from '../components/ui/ColorChoice';
import { useAuth } from '../contexts/AuthContext';
import { api } from '../api/client';
import type { AuthUser } from '../contexts/AuthContext';

export function JoinFamily() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const { setUser } = useAuth();
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [color, setColor] = useState('#89b4fa');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await api.post('/api/invites/accept', { token, name, username, password, color });
      const me = await api.get<AuthUser>('/api/auth/me');
      setUser(me);
      navigate('/');
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Registration failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="horizon-entry flex items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-6">
        <div className="text-center">
          <h1 className="text-3xl font-bold text-ink">Join a family</h1>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="join-family-your-name" className="block text-sm text-ink-muted mb-1">Your name</label>
            <input id="join-family-your-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              autoFocus
              className="hz-input"
            />
          </div>
          <div>
            <label htmlFor="join-family-username" className="block text-sm text-ink-muted mb-1">Username</label>
            <input id="join-family-username"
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
            <label htmlFor="join-family-password" className="block text-sm text-ink-muted mb-1">Password</label>
            <input id="join-family-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={10}
              autoComplete="new-password"
              aria-describedby="join-family-password-help"
              className="hz-input"
            />
            <p id="join-family-password-help" className="text-ink-muted text-xs mt-1">At least 10 characters.</p>
          </div>
          <ColorChoice value={color} onChange={setColor} />

          {error && <p role="alert" className="text-negative text-sm">{error}</p>}

          <button
            type="submit"
            disabled={submitting}
            className="w-full bg-brand-strong text-on-brand font-bold py-3 rounded-xl min-h-[48px] active:scale-95 transition-transform disabled:opacity-50"
          >
            {submitting ? 'Joining…' : 'Join family'}
          </button>
        </form>
      </div>
    </div>
  );
}
