import { useState } from 'react';
import { api } from '../../api/client';
import { FormDialog } from '../ui/FormDialog';
import { SecretInput } from '../ui/SecretInput';
import { TestMessage, type TestResult } from './integrations/SettingsDialog';
import { SourceList } from './integrations/SourceList';

interface ImmichSource {
  id: string;
  name: string;
  url: string;
  apiKey: string;
  albumId: string;
  enabled: boolean;
}

const PATH = '/api/immich/sources';
const check = async (path: string, body: object): Promise<TestResult> => {
  const { ok, message } = await api.post<{ ok: boolean; message: string }>(path, body);
  return { ok, msg: message };
};

export function ImmichSourcesSettings() {
  return (
    <SourceList<ImmichSource>
      path={PATH}
      what="albums"
      empty="No albums yet. Photos from every album that is on are mixed in the screensaver."
      status={(source) => (source.enabled ? 'on' : 'off')}
      about={(source) => `${source.url} · ${source.albumId ? `album ${source.albumId}` : 'no album chosen'}`}
      test={(source) => check(`${PATH}/${source.id}/test`, {})}
      form={(source, onClose) => <AlbumDialog source={source} onClose={onClose} />}
    />
  );
}

function AlbumDialog({ source, onClose }: { source: ImmichSource | null; onClose: () => void }) {
  const [form, setForm] = useState({ name: source?.name ?? '', url: source?.url ?? '', apiKey: '', albumId: source?.albumId ?? '', enabled: source?.enabled ?? true });
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);
  const set = (change: Partial<typeof form>) => { setForm({ ...form, ...change }); setResult(null); };
  // The saved key only goes to the address and album it was saved with.
  const testsSaved = source && !form.apiKey && form.url === source.url && form.albumId === source.albumId;

  const test = async () => {
    setTesting(true);
    setResult(await (testsSaved ? check(`${PATH}/${source.id}/test`, {}) : check(`${PATH}/test`, form)).catch((err: unknown) => ({ ok: false, msg: err instanceof Error ? err.message : 'It did not answer.' })));
    setTesting(false);
  };
  const save = () => {
    const body = { ...form, name: form.name.trim() || 'Immich album' };
    return source ? api.put(`${PATH}/${source.id}`, body) : api.post(PATH, body);
  };

  return (
    <FormDialog
      title={source ? `Edit ${source.name}` : 'Add an Immich album'}
      description="Each album can be on another account or server."
      save={save}
      action={source ? 'Save' : 'Add album'}
      remove={source ? { action: 'Remove', title: `Remove ${source.name}?`, message: 'The screensaver stops showing this album. Its photos stay in Immich.', run: () => api.delete(`${PATH}/${source.id}`) } : undefined}
      extra={<button type="button" className="hz-button me-auto" disabled={testing || !form.url} onClick={() => void test()}>{testing ? 'Testing…' : 'Test connection'}</button>}
      onClose={onClose}
    >
      <label className="hz-field">Name<input className="hz-input" value={form.name} placeholder="Family" onChange={(event) => set({ name: event.target.value })} /></label>
      <label className="hz-field">Address<input type="url" required className="hz-input" value={form.url} placeholder="https://immich.example.com" onChange={(event) => set({ url: event.target.value })} /></label>
      <SecretInput label="API key" saved={Boolean(source?.apiKey)} value={form.apiKey} onChange={(apiKey) => set({ apiKey })} help="In Immich under Account settings, API keys. To remove reported photos it needs the albumAsset.delete permission." />
      <label className="hz-field">Album ID<input className="hz-input" value={form.albumId} onChange={(event) => set({ albumId: event.target.value })} /><span>Open the album in Immich. The ID is the last part of its address, after /albums/.</span></label>
      <label className="flex min-h-11 items-center gap-3"><input type="checkbox" className="size-5 accent-brand" checked={form.enabled} onChange={(event) => set({ enabled: event.target.checked })} />Show it in the screensaver</label>
      <TestMessage result={result} />
    </FormDialog>
  );
}
