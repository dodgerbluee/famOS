import { useEffect, useState } from 'react';
import { api } from '../../api/client';

interface MusicPlayer {
  id: string;
  serverId: string;
  playerId: string;
  name: string;
  isDefault: boolean;
}

interface MusicServer {
  id: string;
  familyId: string;
  name: string;
  url: string;
  token: string;
  enabled: boolean;
  players: MusicPlayer[];
}

interface DiscoveredPlayer {
  id: string;
  name: string;
  available: boolean;
}

interface TestResult {
  ok: boolean;
  message: string;
  players: DiscoveredPlayer[];
}

// playerRow is one row of the checkbox list a connection test produces: the
// speaker plus whether the family ticked it and which one is the default.
interface PlayerRow {
  playerId: string;
  name: string;
  checked: boolean;
  isDefault: boolean;
}

// tokenMask is the sentinel the server echoes in place of the stored access
// key; sending it back means "leave the stored key alone".
const tokenMask = '********';

const inputClass = 'w-full bg-surface text-text-bright rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-primary';

// mergeDiscovered folds a fresh discovery into the rows the family has already
// ticked: previously allowed speakers stay ticked, new ones arrive ticked, and
// the default survives as long as it is still on the list.
function mergeDiscovered(rows: PlayerRow[], discovered: DiscoveredPlayer[]): PlayerRow[] {
  const byId = new Map(rows.map((row) => [row.playerId, row]));
  const merged = discovered.map((player) => {
    const previous = byId.get(player.id);
    return {
      playerId: player.id,
      name: player.name,
      checked: previous ? previous.checked : true,
      isDefault: previous?.isDefault ?? false,
    };
  });
  if (merged.length > 0 && !merged.some((row) => row.checked && row.isDefault)) {
    const first = merged.find((row) => row.checked);
    if (first) first.isDefault = true;
  }
  return merged;
}

// PlayerPicker is the checkbox list: tick the speakers this household may use
// and pick the one a bare "play" request should land on.
function PlayerPicker({ rows, onChange }: { rows: PlayerRow[]; onChange: (rows: PlayerRow[]) => void }) {
  const setRow = (playerId: string, patch: Partial<PlayerRow>) =>
    onChange(rows.map((row) => {
      if (row.playerId !== playerId) {
        // Choosing a new default moves the flag off the old one.
        return patch.isDefault && row.isDefault ? { ...row, isDefault: false } : row;
      }
      const next = { ...row, ...patch };
      if (patch.checked === false) next.isDefault = false;
      return next;
    }));

  return (
    <div className="space-y-1">
      {rows.map((row) => (
        <div key={row.playerId} className="flex items-center gap-3 bg-surface rounded-lg px-3 py-2">
          <input
            type="checkbox"
            checked={row.checked}
            onChange={(e) => setRow(row.playerId, { checked: e.target.checked })}
            className="w-5 h-5 accent-primary shrink-0"
            aria-label={`Allow ${row.name}`}
          />
          <span className={`flex-1 min-w-0 truncate ${row.checked ? 'text-text-bright' : 'text-text-dim'}`}>{row.name}</span>
          {row.checked && (
            <label className="flex items-center gap-1.5 text-xs text-text-dim shrink-0">
              <input
                type="radio"
                name={`default-${rows.map((r) => r.playerId).join(',')}`}
                checked={row.isDefault}
                onChange={() => setRow(row.playerId, { isDefault: true })}
                className="w-4 h-4 accent-primary"
              />
              Default
            </label>
          )}
        </div>
      ))}
    </div>
  );
}

export function MusicSettings() {
  const [servers, setServers] = useState<MusicServer[]>([]);
  const [loading, setLoading] = useState(true);

  // Add form
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [newToken, setNewToken] = useState('');
  const [addTesting, setAddTesting] = useState(false);
  const [addTestResult, setAddTestResult] = useState<TestResult | null>(null);
  const [addRows, setAddRows] = useState<PlayerRow[]>([]);
  const [saving, setSaving] = useState(false);

  // Inline edit
  const [editingId, setEditingId] = useState<string | null>(null);
  const [edit, setEdit] = useState<MusicServer | null>(null);
  const [editRows, setEditRows] = useState<PlayerRow[]>([]);
  const [editTesting, setEditTesting] = useState(false);
  const [editTestResult, setEditTestResult] = useState<TestResult | null>(null);

  // Per-row test feedback
  const [rowTest, setRowTest] = useState<Record<string, TestResult | null>>({});
  const [rowTesting, setRowTesting] = useState<string | null>(null);

  const load = () => {
    api.get<MusicServer[]>('/api/music/servers')
      .then(setServers)
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  const resetAddForm = () => {
    setAdding(false);
    setNewName('');
    setNewUrl('');
    setNewToken('');
    setAddTestResult(null);
    setAddRows([]);
  };

  const testNew = async () => {
    setAddTesting(true);
    setAddTestResult(null);
    try {
      const res = await api.post<TestResult>('/api/music/servers/test', { url: newUrl, token: newToken });
      setAddTestResult(res);
      if (res.ok) setAddRows(mergeDiscovered(addRows, res.players));
    } catch (e) {
      setAddTestResult({ ok: false, message: e instanceof Error ? e.message : 'Request failed', players: [] });
    } finally {
      setAddTesting(false);
    }
  };

  const saveNew = async () => {
    setSaving(true);
    try {
      const server = await api.post<MusicServer>('/api/music/servers', {
        name: newName || 'Music Assistant',
        url: newUrl,
        token: newToken,
        enabled: true,
      });
      const chosen = addRows.filter((row) => row.checked);
      if (chosen.length > 0) {
        await api.post(`/api/music/servers/${server.id}/players`, {
          players: chosen.map((row) => ({ playerId: row.playerId, name: row.name, isDefault: row.isDefault })),
        });
      }
      resetAddForm();
      load();
    } catch { /* ignore */ } finally {
      setSaving(false);
    }
  };

  const startEdit = (s: MusicServer) => {
    setEditingId(s.id);
    setEdit({ ...s });
    setEditRows(s.players.map((p) => ({ playerId: p.playerId, name: p.name, checked: true, isDefault: p.isDefault })));
    setEditTestResult(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEdit(null);
    setEditRows([]);
    setEditTestResult(null);
  };

  const testEdit = async () => {
    if (!edit) return;
    setEditTesting(true);
    setEditTestResult(null);
    try {
      // With the key untouched (still the mask) the stored credentials are the
      // only real ones, so test the saved server; otherwise test what is typed.
      const res = edit.token === tokenMask
        ? await api.post<TestResult>(`/api/music/servers/${edit.id}/test`, {})
        : await api.post<TestResult>('/api/music/servers/test', { url: edit.url, token: edit.token });
      setEditTestResult(res);
      if (res.ok) setEditRows(mergeDiscovered(editRows, res.players));
    } catch (e) {
      setEditTestResult({ ok: false, message: e instanceof Error ? e.message : 'Request failed', players: [] });
    } finally {
      setEditTesting(false);
    }
  };

  const saveEdit = async () => {
    if (!edit) return;
    try {
      await api.put(`/api/music/servers/${edit.id}`, {
        name: edit.name,
        url: edit.url,
        token: edit.token,
      });
      const chosen = editRows.filter((row) => row.checked);
      await api.post(`/api/music/servers/${edit.id}/players`, {
        players: chosen.map((row) => ({ playerId: row.playerId, name: row.name, isDefault: row.isDefault })),
      });
      cancelEdit();
      load();
    } catch { /* ignore */ }
  };

  const toggleEnabled = async (s: MusicServer) => {
    await api.put(`/api/music/servers/${s.id}`, { enabled: !s.enabled });
    load();
  };

  const removeServer = async (id: string) => {
    await api.delete(`/api/music/servers/${id}`);
    load();
  };

  const testRow = async (id: string) => {
    setRowTesting(id);
    setRowTest((prev) => ({ ...prev, [id]: null }));
    try {
      const res = await api.post<TestResult>(`/api/music/servers/${id}/test`, {});
      setRowTest((prev) => ({ ...prev, [id]: res }));
    } catch (e) {
      setRowTest((prev) => ({ ...prev, [id]: { ok: false, message: e instanceof Error ? e.message : 'Request failed', players: [] } }));
    } finally {
      setRowTesting(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-text-dim text-sm">
          Add one or more Music Assistant servers. After testing a connection, tick the speakers this household may control. Any kiosk signed in to your household can play on them.
        </p>
        {!adding && (
          <button
            onClick={() => setAdding(true)}
            className="bg-primary text-white text-sm px-4 py-2 rounded-xl font-medium min-h-[44px] active:scale-95 transition-transform shrink-0 ml-3"
          >
            + Add Server
          </button>
        )}
      </div>

      {loading && <p className="text-text-dim text-sm">Loading…</p>}

      {servers.map((s) => {
        const result = rowTest[s.id];
        return (
          <div key={s.id} className="bg-surface-lighter rounded-xl p-4 space-y-3">
            {editingId === s.id && edit ? (
              <div className="space-y-3">
                <div>
                  <label className="block text-sm text-text-dim mb-1">Name</label>
                  <input type="text" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="e.g. Home, Cabin" className={inputClass} />
                </div>
                <div>
                  <label className="block text-sm text-text-dim mb-1">Music Assistant URL</label>
                  <input type="url" value={edit.url} onChange={(e) => setEdit({ ...edit, url: e.target.value })} placeholder="http://music-assistant.local:8091" className={inputClass} />
                </div>
                <div>
                  <label className="block text-sm text-text-dim mb-1">Access Key</label>
                  <input type="password" value={edit.token} onChange={(e) => setEdit({ ...edit, token: e.target.value })} placeholder="From Music Assistant settings" autoComplete="off" className={inputClass} />
                  <p className="text-text-dim text-xs mt-1">Leave the dots as they are to keep the stored key.</p>
                </div>
                {editRows.length > 0 && (
                  <div>
                    <label className="block text-sm text-text-dim mb-2">Speakers</label>
                    <PlayerPicker rows={editRows} onChange={setEditRows} />
                  </div>
                )}
                <div className="flex gap-2 items-center flex-wrap">
                  <button onClick={saveEdit} className="bg-accent-green text-bg px-4 py-2 rounded-xl font-medium min-h-[44px] active:scale-95 transition-transform">Save</button>
                  <button onClick={testEdit} disabled={editTesting || !edit.url} className="bg-surface text-text-bright px-4 py-2 rounded-xl font-medium min-h-[44px] active:scale-95 transition-transform disabled:opacity-50">
                    {editTesting ? 'Testing…' : 'Test'}
                  </button>
                  <button onClick={cancelEdit} className="text-text-dim text-sm px-2">Cancel</button>
                  {editTestResult && <span className={`text-sm ${editTestResult.ok ? 'text-accent-green' : 'text-accent-red'}`}>{editTestResult.message}</span>}
                </div>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-text-bright font-medium truncate">
                      {s.name}
                      {!s.enabled && <span className="ml-2 text-text-dim text-xs bg-surface px-2 py-0.5 rounded-lg">Disabled</span>}
                    </p>
                    <p className="text-text-dim text-xs truncate">{s.url}</p>
                    <p className="text-text-dim text-xs truncate">
                      {s.players.length > 0
                        ? <>Speakers: {s.players.map((p) => (p.isDefault ? `${p.name} (default)` : p.name)).join(', ')}</>
                        : <span className="text-accent-red">no speakers allowed</span>}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={() => toggleEnabled(s)}
                      className={`text-xs px-3 py-1.5 rounded-lg font-medium min-h-[36px] transition-colors ${s.enabled ? 'bg-accent-green/10 text-accent-green' : 'border border-surface-light text-text-dim hover:text-text-bright'}`}
                    >
                      {s.enabled ? 'Enabled' : 'Enable'}
                    </button>
                    <button onClick={() => startEdit(s)} className="text-primary-light text-xs font-medium min-h-[36px] px-2">Edit</button>
                    <button onClick={() => removeServer(s.id)} className="text-accent-red text-xs font-medium min-h-[36px] px-2">Remove</button>
                  </div>
                </div>
                <div className="flex gap-2 items-center flex-wrap">
                  <button
                    onClick={() => testRow(s.id)}
                    disabled={rowTesting === s.id}
                    className="bg-surface text-text-bright px-4 py-2 rounded-xl font-medium min-h-[40px] active:scale-95 transition-transform disabled:opacity-50"
                  >
                    {rowTesting === s.id ? 'Testing…' : 'Test Connection'}
                  </button>
                  {result && <span className={`text-sm ${result.ok ? 'text-accent-green' : 'text-accent-red'}`}>{result.message}</span>}
                </div>
              </>
            )}
          </div>
        );
      })}

      {servers.length === 0 && !adding && !loading && (
        <p className="text-text-dim text-sm text-center py-4">No Music Assistant servers configured</p>
      )}

      {adding && (
        <div className="bg-surface-lighter rounded-xl p-4 space-y-3">
          <div>
            <label className="block text-sm text-text-dim mb-1">Name</label>
            <input type="text" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. Home" className={inputClass} />
          </div>
          <div>
            <label className="block text-sm text-text-dim mb-1">Music Assistant URL</label>
            <input type="url" value={newUrl} onChange={(e) => { setNewUrl(e.target.value); setAddTestResult(null); }} placeholder="http://music-assistant.local:8091" className={inputClass} />
          </div>
          <div>
            <label className="block text-sm text-text-dim mb-1">Access Key</label>
            <input type="password" value={newToken} onChange={(e) => { setNewToken(e.target.value); setAddTestResult(null); }} placeholder="From Music Assistant settings" autoComplete="off" className={inputClass} />
          </div>
          <div className="flex gap-2 items-center flex-wrap">
            <button
              onClick={testNew}
              disabled={addTesting || !newUrl}
              className="bg-surface text-text-bright px-4 py-2 rounded-xl font-medium min-h-[44px] active:scale-95 transition-transform disabled:opacity-50"
            >
              {addTesting ? 'Testing…' : 'Test Connection'}
            </button>
            {addTestResult && <span className={`text-sm ${addTestResult.ok ? 'text-accent-green' : 'text-accent-red'}`}>{addTestResult.message}</span>}
          </div>
          {addTestResult?.ok && addRows.length === 0 && (
            <p className="text-text-dim text-sm">No speakers were found on this server. You can allow them later with Edit after speakers show up.</p>
          )}
          {addRows.length > 0 && (
            <div>
              <label className="block text-sm text-text-dim mb-2">Speakers to allow</label>
              <PlayerPicker rows={addRows} onChange={setAddRows} />
            </div>
          )}
          <div className="flex gap-2">
            <button
              onClick={saveNew}
              disabled={saving || !newUrl}
              className="flex-1 bg-accent-green text-bg font-bold py-3 rounded-xl min-h-[48px] active:scale-95 transition-transform disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save Server'}
            </button>
            <button onClick={resetAddForm} className="px-4 py-3 rounded-xl text-text-dim font-medium">Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}
