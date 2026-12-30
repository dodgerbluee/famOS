import { useState } from 'react';
import { api } from '../api/client';
import { invalidateQueriesWithPrefix, useQuery } from '../lib/query';
import { toast, toastError } from '../lib/toast';
import { useUnsavedWork } from '../lib/unsaved';

type Values = Record<string, string>;

/** Settings being edited. Only what was changed here is saved, so another screen's changes stay. */
export function useSettingsDraft(defaults: Values = {}) {
  const { data: saved, error, refetch } = useQuery<Values>('/api/settings', () => api.get('/api/settings'));
  const [draft, setDraft] = useState<Values>({});
  const [saving, setSaving] = useState(false);
  const changed = Object.keys(draft).filter((key) => draft[key] !== (saved?.[key] ?? ''));
  useUnsavedWork(changed.length > 0);

  const save = async () => {
    if (!changed.length) return true;
    setSaving(true);
    try {
      await api.put('/api/settings', Object.fromEntries(changed.map((key) => [key, draft[key].trim()])));
      invalidateQueriesWithPrefix('/api/settings');
      toast('Saved', 'success');
      return true;
    } catch (err) {
      toastError(err, 'Could not save. Nothing was changed.');
      return false;
    } finally {
      setSaving(false);
    }
  };

  return {
    ready: Boolean(saved),
    error,
    refetch,
    saving,
    dirty: changed.length > 0,
    save,
    value: (key: string) => draft[key] ?? (saved?.[key] || defaults[key] || ''),
    change: (key: string, value: string) => setDraft((current) => ({ ...current, [key]: value })),
  };
}

export type SettingsDraft = ReturnType<typeof useSettingsDraft>;
