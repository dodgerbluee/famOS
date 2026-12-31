import { useState } from 'react';
import { Dialog } from './Dialog';

/** Asks first, then does it and stays open when that fails. */
export function ConfirmDialog({ title, message, action, keep = 'Cancel', danger = false, onConfirm, onClose }: {
  title: string; message: string; action: string; /** The button that changes nothing. */ keep?: string; danger?: boolean; onConfirm: () => Promise<unknown>; onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      await onConfirm();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work. Try again.');
      setBusy(false);
    }
  };
  return (
    <Dialog size="small" title={title} description={message} busy={busy} onClose={onClose}>
      {error && <p role="alert" className="hz-form-error">{error}</p>}
      <div className="hz-dialog-actions">
        <button type="button" data-keep className="hz-button" disabled={busy} onClick={onClose}>{keep}</button>
        <button type="button" className={`hz-button ${danger ? 'hz-button--danger' : 'hz-button--primary'}`} disabled={busy} onClick={confirm}>{busy ? 'Working…' : action}</button>
      </div>
    </Dialog>
  );
}
