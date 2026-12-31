import { useState } from 'react';
import { api } from '../api/client';
import { invalidateQueriesWithPrefix, useQuery } from '../lib/query';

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

/** Settings being edited. Only what was changed here is saved, so another screen's changes stay. */
export function useSettingsDraft(defaults: Values = {}) {
  const { data: saved, error, refetch } = useSettings();
  const [draft, setDraft] = useState<Values>({});
  const changed = Object.keys(draft).filter((key) => draft[key] !== (saved?.[key] ?? ''));

  return {
    ready: Boolean(saved),
    error,
    refetch,
    dirty: changed.length > 0,
    /** Throws when it did not work. */
    save: async () => {
      if (changed.length) await saveSettings(Object.fromEntries(changed.map((key) => [key, draft[key].trim()])));
    },
    saved: (key: string) => saved?.[key] ?? '',
    value: (key: string) => draft[key] ?? (saved?.[key] || defaults[key] || ''),
    change: (key: string, value: string) => setDraft((current) => ({ ...current, [key]: value })),
  };
}

export type SettingsDraft = ReturnType<typeof useSettingsDraft>;
