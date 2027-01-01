import { useState } from 'react';
import { api } from '../api/client';
import { invalidateQueriesWithPrefix, setQueryData, updateQueryData, useQuery } from '../lib/query';
import { toast, toastError } from '../lib/toast';

type Values = Record<string, string>;

/** What the server sends in place of a password or key that it has. */
export const SAVED_SECRET = '********';

export function useSettings() {
  return useQuery<Values>('/api/settings', () => api.get('/api/settings'));
}

export async function saveSettings(values: Values) {
  await api.put('/api/settings', values);
  invalidateQueriesWithPrefix('/api/settings');
  invalidateQueriesWithPrefix('/api/config');
}

/** Saves one choice as soon as it is made, and says so. False when it did not work. */
export async function changeSetting(key: string, value: string) {
  updateQueryData<Values>('/api/settings', (saved) => ({ ...saved, [key]: value }));
  try {
    await saveSettings({ [key]: value });
    toast('Saved', 'success');
    return true;
  } catch (err) {
    invalidateQueriesWithPrefix('/api/settings');
    toastError(err, 'Could not save this change.');
    return false;
  }
}

/** Settings being edited. Only what was changed here is saved, so another screen's changes stay. */
export function useSettingsDraft(defaults: Values = {}) {
  const { data: saved, error, refetch } = useSettings();
  const [draft, setDraft] = useState<Values>({});
  const changed = Object.keys(draft).filter((key) => draft[key] !== (saved?.[key] ?? ''));

  const changes = () => Object.fromEntries(changed.map((key) => [key, draft[key].trim()]));

  return {
    ready: Boolean(saved),
    error,
    refetch,
    dirty: changed.length > 0,
    /** What was typed and is not saved yet. */
    changes,
    /** Throws when it did not work. */
    save: async () => {
      if (!changed.length) return;
      await saveSettings(changes());
      // Read before the form lets go of what was typed, so it does not show the old values for a moment.
      await api.get<Values>('/api/settings').then((now) => setQueryData('/api/settings', now)).catch(() => {});
      setDraft({});
    },
    reset: () => setDraft({}),
    saved: (key: string) => saved?.[key] ?? '',
    value: (key: string) => draft[key] ?? (saved?.[key] || defaults[key] || ''),
    change: (key: string, value: string) => setDraft((current) => ({ ...current, [key]: value })),
  };
}

export type SettingsDraft = ReturnType<typeof useSettingsDraft>;
