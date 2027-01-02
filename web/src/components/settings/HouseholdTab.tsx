import { api } from '../../api/client';
import { changeSetting, useSettings } from '../../hooks/useSettingsDraft';
import { invalidateQueriesWithPrefix, useQuery } from '../../lib/query';
import { IDLE } from '../../lib/screensaver';
import { Segmented } from '../ui/Segmented';
import { Select } from '../ui/Select';
import { Section, SettingRow } from '../ui/SettingRow';
import { LoadError, LoadingRows } from '../ui/States';
import { HousePhoto } from './HousePhoto';
import { SettingText } from './SettingText';

const FORMATS = [
  { key: 'display_units', label: 'Temperature and units', about: '°F comes with mph and inches, °C with km/h and mm.', options: [['imperial', '°F'], ['metric', '°C']] },
  { key: 'display_clock', label: 'Clock', about: undefined, options: [['12', '1:30 PM'], ['24', '13:30']] },
  { key: 'display_week_start', label: 'Weeks start on', about: undefined, options: [['saturday', 'Saturday'], ['sunday', 'Sunday'], ['monday', 'Monday']] },
] as const;
const USUAL: Record<string, string> = { display_units: 'imperial', display_clock: '12', display_week_start: 'sunday' };

const TIMEZONES = Intl.supportedValuesOf('timeZone');

const words = (zone: string) => zone.replaceAll('_', ' ');

/** The weather comes from the server in the chosen units. */
async function changeDisplay(key: string, value: string) {
  if (await changeSetting(key, value)) invalidateQueriesWithPrefix('/api/weather');
}

export function HouseholdTab() {
  const { data: saved, error, refetch } = useSettings();
  const { data: config } = useQuery<{ timezone: string }>('/api/config', () => api.get('/api/config'));

  if (!saved) return error ? <LoadError what="these settings" onRetry={refetch} /> : <LoadingRows label="Loading settings" />;
  const zone = saved.display_timezone || config?.timezone || '';
  const idle = saved.screensaver_timeout || '300';
  return (
    <>
      <Section title="Family" intro="These apply to everyone and to every wall screen. Changes are saved right away.">
        <SettingText label="Family name" name="family-name" saved={saved.family_name ?? ''} required onSave={(name) => void changeSetting('family_name', name)} />
      </Section>
      <HousePhoto photo={saved.home_photo ?? ''} sky={saved.home_photo_sky || 'little'} />
      <Section title="Dates and units">
        <div className="hz-rows">
          {FORMATS.map(({ key, label, about, options }) => (
            <SettingRow key={key} title={label} about={about}>
              <Segmented<string> label={label} name={key} options={options} value={saved[key] || USUAL[key]} onChange={(next) => void changeDisplay(key, next)} />
            </SettingRow>
          ))}
          <SettingText label="Currency symbol" name="display_currency_symbol" className="w-20" maxLength={4} required saved={saved.display_currency_symbol || '$'} onSave={(symbol) => void changeDisplay('display_currency_symbol', symbol)} />
          <SettingRow title="Timezone" about="Events and tasks kept in Horizon stay at the time you gave them.">
            <div className="w-full sm:w-64">
              <Select id="display_timezone" aria-label="Timezone" value={zone} onValueChange={(next) => void changeDisplay('display_timezone', next)} className="hz-input">
                {!TIMEZONES.includes(zone) && <option value={zone}>{zone || 'Loading…'}</option>}
                {TIMEZONES.map((one) => <option key={one} value={one}>{words(one)}</option>)}
              </Select>
            </div>
          </SettingRow>
        </div>
      </Section>
      <Section title="Wall screens">
        <div className="hz-rows">
          <SettingRow title="Screensaver" about="Photos come from Immich.">
            <Segmented label="Screensaver" name="screensaver" options={[['photos', 'Photos'], ['clock', 'Large clock']]} value={saved.screensaver_style === 'clock' ? 'clock' : 'photos'} onChange={(next) => void changeSetting('screensaver_style', next)} />
          </SettingRow>
          <SettingRow title="Start the screensaver">
            <div className="w-full sm:w-64">
              <Select aria-label="Start the screensaver" className="hz-input" value={idle} onValueChange={(next) => void changeSetting('screensaver_timeout', next)}>
                {!IDLE.some(([seconds]) => seconds === idle) && <option value={idle}>After {idle} seconds</option>}
                {IDLE.map(([seconds, label]) => <option key={seconds} value={seconds}>{label}</option>)}
              </Select>
            </div>
          </SettingRow>
          <SettingRow title="Home on December 24 and 25">
            <Segmented label="Home on December 24 and 25" name="christmas" options={[['on', 'Christmas scene'], ['off', 'The usual']]} value={saved.display_christmas === 'off' ? 'off' : 'on'} onChange={(next) => void changeDisplay('display_christmas', next)} />
          </SettingRow>
        </div>
      </Section>
    </>
  );
}
