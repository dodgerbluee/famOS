import { chooseTheme, useTheme, type ThemeChoice } from '../../lib/theme';
import { Segmented } from '../ui/Segmented';
import { Section, SettingRow } from '../ui/SettingRow';

const CHOICES: [ThemeChoice, string][] = [['light', 'Light'], ['dark', 'Dark'], ['system', 'System']];

export function AppearanceTab() {
  const { choice } = useTheme();
  return (
    <Section title="Appearance" intro="Only for this device.">
      <SettingRow title="Theme" about="System follows the light or dark setting of this device.">
        <Segmented label="Theme" name="theme" options={CHOICES} value={choice} onChange={chooseTheme} />
      </SettingRow>
    </Section>
  );
}
