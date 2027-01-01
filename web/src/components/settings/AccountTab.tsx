import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, type Connection, type OAuthPublicProvider } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { needsPassword, useAccount, type Account } from '../../hooks/useAccount';
import { refreshFamily } from '../../lib/family';
import { formatDate, useTimezone } from '../../lib/timezone';
import { toast, toastError } from '../../lib/toast';
import { Avatar } from '../ui/Avatar';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { ColorChoice } from '../ui/ColorChoice';
import { FormDialog } from '../ui/FormDialog';
import { Section, SettingRow } from '../ui/SettingRow';
import { LoadError, LoadingRows } from '../ui/States';
import { ConnectionsTable } from './ConnectionsTable';
import { PhotoField } from './MemberDialog';

export function AccountTab() {
  const { user, logout } = useAuth();
  const timezone = useTimezone();
  const { data: account, error, refetch } = useAccount();
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState<'profile' | 'password' | 'devices' | null>(null);
  const close = () => { setOpen(null); refetch(); };

  const [connecting, setConnecting] = useState<OAuthPublicProvider | null>(null);
  const [disconnecting, setDisconnecting] = useState<Connection | null>(null);
  // Single sign-on comes back here after connecting.
  const connected = params.get('connected');
  const problem = params.get('error');
  useEffect(() => {
    if (!connected && !problem) return;
    if (problem) toastError(new Error(problem), 'Could not connect it.');
    else toast('Connected. You can now sign in with it.', 'success');
    setParams({}, { replace: true });
  }, [connected, problem, setParams]);

  if (!account) return error ? <LoadError what="your account" onRetry={refetch} /> : <LoadingRows label="Loading your account" />;
  const { connections, notConnected } = account;
  const advice = needsPassword(user?.role);
  return (
    <>
      <Section title="Account">
        <div className="hz-rows">
          <SettingRow media={<Avatar name={account.name} color={account.color} photo={account.avatarUrl} size={56} />} title={account.name} about={[account.username || 'No username', account.email || 'No email'].join(' · ')}>
            <button type="button" className="hz-button" onClick={() => setOpen('profile')}>Edit profile</button>
          </SettingRow>
          <SettingRow title="Password" about={account.hasPassword ? 'Changing it signs your other devices out.' : `Not set. You sign in with single sign-on. You need one to change your username or email, or to delete your account. ${advice}`}>
            {account.hasPassword && <button type="button" className="hz-button" aria-label="Change password" onClick={() => setOpen('password')}>Change</button>}
          </SettingRow>
        </div>
      </Section>
      {(connections.length > 0 || notConnected.length > 0) && (
        <Section title="Single sign-on" intro="Sign in with these instead of your password.">
          {connections.length > 0
            ? <ConnectionsTable connections={connections} onDisconnect={account.hasPassword ? setDisconnecting : undefined} />
            : <p className="py-3 text-ink-muted">You have not connected any yet.</p>}
          {notConnected.length > 0 && (
            <div className="hz-rows border-t border-border-subtle">
              {notConnected.map((provider) => (
                <SettingRow key={provider.name} title={provider.displayName} about={!account.hasPassword && 'You need a password to connect it.'}>
                  {account.hasPassword && <button type="button" className="hz-button" aria-label={`Connect ${provider.displayName}`} onClick={() => setConnecting(provider)}>Connect</button>}
                </SettingRow>
              ))}
            </div>
          )}
        </Section>
      )}
      <Section title="Devices">
        <div className="hz-rows">
          <SettingRow title="This device" about={`Signed in until ${formatDate(new Date(account.signedInUntil), timezone, { month: 'long', day: 'numeric', year: 'numeric' })}, and longer each time you use it.`}>
            <button type="button" className="hz-button" onClick={() => { logout().catch((err) => toastError(err, 'Could not sign out. Check the connection and try again.')); }}>Sign out</button>
          </SettingRow>
          <SettingRow title="Other devices" about={account.otherDevices ? `Signed in on ${account.otherDevices} other ${account.otherDevices === 1 ? 'device or browser' : 'devices or browsers'}.` : 'You are not signed in anywhere else.'}>
            {account.otherDevices > 0 && <button type="button" className="hz-button" onClick={() => setOpen('devices')}>Sign out others</button>}
          </SettingRow>
        </div>
      </Section>
      {open === 'profile' && <ProfileDialog account={account} onClose={close} />}
      {open === 'password' && <PasswordDialog account={account} onClose={close} />}
      {connecting && <ConnectDialog provider={connecting} onClose={() => setConnecting(null)} />}
      {disconnecting && <DisconnectDialog connection={disconnecting} onClose={() => { setDisconnecting(null); refetch(); }} />}
      {open === 'devices' && <ConfirmDialog title="Sign out your other devices?" message="Everywhere else you will have to sign in again. This device stays signed in." action="Sign out others" onConfirm={() => api.post('/api/account/sign-out-others', {})} onClose={close} />}
    </>
  );
}

function ProfileDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const { user, refreshUser } = useAuth();
  const [form, setForm] = useState({ name: account.name, username: account.username, email: account.email, color: account.color, avatarUrl: account.avatarUrl });
  const [current, setCurrent] = useState('');
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change });
  const newEmail = form.email.trim() !== account.email;
  const newUsername = form.username.trim() !== account.username;
  const [adjusting, setAdjusting] = useState(false);
  const save = async () => {
    await api.put(`/api/family/${user!.memberId}`, { name: form.name.trim(), color: form.color, avatarUrl: form.avatarUrl, ...(newEmail ? { email: form.email.trim() } : {}), ...(newUsername ? { username: form.username.trim() } : {}), ...(newEmail || newUsername ? { currentPassword: current } : {}) });
    refreshFamily();
    refreshUser();
  };
  return (
    <FormDialog title="Edit profile" save={save} canSave={Boolean(form.name.trim()) && !adjusting} onClose={onClose}>
      <PhotoField name={form.name} color={form.color} photo={form.avatarUrl} onChange={(avatarUrl) => set({ avatarUrl })} onAdjusting={setAdjusting} />
      <label className="hz-field">Name<input className="hz-input" required autoComplete="name" value={form.name} onChange={(event) => set({ name: event.target.value })} /></label>
      {account.hasPassword
        ? <>
          <label className="hz-field">Username<input className="hz-input" required={Boolean(account.username)} autoCapitalize="none" autoComplete="username" value={form.username} onChange={(event) => set({ username: event.target.value })} /></label>
          <label className="hz-field">Email<input type="email" className="hz-input" autoComplete="email" value={form.email} onChange={(event) => set({ email: event.target.value })} /></label>
        </>
        : <p className="text-ink-muted">You need a password to change your username or email. {needsPassword(user?.role)}</p>}
      {(newEmail || newUsername) && <CurrentPassword value={current} onChange={setCurrent} />}
      <ColorChoice value={form.color} onChange={(color) => set({ color })} />
    </FormDialog>
  );
}

function CurrentPassword({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <label className="hz-field">Current password<input type="password" className="hz-input" required autoComplete="current-password" value={value} onChange={(event) => onChange(event.target.value)} /></label>;
}

function PasswordDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const { user, refreshUser } = useAuth();
  const [current, setCurrent] = useState('');
  const [username, setUsername] = useState(account.username);
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const save = async () => {
    if (password !== again) throw new Error('The two new passwords are not the same.');
    await api.put(`/api/family/${user!.memberId}`, { username: username.trim(), currentPassword: current, password });
    refreshFamily();
    refreshUser();
    toast('Password changed', 'success');
  };
  return (
    <FormDialog size="small" title="Change password" action="Change password" save={save} onClose={onClose}>
      <CurrentPassword value={current} onChange={setCurrent} />
      {!account.username && <label className="hz-field">Username<input className="hz-input" required autoCapitalize="none" autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} /></label>}
      <label className="hz-field">New password<input type="password" className="hz-input" required minLength={10} autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} /><span>At least 10 characters.</span></label>
      <label className="hz-field">Confirm password<input type="password" className="hz-input" required autoComplete="new-password" value={again} onChange={(event) => setAgain(event.target.value)} /></label>
    </FormDialog>
  );
}

function ConnectDialog({ provider, onClose }: { provider: OAuthPublicProvider; onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const save = async () => {
    const { url } = await api.post<{ url: string }>('/api/account/connect', { provider: provider.name, currentPassword: current });
    window.location.assign(url);
  };
  return (
    <FormDialog size="small" title={`Connect ${provider.displayName}`} description={`You sign in at ${provider.displayName} next, and then come back here.`} action="Continue" save={save} onClose={onClose}>
      <CurrentPassword value={current} onChange={setCurrent} />
    </FormDialog>
  );
}

function DisconnectDialog({ connection, onClose }: { connection: Connection; onClose: () => void }) {
  const [current, setCurrent] = useState('');
  return (
    <FormDialog size="small" title={`Disconnect ${connection.providerName}?`} description="You will sign in with your password or another provider." action="Disconnect" save={() => api.post('/api/account/disconnect', { provider: connection.provider, currentPassword: current })} onClose={onClose}>
      <CurrentPassword value={current} onChange={setCurrent} />
    </FormDialog>
  );
}
