import { chooseTheme, useTheme, type ThemeChoice } from '../../lib/theme';
import { Section, SettingRow } from '../ui/SettingRow';

const CHOICES: [ThemeChoice, string][] = [['light', 'Light'], ['dark', 'Dark'], ['system', 'System']];

export function AppearanceTab() {
  const { choice } = useTheme();
  return (
    <Section title="Appearance" intro="Only for this device.">
      <SettingRow title="Theme" about="System follows the light or dark setting of this device.">
        <div role="group" aria-label="Theme" className="flex flex-wrap gap-2">
          {CHOICES.map(([id, label]) => <button key={id} type="button" className="hz-button" aria-pressed={choice === id} onClick={() => chooseTheme(id)}>{label}</button>)}
        </div>
      </SettingRow>
    </Section>
  );
}
