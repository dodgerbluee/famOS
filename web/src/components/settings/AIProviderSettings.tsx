import { Select } from '../ui/Select';
import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { toastError } from '../../lib/toast';

interface AIProvider {
  id: string;
  name: string;
  url: string;
  apiKey: string;
  model: string;
  kind: string;
  active: boolean;
}

type ProviderKind = 'ollama' | 'openai';

const KIND_LABELS: Record<ProviderKind, string> = {
  ollama: 'Ollama',
  openai: 'OpenAI-compatible',
};

interface TestResult {
  ok: boolean;
  error?: string;
  note?: string;
  models?: string[];
}

export function AIProviderSettings() {
  const [providers, setProviders] = useState<AIProvider[]>([]);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newKind, setNewKind] = useState<ProviderKind>('ollama');
  const [newUrl, setNewUrl] = useState('');
  const [newApiKey, setNewApiKey] = useState('');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [selectedModel, setSelectedModel] = useState('');
  const [saving, setSaving] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editModels, setEditModels] = useState<string[]>([]);
  const [editModelValue, setEditModelValue] = useState('');
  const [editLoading, setEditLoading] = useState(false);

  const load = () => {
    api.get<AIProvider[]>('/api/ai/providers').then(setProviders).catch((error) => toastError(error, 'Could not load AI providers.'));
  };

  useEffect(load, []);

  const testConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.post<TestResult>('/api/ai/providers/test', {
        url: newUrl,
        apiKey: newApiKey,
        kind: newKind,
      });
      setTestResult(res);
      if (res.ok && res.models && res.models.length > 0) {
        setSelectedModel(res.models[0]);
      }
    } catch (e) {
      setTestResult({ ok: false, error: e instanceof Error ? e.message : 'Connection failed' });
    } finally {
      setTesting(false);
    }
  };

  const saveProvider = async () => {
    setSaving(true);
    try {
      const { id } = await api.post<{ id: string }>('/api/ai/providers', {
        name: newName || 'AI Provider',
        url: newUrl,
        apiKey: newApiKey,
        kind: newKind,
      });
      const active = true;
      await api.put(`/api/ai/providers/${id}`, { model: selectedModel, active });
      resetForm();
      load();
    } catch { /* ignore */ } finally {
      setSaving(false);
    }
  };

  const resetForm = () => {
    setAdding(false);
    setNewName('');
    setNewKind('ollama');
    setNewUrl('');
    setNewApiKey('');
    setTestResult(null);
    setSelectedModel('');
  };

  const toggleActive = async (id: string, active: boolean) => {
    await api.put(`/api/ai/providers/${id}`, { active });
    load();
  };

  const deleteProvider = async (id: string) => {
    await api.delete(`/api/ai/providers/${id}`);
    load();
  };

  const startEditModel = async (id: string, current: string) => {
    setEditingId(id);
    setEditModelValue(current);
    setEditLoading(true);
    try {
      const models = await api.get<string[]>(`/api/ai/providers/${id}/models`);
      setEditModels(models);
    } catch {
      setEditModels([]);
    } finally {
      setEditLoading(false);
    }
  };

  const saveModel = async (id: string, model: string) => {
    await api.put(`/api/ai/providers/${id}`, { model });
    setEditingId(null);
    load();
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium text-brand-soft uppercase tracking-wide">AI Provider</h3>
        {!adding && (
          <button
            onClick={() => setAdding(true)}
            className="bg-brand-strong text-white text-sm px-4 py-2 rounded-xl font-medium active:scale-95 transition-transform"
          >
            + Add Provider
          </button>
        )}
      </div>

      {providers.map((p) => (
        <div key={p.id} className="bg-panel-hover rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-ink font-medium">
                {p.name}
                <span className="ml-2 text-ink-muted text-xs bg-panel px-2 py-0.5 rounded-lg">
                  {KIND_LABELS[p.kind as ProviderKind] ?? p.kind}
                </span>
              </p>
              <p className="text-ink-muted text-xs">{p.url}</p>
            </div>
            <div className="flex items-center gap-2">
              {p.active ? (
                <span className="text-positive text-xs font-medium bg-positive/10 px-2 py-1 rounded-lg">Active</span>
              ) : (
                <button
                  onClick={() => toggleActive(p.id, true)}
                  className="text-ink-muted text-xs px-2 py-1 rounded-lg border border-panel-raised hover:text-ink"
                >
                  Set Active
                </button>
              )}
              <button
                onClick={() => deleteProvider(p.id)}
                className="text-negative text-xs font-medium"
              >
                Remove
              </button>
            </div>
          </div>

          {editingId === p.id ? (
            <div className="flex gap-2 items-center">
              {editLoading ? (
                <span className="text-ink-muted text-sm">Loading models...</span>
              ) : (
                <>
                  <input
                    type="text"
                    value={editModelValue}
                    onChange={(e) => setEditModelValue(e.target.value)}
                    list={`ai-edit-model-options-${p.id}`}
                    placeholder="model name"
                    className="flex-1 bg-panel text-ink rounded-lg px-3 py-2 text-sm outline-none"
                  />
                  <datalist id={`ai-edit-model-options-${p.id}`}>
                    {editModels.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                  <button
                    onClick={() => saveModel(p.id, editModelValue)}
                    disabled={!editModelValue}
                    className="text-positive text-sm disabled:opacity-50"
                  >
                    Save
                  </button>
                  <button onClick={() => setEditingId(null)} className="text-ink-muted text-sm">
                    Cancel
                  </button>
                </>
              )}
            </div>
          ) : (
            <div className="flex items-center justify-between">
              <p className="text-ink-muted text-sm">
                Model: <span className="text-ink">{p.model || 'not set'}</span>
              </p>
              <button
                onClick={() => startEditModel(p.id, p.model)}
                className="text-brand-soft text-xs font-medium"
              >
                Change Model
              </button>
            </div>
          )}
        </div>
      ))}

      {providers.length === 0 && !adding && (
        <p className="text-ink-muted text-sm text-center py-4">No AI providers configured</p>
      )}

      {adding && (
        <div className="bg-panel-hover rounded-xl p-4 space-y-3">
          <div>
            <label htmlFor="a-i-provider-settings-name" className="block text-sm text-ink-muted mb-1">Name</label>
            <input id="a-i-provider-settings-name"
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. Ollama, Strata, Open WebUI"
              className="w-full bg-panel text-ink rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-brand"
            />
          </div>

          <div>
            <p className="block text-sm text-ink-muted mb-1">Provider Type</p>
            <Select aria-label="Provider Type"
              value={newKind}
              onValueChange={(value) => { setNewKind(value as ProviderKind); setTestResult(null); }}
              className="w-full bg-panel text-ink rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-brand"
            >
              <option value="ollama">Ollama (or Open WebUI proxy)</option>
              <option value="openai">OpenAI-compatible API (OpenAI, Strata, vLLM, ...)</option>
            </Select>
          </div>

          <div>
            <label htmlFor="a-i-provider-settings-url" className="block text-sm text-ink-muted mb-1">URL</label>
            <input id="a-i-provider-settings-url"
              type="url"
              value={newUrl}
              onChange={(e) => { setNewUrl(e.target.value); setTestResult(null); }}
              placeholder={newKind === 'openai' ? 'https://api.example.com/v1' : 'http://localhost:11434'}
              className="w-full bg-panel text-ink rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-brand"
            />
          </div>

          <div>
            <label htmlFor="a-i-provider-settings-api-key" className="block text-sm text-ink-muted mb-1">API Key</label>
            <input id="a-i-provider-settings-api-key"
              type="password"
              value={newApiKey}
              onChange={(e) => { setNewApiKey(e.target.value); setTestResult(null); }}
              placeholder="Optional — leave blank if not required"
              autoComplete="off"
              className="w-full bg-panel text-ink rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-brand"
            />
          </div>

          <button
            onClick={testConnection}
            disabled={testing || !newUrl}
            className="bg-panel text-ink px-4 py-2 rounded-xl font-medium min-h-[48px] active:scale-95 transition-transform disabled:opacity-50"
          >
            {testing ? 'Testing...' : 'Test Connection'}
          </button>

          {testResult && !testResult.ok && (
            <p className="text-negative text-sm">{testResult.error}</p>
          )}

          {testResult?.ok && (
            <div className="space-y-2">
              <p className="text-positive text-sm">
                {testResult.models && testResult.models.length > 0
                  ? `Connected — ${testResult.models.length} model(s) available`
                  : (testResult.note || 'Connected')}
              </p>
              <div>
                <label htmlFor="a-i-provider-settings-model" className="block text-sm text-ink-muted mb-1">Model</label>
                <input id="a-i-provider-settings-model"
                  type="text"
                  value={selectedModel}
                  onChange={(e) => setSelectedModel(e.target.value)}
                  list="ai-new-model-options"
                  placeholder={testResult.models && testResult.models.length > 0 ? '' : 'type the model name'}
                  className="w-full bg-panel text-ink rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-brand"
                />
                <datalist id="ai-new-model-options">
                  {(testResult.models ?? []).map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </div>

              <div className="flex gap-2">
                <button
                  onClick={saveProvider}
                  disabled={saving || !selectedModel}
                  className="flex-1 bg-positive text-canvas font-bold py-3 rounded-xl min-h-[48px] active:scale-95 transition-transform disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Save Provider'}
                </button>
                <button
                  onClick={resetForm}
                  className="px-4 py-3 rounded-xl text-ink-muted font-medium"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {!testResult && (
            <button onClick={resetForm} className="text-ink-muted text-sm font-medium">
              Cancel
            </button>
          )}
        </div>
      )}
    </div>
  );
}
