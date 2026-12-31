import { MoneyInput } from '../ui/MoneyInput';
import { display } from '../../lib/display';
import { useState, useRef, useEffect } from 'react';
import { api, type AccountWithMember } from '../../api/client';
import { useCurrencyName } from '../../hooks/useCurrencyName';
import { formatMoney, parseMoney } from '../../lib/money';
import { getDateKey, useTimezone } from '../../lib/timezone';
import { FormDialog } from '../ui/FormDialog';

export interface RewardPreset {
  reason: string;
  amount: number;
}

const DEFAULT_PRESETS: RewardPreset[] = [
  { reason: 'Great job!', amount: 500 },
  { reason: 'Chores done', amount: 500 },
  { reason: 'Being kind', amount: 1000 },
  { reason: 'Good grades', amount: 2000 },
  { reason: 'Helping out', amount: 500 },
];

interface AwardModalProps {
  accounts: AccountWithMember[];
  onAwarded: () => void;
  onClose: () => void;
  defaultDirection?: 'earn' | 'subtract';
}

export function AwardModal({ accounts, onAwarded, onClose, defaultDirection = 'earn' }: AwardModalProps) {
  const currencyName = useCurrencyName();
  const today = getDateKey(new Date(), useTimezone());
  const [selectedKid, setSelectedKid] = useState<string | null>(accounts.length === 1 ? accounts[0].memberId : null);
  const [direction, setDirection] = useState<'earn' | 'subtract'>(defaultDirection);
  const [selectedPreset, setSelectedPreset] = useState<RewardPreset | null>(null);
  const [customAmount, setCustomAmount] = useState('');
  const [detail, setDetail] = useState('');
  const [customReason, setCustomReason] = useState('');
  const [date, setDate] = useState(today);
  const [photos, setPhotos] = useState<{ file: File; preview: string }[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const [presets, setPresets] = useState<RewardPreset[]>(DEFAULT_PRESETS);

  useEffect(() => {
    api.get<Record<string, string>>('/api/settings').then((settings) => {
      if (settings.sanders_cash_presets) {
        try {
          const parsed = JSON.parse(settings.sanders_cash_presets) as RewardPreset[];
          if (parsed.length > 0) setPresets(parsed);
        } catch { /* use defaults */ }
      }
    }).catch(() => { /* the usual reasons do */ });
  }, []);

  const effectiveAmount = selectedPreset?.amount ?? parseMoney(customAmount);
  const effectiveReason = customReason || (selectedPreset ? (detail ? `${selectedPreset.reason} — ${detail}` : selectedPreset.reason) : '');

  const selectedAccount = accounts.find((a) => a.memberId === selectedKid);

  const subtract = direction === 'subtract';
  const save = async () => {
    const photoUrls: string[] = [];
    for (const p of photos) photoUrls.push((await api.upload('/api/uploads', p.file)).url);
    await api.post('/api/sanders-cash/transactions', {
      accountId: selectedAccount!.id,
      amount: subtract ? -effectiveAmount : effectiveAmount,
      type: subtract ? 'adjust' : 'earn',
      reason: effectiveReason,
      photoUrls,
      date: date !== today ? date : '',
    });
    onAwarded();
  };

  return (
    <FormDialog
      title={subtract ? `Take away ${currencyName}` : `Give ${currencyName}`}
      action={`${subtract ? 'Take away' : 'Give'}${effectiveAmount > 0 ? ` ${formatMoney(effectiveAmount)}` : ''}`}
      danger={subtract}
      canSave={effectiveAmount > 0 && Boolean(selectedAccount && effectiveReason)}
      save={save}
      onClose={onClose}
    >
        {/* Direction */}
        <div className="flex gap-2" role="group" aria-label="Give or take away">
          <button type="button" className="hz-button flex-1" aria-pressed={!subtract} onClick={() => setDirection('earn')}>Give</button>
          <button type="button" className="hz-button flex-1" aria-pressed={subtract} onClick={() => setDirection('subtract')}>Take away</button>
        </div>

        {/* Who */}
        {accounts.length > 1 && (
          <div>
            <p className="block text-sm text-ink-muted mb-2">Who</p>
            <div className="flex gap-2 flex-wrap">
              {accounts.map((account) => (
                <button
                  key={account.memberId}
                  type="button"
                  aria-pressed={selectedKid === account.memberId}
                  onClick={() => setSelectedKid(account.memberId)}
                  className={`flex items-center gap-2 px-4 py-3 rounded-xl font-medium transition-all min-h-[48px] ${
                    selectedKid === account.memberId
                      ? 'ring-2 ring-brand bg-brand/10'
                      : 'bg-panel-raised'
                  }`}
                >
                  <div
                    className="w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold text-[#0b1522]"
                    style={{ backgroundColor: account.memberColor }}
                  >
                    {account.memberName[0]}
                  </div>
                  <span className="text-ink">{account.memberName}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Reason presets */}
        <div>
          <p className="block text-sm text-ink-muted mb-2">Reason</p>
          <div className="flex gap-2 flex-wrap">
            {presets.map((p) => (
              <button
                key={p.reason}
                type="button"
                aria-pressed={selectedPreset?.reason === p.reason && !customReason}
                onClick={() => {
                  if (selectedPreset?.reason === p.reason) {
                    setSelectedPreset(null);
                  } else {
                    setSelectedPreset(p);
                    setCustomAmount('');
                    setCustomReason('');
                  }
                }}
                className={`px-3 py-2 rounded-xl text-sm transition-colors min-h-[44px] ${
                  selectedPreset?.reason === p.reason && !customReason
                    ? 'bg-brand-strong text-white'
                    : 'bg-panel-raised text-ink-muted'
                }`}
              >
                {p.reason}{direction === 'earn' && p.amount > 0 ? ` · ${formatMoney(p.amount)}` : ''}
              </button>
            ))}
          </div>
          <input
            type="text"
            aria-label={selectedPreset ? 'Detail' : 'Reason'}
            placeholder={selectedPreset ? 'Add a detail' : 'Or type a reason'}
            value={selectedPreset ? detail : customReason}
            onChange={(e) => {
              if (selectedPreset) {
                setDetail(e.target.value);
              } else {
                setCustomReason(e.target.value);
              }
            }}
            className="hz-input mt-2"
          />
          {selectedPreset && detail && (
            <p className="text-ink-muted text-xs mt-1">{selectedPreset.reason} — {detail}</p>
          )}
        </div>

        {/* Amount */}
        <div>
          <p className="block text-sm text-ink-muted mb-2">Amount</p>
          {selectedPreset && !customAmount ? (
            <div className="flex items-center gap-3">
              <span className="text-ink font-bold text-lg">{formatMoney(selectedPreset.amount)}</span>
              <span className="text-ink-muted text-sm">from preset</span>
              <button
                type="button"
                onClick={() => {
                  setCustomAmount((selectedPreset.amount / 100).toFixed(2));
                  setSelectedPreset({ ...selectedPreset, amount: 0 });
                }}
                className="text-brand-soft text-sm ml-auto"
              >
                Change
              </button>
            </div>
          ) : (
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-muted font-bold text-lg">{display().currencySymbol}</span>
              <MoneyInput
                aria-label="Amount"
                placeholder="0.00"
                value={customAmount}
                onChange={(e) => {
                  setCustomAmount(e.target.value);
                  if (selectedPreset) setSelectedPreset({ ...selectedPreset, amount: 0 });
                }}
                className="w-full bg-panel-raised text-ink rounded-xl pl-7 pr-3 py-3 outline-none font-bold text-lg min-h-[48px] focus:ring-2 focus:ring-brand"
              />
            </div>
          )}
          {selectedAccount && effectiveAmount > 0 && direction === 'subtract' && (
            <p className="text-xs text-ink-muted mt-1.5">
              New balance: {formatMoney(selectedAccount.balance - effectiveAmount)}
            </p>
          )}
        </div>

        {/* Date */}
        <div>
          <label htmlFor="award-modal-date" className="block text-sm text-ink-muted mb-2">Date</label>
          <input id="award-modal-date"
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="hz-input"
          />
        </div>

        {/* Photos */}
        {direction === 'earn' && (
          <div>
            <label htmlFor="award-modal-photos-optional" className="block text-sm text-ink-muted mb-2">Photos</label>
            <input id="award-modal-photos-optional"
              ref={fileRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) {
                  setPhotos([...photos, { file: f, preview: URL.createObjectURL(f) }]);
                }
                if (fileRef.current) fileRef.current.value = '';
              }}
            />
            <div className="flex gap-2 flex-wrap">
              {photos.map((p, i) => (
                <div key={i} className="relative group">
                  <img src={p.preview} alt="Preview" className="w-20 h-20 object-cover rounded-xl" />
                  <button
                    type="button"
                    onClick={() => setPhotos(photos.filter((_, idx) => idx !== i))}
                    className="hz-photo-remove"
                    aria-label="Remove photo"
                  >
                    ×
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="w-20 h-20 flex flex-col items-center justify-center gap-1 bg-panel-raised rounded-xl text-ink-muted text-xs hover:bg-panel-hover transition-colors"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <circle cx="8.5" cy="8.5" r="1.5" />
                  <polyline points="21 15 16 10 5 21" />
                </svg>
                Add
              </button>
            </div>
          </div>
        )}
    </FormDialog>
  );
}
