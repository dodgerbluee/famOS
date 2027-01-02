import { useState, type FormEvent } from 'react';
import { api, type Camera } from '../../../api/client';
import { CAMERA_CODES, useCameraCodes } from '../../../hooks/useCameraCodes';
import { askConfirm } from '../../../lib/confirm';
import { invalidateQuery } from '../../../lib/query';
import { toast, toastError } from '../../../lib/toast';
import { Dialog } from '../../ui/Dialog';
import { Badge, Section, SettingRow } from '../../ui/SettingRow';

const nameOf = (camera: string) => { const name = camera.replaceAll('_', ' '); return name.charAt(0).toUpperCase() + name.slice(1); };

const save = async (camera: string, code: string) => {
  await api.put(`/api/cameras/${encodeURIComponent(camera)}/code`, { code });
  invalidateQuery(CAMERA_CODES);
};

/** Which cameras ask for a code before they show what is going on now. */
export function CameraCodes({ cameras }: { cameras: Camera[] }) {
  const codes = useCameraCodes();
  const [editing, setEditing] = useState<string | null>(null);

  const remove = async (camera: string) => {
    if (!await askConfirm(`Remove the code for ${nameOf(camera)}?`, 'Remove code', { message: 'Everyone who can see the cameras can watch it live again.' })) return;
    try {
      await save(camera, '');
      toast('Code removed', 'success');
    } catch (error) {
      toastError(error, 'Could not remove the code.');
    }
  };

  return (
    <Section title="Camera codes" intro="A camera with a code stays covered until someone enters it, and is covered again when they close it. Recent events and motion alerts still show their pictures.">
      {cameras.map(({ name }) => {
        const on = codes?.includes(name);
        return (
          <SettingRow key={name} title={nameOf(name)} badge={on && <Badge status="on">Code on</Badge>}>
            <button type="button" className="hz-button" disabled={!codes} aria-label={`${on ? 'Change' : 'Set'} the code for ${nameOf(name)}`} onClick={() => setEditing(name)}>{on ? 'Change code' : 'Set a code'}</button>
            {on && <button type="button" className="hz-button hz-button--ghost text-negative" aria-label={`Remove the code for ${nameOf(name)}`} onClick={() => void remove(name)}>Remove</button>}
          </SettingRow>
        );
      })}
      {editing && <CodeDialog camera={editing} onClose={() => setEditing(null)} />}
    </Section>
  );
}

function CodeDialog({ camera, onClose }: { camera: string; onClose: () => void }) {
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!/^[0-9]{4,8}$/.test(code)) {
      setProblem('Use 4 to 8 digits.');
      return;
    }
    setBusy(true);
    try {
      await save(camera, code);
      toast('Code saved', 'success');
      onClose();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not save the code.');
      setBusy(false);
    }
  };
  return (
    <Dialog title={`Code for ${nameOf(camera)}`} size="small" keepsTyping busy={busy} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <label className="hz-field">New code
          <input className="hz-input" inputMode="numeric" autoComplete="off" maxLength={8} value={code} onChange={(event) => { setCode(event.target.value.trim()); setProblem(''); }} />
          <span>4 to 8 digits. It is not shown again after you save it.</span>
        </label>
        <p role="alert" className="text-sm text-negative empty:hidden">{problem}</p>
        <button type="submit" className="hz-button hz-button--primary" disabled={busy || !code}>{busy ? 'Saving…' : 'Save code'}</button>
      </form>
    </Dialog>
  );
}
