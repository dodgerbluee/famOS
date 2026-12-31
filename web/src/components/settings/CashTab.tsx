import { useState } from 'react';
import { useSettings, useSettingsDraft, saveSettings } from '../../hooks/useSettingsDraft';
import { display } from '../../lib/display';
import { parseMoney } from '../../lib/money';
import type { RewardPreset } from '../sanders-cash/AwardModal';
import { FormDialog } from '../ui/FormDialog';
import { MoneyInput } from '../ui/MoneyInput';
import { Section, SettingRow } from '../ui/SettingRow';
import { LoadError, LoadingRows } from '../ui/States';
import { KidParticipation } from './KidParticipation';

const USUAL: RewardPreset[] = [
  { reason: 'Great job!', amount: 500 },
  { reason: 'Chores done', amount: 500 },
  { reason: 'Being kind', amount: 1000 },
  { reason: 'Good grades', amount: 2000 },
  { reason: 'Helping out', amount: 500 },
];

function readPresets(raw: string | undefined): RewardPreset[] {
  try {
    const presets: unknown = JSON.parse(raw || 'null');
    return Array.isArray(presets) ? presets : USUAL;
  } catch {
    return USUAL;
  }
}

const money = (cents: number) => `${display().currencySymbol}${(cents / 100).toFixed(2)}`;

export function CashTab() {
  const { data: saved, error, refetch } = useSettings();
  const [open, setOpen] = useState<'name' | number | 'new' | null>(null);
  const close = () => setOpen(null);
  const presets = readPresets(saved?.sanders_cash_presets);

  if (!saved) return error ? <LoadError what="Cash settings" onRetry={refetch} /> : <LoadingRows label="Loading Cash settings" />;
  const usualName = saved.family_name ? `${saved.family_name} Cash` : 'Family Cash';
  return (
    <>
      <Section title="Cash">
        <SettingRow title="Currency name" about={saved.currency_name || usualName}>
          <button type="button" className="hz-button" aria-label="Edit currency name" onClick={() => setOpen('name')}>Edit</button>
        </SettingRow>
      </Section>
      <KidParticipation feature="cashEnabled" />
      <Section title="Quick rewards" intro="Reasons to choose from when you give cash, with their usual amounts." action={<button type="button" className="hz-button" onClick={() => setOpen('new')}>Add quick reward</button>}>
        {presets.length === 0 && <p className="py-3 text-ink-muted">No quick rewards. You can still type a reason and an amount.</p>}
        <div className="hz-rows">
          {presets.map((preset, i) => (
            <SettingRow key={`${i}-${preset.reason}`} title={preset.reason} about={money(preset.amount)}>
              <button type="button" className="hz-button" aria-label={`Edit ${preset.reason}`} onClick={() => setOpen(i)}>Edit</button>
            </SettingRow>
          ))}
        </div>
      </Section>
      {open === 'name' && <NameDialog usual={usualName} onClose={close} />}
      {(open === 'new' || typeof open === 'number') && <PresetDialog presets={presets} at={open === 'new' ? presets.length : open} onClose={close} />}
    </>
  );
}

function NameDialog({ usual, onClose }: { usual: string; onClose: () => void }) {
  const draft = useSettingsDraft();
  return (
    <FormDialog size="small" title="Currency name" save={draft.save} canSave={draft.ready} onClose={onClose}>
      <label className="hz-field">Name<input className="hz-input" placeholder={usual} value={draft.value('currency_name')} onChange={(event) => draft.change('currency_name', event.target.value)} /><span>Leave blank to use the family name.</span></label>
    </FormDialog>
  );
}

function PresetDialog({ presets, at, onClose }: { presets: RewardPreset[]; at: number; onClose: () => void }) {
  const preset = presets[at] as RewardPreset | undefined;
  const [reason, setReason] = useState(preset?.reason ?? '');
  const [amount, setAmount] = useState(preset?.amount ?? 500);
  const store = (next: RewardPreset[]) => saveSettings({ sanders_cash_presets: JSON.stringify(next) });
  return (
    <FormDialog
      size="small"
      title={preset ? `Edit ${preset.reason}` : 'Add a quick reward'}
      action={preset ? 'Save' : 'Add quick reward'}
      canSave={Boolean(reason.trim())}
      save={() => store([...presets.slice(0, at), { reason: reason.trim(), amount }, ...presets.slice(at + 1)])}
      remove={preset && { action: 'Remove', title: `Remove ${preset.reason}?`, message: 'Cash that was given for it stays.', run: () => store(presets.filter((_, i) => i !== at)) }}
      onClose={onClose}
    >
      <label className="hz-field">Reason<input className="hz-input" required value={reason} onChange={(event) => setReason(event.target.value)} /></label>
      <label className="hz-field">Usual amount ({display().currencySymbol})<MoneyInput className="hz-input" defaultValue={(amount / 100).toFixed(2)} onChange={(event) => setAmount(Math.max(0, parseMoney(event.target.value)))} /></label>
    </FormDialog>
  );
}
