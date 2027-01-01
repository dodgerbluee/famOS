import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../../api/client';
import { SAVED_SECRET, type SettingsDraft } from '../../../hooks/useSettingsDraft';
import { invalidateQueriesWithPrefix, useQuery } from '../../../lib/query';
import { SettingField, SettingsForm, type TestResult } from './SettingsForm';

const PATH = '/api/smart/connection';

/** Saved apart from the other services, and only an admin sees it. */
export function HomeAssistantForm() {
  const { data, error, refetch } = useQuery<{ url: string; connected: boolean }>('/api/smart/settings', () => api.get('/api/smart/settings'));
  const [typed, setTyped] = useState<Record<string, string>>({});
  const saved = (key: string) => (key === 'url' ? data?.url : data?.connected && SAVED_SECRET) || '';
  const value = (key: string) => typed[key] ?? saved(key);
  const keys = Object.keys(typed).filter((key) => typed[key] !== saved(key));
  const refresh = async () => {
    await refetch();
    for (const path of ['smart:', '/api/config']) invalidateQueriesWithPrefix(path);
    setTyped({});
  };
  const body = () => ({ url: value('url').trim(), token: value('token') === SAVED_SECRET ? '' : value('token').trim() });
  const draft: SettingsDraft = {
    ready: Boolean(data), error, refetch, dirty: keys.length > 0, saved, value,
    changes: () => Object.fromEntries(keys.map((key) => [key, typed[key]])),
    save: async () => { await api.put(PATH, body()); await refresh(); },
    reset: () => setTyped({}),
    change: (key, next) => setTyped((current) => ({ ...current, [key]: next })),
  };
  return (
    <SettingsForm
      title="Home Assistant" on={Boolean(data?.connected)} draft={draft}
      about={<>Lights, sensors and rooms on the <Link className="text-brand-soft underline" to="/smart">Smart</Link> page, where you also set up rooms and devices.</>}
      test={() => api.post<TestResult>(`${PATH}/test`, body())}
      disconnect={data?.connected ? { title: 'Disconnect Home Assistant?', message: 'Its address and token, and the rooms and names you gave to devices, are deleted. Nothing changes in Home Assistant.', run: async () => { await api.delete(PATH); await refresh(); } } : undefined}
    >
      <SettingField draft={draft} name="url" label="Address" type="url" placeholder="https://home.example.org" help={data?.connected ? 'Another address needs the token again, and forgets the rooms and names you gave to devices.' : 'As the Horizon server reaches it.'} />
      <SettingField draft={draft} name="token" label="Access token" type="password" autoComplete="new-password" help="A long-lived one, from the Security tab of your Home Assistant profile." />
    </SettingsForm>
  );
}
