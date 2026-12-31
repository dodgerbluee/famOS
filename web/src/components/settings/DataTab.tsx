import { useState } from 'react';
import { api } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { needsPassword, useAccount } from '../../hooks/useAccount';
import { FormDialog } from '../ui/FormDialog';
import { Section, SettingRow } from '../ui/SettingRow';

export function DataTab() {
  const { user } = useAuth();
  const { data: account } = useAccount();
  const noPassword = account && !account.hasPassword;
  const [deleting, setDeleting] = useState(false);
  return (
    <Section title="Your data">
      <div className="hz-rows">
        <SettingRow title="Download your data" about="Your profile, notes, countdowns and timers, as one JSON file.">
          <a className="hz-button" href={`${import.meta.env.VITE_API_URL || ''}/api/account/export`} download>Download</a>
        </SettingRow>
        <SettingRow title="Delete your account" about={`Deletes your sign-in, private notes and task list. What the family shares stays.${noPassword ? ` You need a password to do this. ${needsPassword(user?.role)}` : ''}`}>
          {!noPassword && <button type="button" className="hz-button hz-button--danger" disabled={!account} onClick={() => setDeleting(true)}>Delete account</button>}
        </SettingRow>
      </div>
      {deleting && account && <DeleteDialog name={account.name} onClose={() => setDeleting(false)} />}
    </Section>
  );
}

function DeleteDialog({ name, onClose }: { name: string; onClose: () => void }) {
  const { setUser } = useAuth();
  const [password, setPassword] = useState('');
  return (
    <FormDialog
      size="small"
      title={`Delete ${name}’s account?`}
      description="You are signed out everywhere, and your private notes and task list are deleted. It cannot be undone."
      action="Delete account"
      danger
      canSave={Boolean(password)}
      save={async () => { await api.post('/api/account/delete', { currentPassword: password }); setUser(null); }}
      onClose={onClose}
    >
      <label className="hz-field">Current password<input type="password" className="hz-input" required autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} /></label>
    </FormDialog>
  );
}
