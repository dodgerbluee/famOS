import { MoneyInput } from '../ui/MoneyInput';
import { display } from '../../lib/display';
import { useRef, useState } from 'react';
import { api, type TransactionWithNames } from '../../api/client';
import { getPhotos } from '../../lib/transactionPhotos';
import { parseMoney, signedMoney } from '../../lib/money';
import { formatDate, useTimezone } from '../../lib/timezone';
import { Dialog } from '../ui/Dialog';

interface TxnPopupProps {
  txn: TransactionWithNames;
  canEdit: boolean;
  onClose: () => void;
  onUpdated: () => void;
}

export function TransactionDialog({ txn, canEdit, onClose, onUpdated }: TxnPopupProps) {
  const timezone = useTimezone();
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState(txn.reason);
  const [amountStr, setAmountStr] = useState((Math.abs(txn.amount) / 100).toFixed(2));
  const [photos, setPhotos] = useState<string[]>(getPhotos(txn));
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const handleSave = async () => {
    if (parseMoney(amountStr) <= 0 || !reason.trim()) {
      setError('Enter a reason and an amount.');
      return;
    }
    setError('');
    setSaving(true);
    try {
      const newAmount = parseMoney(amountStr) * (txn.amount < 0 ? -1 : 1);
      await api.put(`/api/sanders-cash/transactions/${txn.id}`, { amount: newAmount, reason, photoUrls: photos });
      onUpdated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save this.');
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await api.delete(`/api/sanders-cash/transactions/${txn.id}`);
      onUpdated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete this.');
      setDeleting(false);
    }
  };

  const handlePhotoUpload = async (file: File) => {
    setUploading(true);
    try {
      const result = await api.upload('/api/uploads', file);
      setPhotos([...photos, result.url]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add this photo.');
    }
    setUploading(false);
  };

  const removePhoto = (index: number) => {
    setPhotos(photos.filter((_, i) => i !== index));
  };

  return (
    <Dialog title={txn.amount > 0 ? 'Award' : txn.type === 'spend' ? 'Reward' : 'Adjustment'} onClose={onClose}>
      <div className="space-y-4">
        <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) handlePhotoUpload(f); if (fileRef.current) fileRef.current.value = ''; }} />

        {/* Photo display */}
        {photos.length > 0 && (
          <div className="flex gap-2 flex-wrap">
            {photos.map((url, i) => (
              <div key={i} className="relative group">
                <img src={url} alt="" className="w-20 h-20 rounded-xl object-cover" />
                {editing && (
                  <button
                    type="button"
                    onClick={() => removePhoto(i)}
                    className="hz-photo-remove"
                    aria-label="Remove photo"
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {editing ? (
          <>
            <button type="button" onClick={() => fileRef.current?.click()} disabled={uploading} className="flex items-center gap-2 px-4 py-3 bg-panel-raised rounded-xl text-ink-muted text-sm min-h-[48px] w-full">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8.5" cy="8.5" r="1.5" /><polyline points="21 15 16 10 5 21" /></svg>
              {uploading ? 'Uploading...' : 'Add Photo'}
            </button>
            <div>
              <label htmlFor="txn-reason" className="block text-sm text-ink-muted mb-1">Reason</label>
              <input id="txn-reason" type="text" value={reason} onChange={(e) => setReason(e.target.value)} className="w-full bg-panel-raised text-ink rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-brand" />
            </div>
            <div>
              <label htmlFor="txn-amount" className="block text-sm text-ink-muted mb-1">Amount</label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-muted font-bold">{display().currencySymbol}</span>
                <MoneyInput id="txn-amount" value={amountStr} onChange={(e) => setAmountStr(e.target.value)} className="w-full bg-panel-raised text-ink rounded-lg pl-7 pr-4 py-3 outline-none focus:ring-2 focus:ring-brand font-bold" />
              </div>
            </div>
            <div className="flex gap-2">
              <button onClick={handleSave} disabled={saving} className="flex-1 bg-positive text-canvas font-bold py-3 rounded-xl min-h-[48px] disabled:opacity-50">
                {saving ? 'Saving...' : 'Save'}
              </button>
              <button onClick={() => setEditing(false)} className="px-4 py-3 rounded-xl text-ink-muted font-medium min-h-[48px]">Cancel</button>
            </div>
          </>
        ) : (
          <>
            <p className="text-ink text-lg">{txn.reason}</p>
            <div className="flex items-center justify-between">
              <span className={`font-bold text-2xl ${txn.amount > 0 ? 'text-positive' : 'text-negative'}`}>
                {signedMoney(txn.amount)}
              </span>
              <span className="text-ink-muted text-sm">
                {formatDate(new Date(txn.createdAt), timezone, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })}
              </span>
            </div>
            {txn.awardedByName && <p className="text-ink-muted text-sm">By {txn.awardedByName}</p>}
            {canEdit && <button type="button" className="hz-button" onClick={() => setEditing(true)}>Edit</button>}
          </>
        )}

        {error && <p role="alert" className="text-sm text-negative">{error}</p>}
        {canEdit && <div className="pt-2 border-t border-panel-hover">
          {confirmDelete ? (
            <div className="flex items-center justify-between">
              <p className="text-sm text-ink-muted">Delete this entry? Balance will be adjusted.</p>
              <div className="flex gap-2">
                <button onClick={handleDelete} disabled={deleting} className="text-negative text-sm font-medium px-3 py-2 min-h-[44px] disabled:opacity-50">
                  {deleting ? 'Deleting...' : 'Yes, Delete'}
                </button>
                <button onClick={() => setConfirmDelete(false)} className="text-ink-muted text-sm px-3 py-2 min-h-[44px]">Cancel</button>
              </div>
            </div>
          ) : (
            <button onClick={() => setConfirmDelete(true)} className="text-negative text-sm px-1 py-2 min-h-[44px]">Delete Entry</button>
          )}
        </div>}
      </div>
    </Dialog>
  );
}
