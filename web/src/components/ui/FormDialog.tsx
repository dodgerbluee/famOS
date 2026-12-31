import { useState, type FormEvent, type ReactNode } from 'react';
import { askConfirm } from '../../lib/confirm';
import { Dialog } from './Dialog';

/**
 * Everything someone fills in and saves. It closes once save works; when save
 * throws, the message shows above the buttons and what was typed stays.
 */
export function FormDialog({ title, description, size, save, action = 'Save', canSave = true, danger = false, remove, extra, onClose, children }: {
  title: string; description?: ReactNode; size?: 'small' | 'regular' | 'wide';
  save: () => Promise<unknown>;
  action?: string;
  canSave?: boolean;
  /** Saving deletes something. */
  danger?: boolean;
  /** Deletes what is being edited, after asking. */
  remove?: { action: string; title: string; message: string; run: () => Promise<unknown> };
  /** Another button, such as a connection test. */
  extra?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await work();
      onClose();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'That did not work. Try again.');
      setBusy(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy && canSave) void run(save);
  };
  const askRemove = async () => {
    if (remove && await askConfirm(remove.title, remove.action, { message: remove.message })) void run(remove.run);
  };
  return (
    <Dialog keepsTyping title={title} description={description} size={size} busy={busy} onClose={onClose}>
      <form onSubmit={submit}>
        <fieldset disabled={busy} className="min-w-0 space-y-4">{children}</fieldset>
        {error && <p role="alert" className="hz-form-error">{error}</p>}
        <div className="hz-dialog-actions">
          {extra}
          {remove && <button type="button" className="hz-button hz-button--ghost text-negative" disabled={busy} onClick={() => void askRemove()}>{remove.action}</button>}
          <button type="button" className="hz-button" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="submit" className={`hz-button ${danger ? 'hz-button--danger' : 'hz-button--primary'}`} disabled={busy || !canSave}>{busy ? (danger ? 'Working…' : 'Saving…') : action}</button>
        </div>
      </form>
    </Dialog>
  );
}
