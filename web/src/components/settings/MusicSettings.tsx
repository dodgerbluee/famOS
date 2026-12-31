import { useState } from 'react';
import { api } from '../../api/client';
import { FormDialog } from '../ui/FormDialog';
import { SecretInput } from '../ui/SecretInput';
import { TestMessage, type TestResult } from './integrations/SettingsDialog';
import { SourceList } from './integrations/SourceList';

interface MusicServer {
  id: string;
  name: string;
  url: string;
  token: string;
  enabled: boolean;
  players: { playerId: string; name: string; isDefault: boolean }[];
}
interface DiscoveredPlayer { id: string; name: string }
interface Discovery { ok: boolean; message: string; players: DiscoveredPlayer[] }
interface Speaker { playerId: string; name: string; checked: boolean; isDefault: boolean }

const PATH = '/api/music/servers';

/**
 * Adds the speakers a test found. The ones from before keep their choice, new
 * ones start allowed, and one of the allowed speakers is always the default.
 */
function mergeDiscovered(rows: Speaker[], discovered: DiscoveredPlayer[]): Speaker[] {
  const before = new Map(rows.map((row) => [row.playerId, row]));
  const merged = discovered.map(({ id, name }) => ({
    playerId: id, name, checked: before.get(id)?.checked ?? true, isDefault: before.get(id)?.isDefault ?? false,
  }));
  if (!merged.some((row) => row.checked && row.isDefault)) {
    const first = merged.find((row) => row.checked);
    if (first) first.isDefault = true;
  }
  return merged;
}

export function MusicSettings() {
  return (
    <SourceList<MusicServer>
      path={PATH}
      what="music servers"
      empty="No servers yet. After a connection test you choose the speakers this household may use."
      status={(server) => (server.enabled ? 'on' : 'off')}
      about={(server) => `${server.url} · ${server.players.length ? server.players.map((player) => (player.isDefault ? `${player.name} (default)` : player.name)).join(', ') : 'no speakers allowed'}`}
      test={async (server) => {
        const { ok, message } = await api.post<Discovery>(`${PATH}/${server.id}/test`, {});
        return { ok, msg: message };
      }}
      form={(server, onClose) => <ServerDialog server={server} onClose={onClose} />}
    />
  );
}

function ServerDialog({ server, onClose }: { server: MusicServer | null; onClose: () => void }) {
  const [form, setForm] = useState({ name: server?.name ?? '', url: server?.url ?? '', token: '', enabled: server?.enabled ?? true });
  const [speakers, setSpeakers] = useState<Speaker[]>(server?.players.map((player) => ({ ...player, checked: true })) ?? []);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);
  // Saving can work while the list of speakers does not. A second try then changes the same server.
  const [savedId, setSavedId] = useState(server?.id);
  const set = (change: Partial<typeof form>) => { setForm({ ...form, ...change }); setResult(null); };

  const test = async () => {
    setTesting(true);
    try {
      const found = server && !form.token && form.url === server.url
        ? await api.post<Discovery>(`${PATH}/${server.id}/test`, {})
        : await api.post<Discovery>(`${PATH}/test`, form);
      if (found.ok) setSpeakers(mergeDiscovered(speakers, found.players));
      setResult({ ok: found.ok, msg: found.ok && !found.players.length ? 'Connected, but it has no speakers yet.' : found.message });
    } catch (err) {
      setResult({ ok: false, msg: err instanceof Error ? err.message : 'It did not answer.' });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    const body = { ...form, name: form.name.trim() || 'Music Assistant' };
    const id = savedId ?? (await api.post<MusicServer>(PATH, body)).id;
    setSavedId(id);
    if (savedId || !form.enabled) await api.put(`${PATH}/${id}`, body);
    await api.post(`${PATH}/${id}/players`, { players: speakers.filter((row) => row.checked).map(({ playerId, name, isDefault }) => ({ playerId, name, isDefault })) });
  };

  const allow = (playerId: string, checked: boolean) => setSpeakers(speakers.map((row) => (row.playerId === playerId ? { ...row, checked, isDefault: checked && row.isDefault } : row)));
  const prefer = (playerId: string) => setSpeakers(speakers.map((row) => ({ ...row, isDefault: row.playerId === playerId })));

  return (
    <FormDialog
      title={server ? `Edit ${server.name}` : 'Add a Music Assistant server'}
      save={save}
      action={server ? 'Save' : 'Add server'}
      remove={server ? { action: 'Remove', title: `Remove ${server.name}?`, message: 'Nobody can play music on its speakers from Horizon, and hidden albums and covers you chose for it are forgotten.', run: () => api.delete(`${PATH}/${server.id}`) } : undefined}
      extra={<button type="button" className="hz-button me-auto" disabled={testing || !form.url} onClick={() => void test()}>{testing ? 'Testing…' : 'Test connection'}</button>}
      onClose={onClose}
    >
      <label className="hz-field">Name<input className="hz-input" value={form.name} placeholder="Home" onChange={(event) => set({ name: event.target.value })} /></label>
      <label className="hz-field">Address<input type="url" required className="hz-input" value={form.url} placeholder="http://music-assistant.local:8095" onChange={(event) => set({ url: event.target.value })} /></label>
      <SecretInput label="Access token" saved={Boolean(server?.token)} value={form.token} onChange={(token) => set({ token })} help="In the settings of Music Assistant." />
      <label className="flex min-h-11 items-center gap-3"><input type="checkbox" className="size-5 accent-brand" checked={form.enabled} onChange={(event) => set({ enabled: event.target.checked })} />Use this server</label>
      <TestMessage result={result} />
      {speakers.length > 0 && (
        <fieldset>
          <legend className="mb-1 font-semibold">Speakers this household may use</legend>
          <div className="hz-rows">
            {speakers.map((row) => (
              <div key={row.playerId} className="flex items-center gap-3">
                <label className="flex min-h-11 min-w-0 flex-1 items-center gap-3 [overflow-wrap:anywhere]"><input type="checkbox" className="size-5 shrink-0 accent-brand" checked={row.checked} onChange={(event) => allow(row.playerId, event.target.checked)} />{row.name}</label>
                {row.checked && <label className="flex min-h-11 items-center gap-2 text-ink-muted"><input type="radio" name="default-speaker" className="size-5 accent-brand" checked={row.isDefault} onChange={() => prefer(row.playerId)} />Default</label>}
              </div>
            ))}
          </div>
        </fieldset>
      )}
    </FormDialog>
  );
}
