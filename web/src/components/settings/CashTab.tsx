import { parseMoney } from '../../lib/money';
import { MoneyInput } from '../ui/MoneyInput';
import { display } from '../../lib/display';
import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { invalidateQuery } from '../../lib/query';
import type { RewardPreset } from '../sanders-cash/AwardModal';
import { KidParticipation } from './KidParticipation';

const inputClass = 'w-full min-w-0 rounded-control border border-border-subtle bg-canvas px-3 py-2 text-ink';

export function CashTab() {
  const [currencyName, setCurrencyName] = useState('');
  const [familyName, setFamilyName] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [cashPresets, setCashPresets] = useState<RewardPreset[]>([
    { reason: 'Great job!', amount: 500 },
    { reason: 'Chores done', amount: 500 },
    { reason: 'Being kind', amount: 1000 },
    { reason: 'Good grades', amount: 2000 },
    { reason: 'Helping out', amount: 500 },
  ]);
  const [cashSaving, setCashSaving] = useState(false);
  const [cashSaved, setCashSaved] = useState(false);


  useEffect(() => {
    let mounted = true;
    api.get<Record<string, string>>('/api/settings').then(settings => {
      if (!mounted) return;
      setFamilyName(settings.family_name ?? '');
      setCurrencyName(settings.currency_name ?? '');
      try {
        const presets: unknown = JSON.parse(settings.sanders_cash_presets ?? 'null');
        if (Array.isArray(presets)) setCashPresets(presets);
      } catch {
        // Keep the built-in presets when saved settings cannot be parsed.
      }
      setLoaded(true);
    }).catch(() => { if (mounted) setError('Could not load Cash settings.'); });
    return () => { mounted = false; };
  }, []);

  async function saveCashPresets() {
    setCashSaving(true);
    setCashSaved(false);
    setError('');
    try {
      await api.put('/api/settings', {
        currency_name: currencyName.trim(),
        sanders_cash_presets: JSON.stringify(cashPresets.filter(preset => preset.reason.trim())),
      });
      invalidateQuery('/api/settings');
      setCashSaved(true);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not save Cash settings.');
    } finally {
      setCashSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <KidParticipation feature="cashEnabled" />
      <section className="space-y-4 rounded-card border border-border-subtle bg-panel p-4 sm:p-5">
        {error && <p role="alert" className="text-sm text-negative">{error}</p>}
        <fieldset disabled={!loaded || cashSaving} className="min-w-0 space-y-4 disabled:opacity-65" onChange={() => setCashSaved(false)}>
          <label className="block space-y-1 text-sm text-ink-muted">
            <span>Currency name</span>
            <input value={currencyName} onChange={event => setCurrencyName(event.target.value)} placeholder={familyName ? `${familyName} Cash` : 'Family Cash'} className={inputClass} />
          </label>
        <div className="space-y-4">
          <h3 className="text-lg font-semibold text-ink">Quick Rewards</h3>
          <p className="text-ink-muted text-sm">Configure quick-select reasons and their default amounts for the Award modal.</p>
          <div className="space-y-2">
            {cashPresets.map((preset, i) => (
              <div key={`${loaded}-${cashPresets.length}-${i}`} className="flex items-center gap-2">
                <input
                  type="text"
                  value={preset.reason}
                  onChange={(e) => {
                    const updated = [...cashPresets];
                    updated[i] = { ...updated[i], reason: e.target.value };
                    setCashPresets(updated);
                  }}
                  placeholder="Reason"
                  aria-label={`Reason ${i + 1}`}
                  className={`flex-1 ${inputClass}`}
                />
                <div className="relative w-24 shrink-0">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-muted font-bold">{display().currencySymbol}</span>
                  <MoneyInput
                    aria-label={`Amount for ${preset.reason || `reason ${i + 1}`}`}
                    defaultValue={(preset.amount / 100).toFixed(2)}
                    onChange={(e) => {
                      const updated = [...cashPresets];
                      updated[i] = { ...updated[i], amount: Math.max(0, parseMoney(e.target.value)) };
                      setCashPresets(updated);
                    }}
                    className={`pl-7 ${inputClass}`}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => { setCashSaved(false); setCashPresets(cashPresets.filter((_, j) => j !== i)); }}
                  className="text-negative text-lg min-w-[44px] min-h-[44px] flex items-center justify-center shrink-0"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap justify-end gap-2 border-t border-border-subtle pt-3">
            <button type="button" onClick={() => { setCashSaved(false); setCashPresets([...cashPresets, { reason: '', amount: 500 }]); }} className="min-h-11 rounded-control border border-border px-4 text-sm font-semibold text-ink hover:bg-panel-hover">+ Add Reward</button>
            <button type="button" onClick={saveCashPresets} disabled={!loaded || cashSaving} className="min-h-11 rounded-control bg-brand-strong px-4 text-sm font-semibold text-white disabled:opacity-50">{cashSaving ? 'Saving…' : cashSaved ? 'Saved' : 'Save Rewards'}</button>
          </div>
        </div>
        </fieldset>
      </section>
    </div>
  );
}
