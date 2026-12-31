import { MoneyInput } from '../ui/MoneyInput';
import { display } from '../../lib/display';
import { useRef, useState } from 'react';
import { api, type TransactionWithNames } from '../../api/client';
import { getPhotos } from '../../lib/transactionPhotos';
import { parseMoney, signedMoney } from '../../lib/money';
import { formatDate, useTimezone } from '../../lib/timezone';
import { FormDialog } from '../ui/FormDialog';
import { Dialog } from '../ui/Dialog';

interface TxnPopupProps {
  txn: TransactionWithNames;
  canEdit: boolean;
  onClose: () => void;
  onUpdated: () => void;
}

export function TransactionDialog(props: TxnPopupProps) {
  const { txn, canEdit, onClose } = props;
  const timezone = useTimezone();
  const [editing, setEditing] = useState(false);
  const photos = getPhotos(txn);
  if (editing) return <EditTransaction {...props} />;
  return (
    <Dialog title={txn.amount > 0 ? 'Award' : txn.type === 'spend' ? 'Reward' : 'Adjustment'} onClose={onClose}>
      <div className="space-y-4">
        {photos.length > 0 && <div className="flex flex-wrap gap-2">{photos.map((url) => <img key={url} src={url} alt="" className="size-20 rounded-xl object-cover" />)}</div>}
        <p className="text-lg text-ink [overflow-wrap:anywhere]">{txn.reason}</p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={`text-2xl font-bold ${txn.amount > 0 ? 'text-positive' : 'text-negative'}`}>{signedMoney(txn.amount)}</span>
          <span className="text-ink-muted">{formatDate(new Date(txn.createdAt), timezone, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
        </div>
        {txn.awardedByName && <p className="text-ink-muted">By {txn.awardedByName}</p>}
      </div>
      {canEdit && <div className="hz-dialog-actions"><button type="button" className="hz-button hz-button--primary" onClick={() => setEditing(true)}>Edit</button></div>}
    </Dialog>
  );
}

function EditTransaction({ txn, onClose, onUpdated }: TxnPopupProps) {
  const [reason, setReason] = useState(txn.reason);
  const [amount, setAmount] = useState((Math.abs(txn.amount) / 100).toFixed(2));
  const [photos, setPhotos] = useState<string[]>(getPhotos(txn));
  const [uploading, setUploading] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const path = `/api/sanders-cash/transactions/${txn.id}`;

  const addPhoto = async (file: File) => {
    setUploading(true);
    setPhotoError('');
    try {
      const { url } = await api.upload('/api/uploads', file);
      setPhotos((current) => [...current, url]);
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : 'Could not add this photo.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <FormDialog
      title={`Edit ${txn.reason}`}
      canSave={!uploading && Boolean(reason.trim()) && parseMoney(amount) > 0}
      save={async () => { await api.put(path, { amount: parseMoney(amount) * (txn.amount < 0 ? -1 : 1), reason, photoUrls: photos }); onUpdated(); }}
      remove={{ action: 'Delete', title: `Delete ${txn.reason}?`, message: 'The balance changes as if it never happened. It cannot be undone.', run: async () => { await api.delete(path); onUpdated(); } }}
      onClose={onClose}
    >
      <label className="hz-field">Reason<input className="hz-input" required value={reason} onChange={(event) => setReason(event.target.value)} /></label>
      <label className="hz-field">Amount ({display().currencySymbol})<MoneyInput className="hz-input" value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
      <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void addPhoto(file); event.target.value = ''; }} />
      <div className="flex flex-wrap items-center gap-2">
        {photos.map((url, i) => (
          <div key={url} className="relative">
            <img src={url} alt="" className="size-20 rounded-xl object-cover" />
            <button type="button" data-changes className="hz-photo-remove" aria-label="Remove photo" onClick={() => setPhotos(photos.filter((_, at) => at !== i))}>×</button>
          </div>
        ))}
        <button type="button" className="hz-button" disabled={uploading} onClick={() => fileRef.current?.click()}>{uploading ? 'Uploading…' : 'Add photo'}</button>
      </div>
      {photoError && <p role="alert" className="text-negative">{photoError}</p>}
    </FormDialog>
  );
}
