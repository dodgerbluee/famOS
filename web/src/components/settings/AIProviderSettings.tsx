import { useId, useState } from 'react';
import { api } from '../../api/client';
import { invalidateQueriesWithPrefix } from '../../lib/query';
import { FormDialog } from '../ui/FormDialog';
import { SecretInput } from '../ui/SecretInput';
import { Select } from '../ui/Select';
import { TestMessage, type TestResult } from './integrations/SettingsDialog';
import { SourceList } from './integrations/SourceList';

interface AIProvider {
  id: string;
  name: string;
  url: string;
  apiKey: string;
  model: string;
  kind: string;
  active: boolean;
}
interface Discovery { ok: boolean; error?: string; note?: string; models?: string[] }

const PATH = '/api/ai/providers';
const KINDS: Record<string, string> = { ollama: 'Ollama', openai: 'OpenAI-compatible' };

export function AIProviderSettings() {
  return (
    <SourceList<AIProvider>
      path={PATH}
      what="AI providers"
      empty="No providers yet. Horizon then writes no summary of the day."
      status={(provider) => (provider.active ? 'on' : 'off')}
      about={(provider) => `${KINDS[provider.kind] ?? provider.kind} at ${provider.url} · ${provider.model || 'no model chosen'}`}
      actions={(provider, change) => !provider.active && <button type="button" className="hz-button" onClick={() => change({ active: true })}>Use this one</button>}
      test={async (provider) => {
        const models = await api.get<string[]>(`${PATH}/${provider.id}/models`);
        return { ok: true, msg: `Connected, with ${models.length} ${models.length === 1 ? 'model' : 'models'}` };
      }}
      form={(provider, onClose) => <ProviderDialog provider={provider} onClose={onClose} />}
    />
  );
}

function ProviderDialog({ provider, onClose }: { provider: AIProvider | null; onClose: () => void }) {
  const listId = useId();
  const [form, setForm] = useState({ name: provider?.name ?? '', kind: provider?.kind ?? 'ollama', url: provider?.url ?? '', apiKey: '', model: provider?.model ?? '' });
  const [removeKey, setRemoveKey] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);
  const [savedId, setSavedId] = useState(provider?.id);
  const set = (change: Partial<typeof form>) => { setForm({ ...form, ...change }); setResult(null); };

  const test = async () => {
    setTesting(true);
    try {
      const found = provider && !form.apiKey && !removeKey && form.url === provider.url && form.kind === provider.kind
        ? { ok: true, models: await api.get<string[]>(`${PATH}/${provider.id}/models`) }
        : await api.post<Discovery>(`${PATH}/test`, form);
      const names = found.models ?? [];
      setModels(names);
      if (found.ok && !form.model && names.length) setForm({ ...form, model: names[0] });
      setResult({ ok: found.ok, msg: found.ok ? (names.length ? `Connected, with ${names.length} ${names.length === 1 ? 'model' : 'models'}` : 'Connected, but it does not list its models. Type the name of one.') : ('error' in found && found.error) || 'It did not answer.' });
    } catch (err) {
      setResult({ ok: false, msg: err instanceof Error ? err.message : 'It did not answer.' });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    const { apiKey, ...body } = { ...form, name: form.name.trim() || KINDS[form.kind], model: form.model.trim() };
    const id = savedId ?? (await api.post<{ id: string }>(PATH, { ...body, apiKey })).id;
    setSavedId(id);
    await api.put(`${PATH}/${id}`, { ...body, ...(apiKey || removeKey ? { apiKey } : {}), ...(provider ? {} : { active: true }) });
    invalidateQueriesWithPrefix('/api/ai');
  };

  return (
    <FormDialog
      title={provider ? `Edit ${provider.name}` : 'Add an AI provider'}
      description="It writes the summary of the day from the calendar, the weather and the kids’ cash. Those are sent to this address."
      save={save}
      action={provider ? 'Save' : 'Add provider'}
      remove={provider ? { action: 'Remove', title: `Remove ${provider.name}?`, message: 'Horizon stops writing summaries with it and forgets its key.', run: () => api.delete(`${PATH}/${provider.id}`) } : undefined}
      extra={<button type="button" className="hz-button me-auto" disabled={testing || !form.url} onClick={() => void test()}>{testing ? 'Testing…' : 'Test connection'}</button>}
      onClose={onClose}
    >
      <label className="hz-field">Name<input className="hz-input" value={form.name} placeholder={KINDS[form.kind]} onChange={(event) => set({ name: event.target.value })} /></label>
      <div className="hz-field"><span>Kind</span>
        <Select aria-label="Kind" value={form.kind} onValueChange={(kind) => set({ kind })} className="hz-input">
          {Object.entries(KINDS).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
        </Select>
      </div>
      <label className="hz-field">Address<input type="url" required className="hz-input" value={form.url} placeholder={form.kind === 'openai' ? 'https://api.example.com/v1' : 'http://ollama.local:11434'} onChange={(event) => set({ url: event.target.value })} /></label>
      <SecretInput label="API key" saved={Boolean(provider?.apiKey)} value={form.apiKey} onChange={(apiKey) => { setRemoveKey(false); set({ apiKey }); }} onRemove={() => setRemoveKey(true)} help={provider?.apiKey ? undefined : 'Leave blank if it needs none.'} />
      <TestMessage result={result} />
      <label className="hz-field">Model<input className="hz-input" required list={listId} value={form.model} onChange={(event) => setForm({ ...form, model: event.target.value })} /><span>Test the connection to choose from what it offers.</span></label>
      <datalist id={listId}>{models.map((model) => <option key={model} value={model} />)}</datalist>
    </FormDialog>
  );
}
