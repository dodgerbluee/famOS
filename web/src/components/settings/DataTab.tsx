import { useState } from 'react';
import { api } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useAccount } from '../../hooks/useAccount';
import { FormDialog } from '../ui/FormDialog';
import { Section, SettingRow } from '../ui/SettingRow';

export function DataTab() {
  const { data: account } = useAccount();
  const [deleting, setDeleting] = useState(false);
  return (
    <Section title="Your data">
      <div className="hz-rows">
        <SettingRow title="Download your data" about="Your profile, notes, countdowns and timers, as one JSON file.">
          <a className="hz-button" href={`${import.meta.env.VITE_API_URL || ''}/api/account/export`} download>Download</a>
        </SettingRow>
        <SettingRow title="Delete your account" about="Deletes your sign-in, private notes and task list. What the family shares stays.">
          <button type="button" className="hz-button hz-button--danger" disabled={!account} onClick={() => setDeleting(true)}>Delete account</button>
        </SettingRow>
      </div>
      {deleting && account && <DeleteDialog name={account.name} hasPassword={account.hasPassword} onClose={() => setDeleting(false)} />}
    </Section>
  );
}

function DeleteDialog({ name, hasPassword, onClose }: { name: string; hasPassword: boolean; onClose: () => void }) {
  const { setUser } = useAuth();
  const [password, setPassword] = useState('');
  const [typed, setTyped] = useState('');
  return (
    <FormDialog
      size="small"
      title={`Delete ${name}’s account?`}
      description="You are signed out everywhere, and your private notes and task list are deleted. It cannot be undone."
      action="Delete account"
      danger
      canSave={hasPassword ? Boolean(password) : typed.trim() === name}
      save={async () => { await api.post('/api/account/delete', { currentPassword: password }); setUser(null); }}
      onClose={onClose}
    >
      {hasPassword
        ? <label className="hz-field">Current password<input type="password" className="hz-input" required autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} /></label>
        : <label className="hz-field">Type {name} to confirm<input className="hz-input" required value={typed} onChange={(event) => setTyped(event.target.value)} /></label>}
    </FormDialog>
  );
}
