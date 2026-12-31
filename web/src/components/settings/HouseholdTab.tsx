import { useState } from 'react';
import { api } from '../../api/client';
import { useSettings, useSettingsDraft } from '../../hooks/useSettingsDraft';
import { announceDisplayChange } from '../../lib/timezone';
import { invalidateQueriesWithPrefix, useQuery } from '../../lib/query';
import { toast } from '../../lib/toast';
import { screensaverSummary } from '../../lib/screensaver';
import { FormDialog } from '../ui/FormDialog';
import { Select } from '../ui/Select';
import { Section, SettingRow } from '../ui/SettingRow';
import { LoadError, LoadingRows } from '../ui/States';
import { ScreensaverDialog } from './integrations/sections';

const CHOICES = [
  { key: 'display_clock', label: 'Clock', options: [['12', '1:30 PM'], ['24', '13:30']] },
  { key: 'display_units', label: 'Weather units', options: [['imperial', '°F, mph, inches'], ['metric', '°C, km/h, mm']] },
  { key: 'display_week_start', label: 'Weeks start on', options: [['sunday', 'Sunday'], ['monday', 'Monday'], ['saturday', 'Saturday']] },
  { key: 'display_christmas', label: 'Home on December 24 and 25', options: [['on', 'Christmas scene'], ['off', 'The usual Home']] },
] as const;

const TIMEZONES = Intl.supportedValuesOf('timeZone');

const words = (zone: string) => zone.replaceAll('_', ' ');

export function HouseholdTab() {
  const { data: saved, error, refetch } = useSettings();
  const { data: config } = useQuery<{ timezone: string }>('/api/config', () => api.get('/api/config'));
  const [open, setOpen] = useState<'name' | 'display' | 'screensaver' | null>(null);
  const close = () => setOpen(null);

  if (!saved) return error ? <LoadError what="these settings" onRetry={refetch} /> : <LoadingRows label="Loading settings" />;
  return (
    <>
      <Section title="Family" intro="These apply to everyone and to every wall screen.">
        <div className="hz-rows">
          <SettingRow title="Family name" about={saved.family_name || 'Not set'}>
            <button type="button" className="hz-button" aria-label="Edit family name" onClick={() => setOpen('name')}>Edit</button>
          </SettingRow>
          <SettingRow title="Screensaver" about={screensaverSummary(saved)}>
            <button type="button" className="hz-button" aria-label="Edit screensaver" onClick={() => setOpen('screensaver')}>Edit</button>
          </SettingRow>
        </div>
      </Section>
      <Section title="Dates and units" action={<button type="button" className="hz-button" aria-label="Edit dates and units" onClick={() => setOpen('display')}>Edit</button>}>
        <div className="hz-rows">
          {CHOICES.map(({ key, label, options }) => <SettingRow key={key} title={label} about={(options.find(([id]) => id === saved[key]) ?? options[0])[1]} />)}
          <SettingRow title="Currency symbol" about={saved.display_currency_symbol || '$'} />
          <SettingRow title="Timezone" about={words(saved.display_timezone || config?.timezone || '')} />
        </div>
      </Section>
      {open === 'name' && <NameDialog onClose={close} />}
      {open === 'screensaver' && <ScreensaverDialog onClose={close} />}
      {open === 'display' && <DisplayDialog zone={config?.timezone ?? ''} onClose={close} />}
    </>
  );
}

function NameDialog({ onClose }: { onClose: () => void }) {
  const draft = useSettingsDraft();
  return (
    <FormDialog size="small" title="Family name" save={draft.save} canSave={draft.ready} onClose={onClose}>
      <label className="hz-field">Family name<input className="hz-input" required value={draft.value('family_name')} onChange={(event) => draft.change('family_name', event.target.value)} /></label>
    </FormDialog>
  );
}

function DisplayDialog({ zone, onClose }: { zone: string; onClose: () => void }) {
  const draft = useSettingsDraft();
  const save = async () => {
    await draft.save();
    toast('Saved for every screen', 'success');
    invalidateQueriesWithPrefix('/api/weather');
    announceDisplayChange();
  };
  return (
    <FormDialog title="Dates and units" save={save} canSave={draft.ready} onClose={onClose}>
      <div className="grid gap-4 sm:grid-cols-2">
        {CHOICES.map(({ key, label, options }) => (
          <div key={key} className="hz-field"><span>{label}</span>
            <Select aria-label={label} value={draft.value(key) || options[0][0]} onValueChange={(next) => draft.change(key, next)} className="hz-input">
              {options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
            </Select>
          </div>
        ))}
        <label className="hz-field">Currency symbol
          <input className="hz-input" maxLength={4} placeholder="$" value={draft.value('display_currency_symbol')} onChange={(event) => draft.change('display_currency_symbol', event.target.value)} />
        </label>
        <div className="hz-field"><span>Timezone</span>
          <Select aria-label="Timezone" value={draft.value('display_timezone') || zone} onValueChange={(next) => draft.change('display_timezone', next)} className="hz-input">
            {!TIMEZONES.includes(zone) && <option value={zone}>{zone || 'Loading…'}</option>}
            {TIMEZONES.map((one) => <option key={one} value={one}>{words(one)}</option>)}
          </Select>
          <span>Events and tasks kept in Horizon stay at the time you gave them.</span>
        </div>
      </div>
    </FormDialog>
  );
}
