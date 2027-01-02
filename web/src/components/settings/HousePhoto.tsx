import { useState } from 'react';
import { api } from '../../api/client';
import { useHousePhoto } from '../../hooks/useHousePhoto';
import { changeSetting } from '../../hooks/useSettingsDraft';
import { toastError } from '../../lib/toast';
import { Segmented } from '../ui/Segmented';
import { Section, SettingRow } from '../ui/SettingRow';

export function HousePhoto() {
  const { photo, fromSmart, sky } = useHousePhoto();
  const [saving, setSaving] = useState(false);

  const choose = async (file: File) => {
    setSaving(true);
    try {
      const { url } = await api.upload('/api/uploads', file);
      await changeSetting('home_photo', url);
    } catch (err) {
      toastError(err, 'Could not save this photo.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Section title="Home">
      <div className="hz-rows">
        <SettingRow
          media={photo ? <img src={photo} alt="" className="h-12 w-20 rounded-md object-cover" /> : undefined}
          title="House photo"
          about={fromSmart ? 'This is the picture from Smart. Choose another one here if you like.' : 'Fills Home, and shows softly behind the other pages. A wide photo taken at night works best.'}
        >
          <label className="hz-button cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-brand">
            {saving ? 'Saving…' : photo ? 'Change photo' : 'Add photo'}
            <input
              type="file"
              accept="image/*"
              aria-label={photo ? 'Change the house photo' : 'Add a house photo'}
              className="sr-only"
              disabled={saving}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file) void choose(file);
              }}
            />
          </label>
          {photo && !fromSmart && <button type="button" className="hz-button hz-button--ghost" disabled={saving} onClick={() => void changeSetting('home_photo', '')}>Remove photo</button>}
        </SettingRow>
        {photo && (
          <SettingRow title="Sky above the house" about="Less sky moves the house up.">
            <Segmented<string> label="Sky above the house" name="home_photo_sky" options={[['all', 'All of it'], ['some', 'Some'], ['little', 'A little']]} value={sky} onChange={(next) => void changeSetting('home_photo_sky', next)} />
          </SettingRow>
        )}
      </div>
    </Section>
  );
}
