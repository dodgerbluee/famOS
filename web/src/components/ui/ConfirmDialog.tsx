import { useState } from 'react';
import { Dialog } from './Dialog';

/** Used instead of window.confirm, which freezes the page on a wall screen. */
export function ConfirmDialog({ title, message, action, danger = false, onConfirm, onClose }: {
  title: string; message: string; action: string; danger?: boolean; onConfirm: () => Promise<unknown>; onClose: () => void;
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
    <Dialog title={title} onClose={onClose}>
      <p className="text-ink-muted">{message}</p>
      {error && <p role="alert" className="mt-3 text-sm text-negative">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className="hz-button" onClick={onClose}>Cancel</button>
        <button type="button" className={`hz-button ${danger ? 'hz-button--danger' : 'hz-button--primary'}`} disabled={busy} onClick={confirm}>{busy ? 'Working…' : action}</button>
      </div>
    </Dialog>
  );
}
