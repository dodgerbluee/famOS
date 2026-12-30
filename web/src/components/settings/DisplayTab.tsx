import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { announceDisplayChange } from '../../lib/timezone';
import { toast, toastError } from '../../lib/toast';
import { invalidateQueriesWithPrefix } from '../../lib/query';
import { Select } from '../ui/Select';

const CHOICES = [
  { key: 'display_clock', label: 'Clock', options: [['12', '1:30 PM'], ['24', '13:30']] },
  { key: 'display_units', label: 'Weather', options: [['imperial', '°F, mph, inches'], ['metric', '°C, km/h, mm']] },
  { key: 'display_week_start', label: 'Weeks start on', options: [['sunday', 'Sunday'], ['monday', 'Monday'], ['saturday', 'Saturday']] },
  { key: 'display_christmas', label: 'Christmas on Home, December 24 and 25', options: [['on', 'Christmas scene'], ['off', 'The usual Home']] },
] as const;

const TIMEZONES = Intl.supportedValuesOf('timeZone');

export function DisplayTab() {
  const [saved, setSaved] = useState<Record<string, string>>();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [serverZone, setServerZone] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let mounted = true;
    Promise.all([api.get<Record<string, string>>('/api/settings'), api.get<{ timezone: string }>('/api/config')]).then(([settings, config]) => {
      if (!mounted) return;
      setSaved(settings);
      setServerZone(config.timezone);
    }, () => { if (mounted) setError('Could not load these settings.'); });
    return () => { mounted = false; };
  }, []);

  const value = (key: string, fallback: string) => draft[key] ?? (saved?.[key] || fallback);
  const change = (key: string, next: string) => setDraft((current) => ({ ...current, [key]: next }));

  async function save() {
    setSaving(true);
    try {
      await api.put('/api/settings', draft);
      toast('Saved for every screen', 'success');
      if (draft.display_timezone) setServerZone(draft.display_timezone);
      setSaved((current) => ({ ...current, ...draft }));
      setDraft({});
      invalidateQueriesWithPrefix('/api/weather');
      announceDisplayChange();
    } catch (err) {
      toastError(err, 'Could not save these settings.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="rounded-card border border-border-subtle bg-panel p-4 sm:p-5">
      <h2 className="text-lg font-semibold text-ink">Display</h2>
      <p className="mt-1 text-sm text-ink-muted">These apply to everyone and to every wall screen.</p>
      {error && <p role="alert" className="mt-3 text-sm text-negative">{error}</p>}
      <fieldset disabled={!saved || saving} className="mt-4 grid min-w-0 gap-4 disabled:opacity-65 sm:grid-cols-2">
        {CHOICES.map(({ key, label, options }) => (
          <label key={key} className="hz-field">{label}
            <Select value={value(key, options[0][0])} onValueChange={(next) => change(key, next)} className="w-full px-3">
              {options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
            </Select>
          </label>
        ))}
        <label className="hz-field">Currency symbol
          <input className="hz-input" maxLength={4} value={value('display_currency_symbol', '$')} onChange={(event) => change('display_currency_symbol', event.target.value)} />
        </label>
        <label className="hz-field">Timezone
          <Select value={value('display_timezone', serverZone)} onValueChange={(next) => change('display_timezone', next)} className="w-full px-3">
            {!TIMEZONES.includes(serverZone) && <option value={serverZone}>{serverZone || 'Loading…'}</option>}
            {TIMEZONES.map((zone) => <option key={zone} value={zone}>{zone.replaceAll('_', ' ')}</option>)}
          </Select>
          <span className="text-xs font-normal text-ink-muted">Events and tasks kept in Horizon stay at the time you gave them.</span>
        </label>
      </fieldset>
      <button type="button" className="hz-button hz-button--primary mt-4" disabled={saving || Object.keys(draft).length === 0} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</button>
    </section>
  );
}
