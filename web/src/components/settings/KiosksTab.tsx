import { useCallback, useEffect, useState } from 'react';
import { api, type Kiosk } from '../../api/client';
import { formatDate, useTimezone } from '../../lib/timezone';
import { toastError } from '../../lib/toast';
import { CopyLink } from '../ui/CopyLink';
import { PairingQr } from '../kiosk/PairingQr';

function pairingUrl(token: string) {
  return `${window.location.origin}/kiosk/pair/${token}`;
}

function formatSeen(value: string | undefined, timezone: string) {
  if (!value) return 'Never';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return 'Never';
  const diff = Date.now() - d.getTime();
  if (diff < 60_000) return 'Just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return formatDate(d, timezone, { month: 'short', day: 'numeric' });
}

export function KiosksTab() {
  const timezone = useTimezone();
  const [kiosks, setKiosks] = useState<Kiosk[]>([]);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [activePairing, setActivePairing] = useState<{ name: string; token: string; expiresAt?: string } | null>(null);

  const load = useCallback(() => {
    api.get<Kiosk[]>('/api/kiosks').then(setKiosks).catch((error) => toastError(error, 'Could not load kiosks.'));
  }, []);

  useEffect(() => { load(); }, [load]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setCreating(true);
    try {
      const created = await api.post<Kiosk>('/api/kiosks', { name: name.trim() });
      setName('');
      if (created.pairingToken) {
        setActivePairing({ name: created.name, token: created.pairingToken, expiresAt: created.expiresAt });
      }
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create kiosk');
    } finally {
      setCreating(false);
    }
  };

  const showQr = async (kiosk: Kiosk) => {
    try {
      const pairing = await api.post<{ pairingToken: string; expiresAt: string; name: string }>(`/api/kiosks/${kiosk.id}/pairing`, {});
      setActivePairing({ name: pairing.name || kiosk.name, token: pairing.pairingToken, expiresAt: pairing.expiresAt });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create pairing');
    }
  };

  const logout = async (id: string) => {
    await api.post(`/api/kiosks/${id}/logout`, {}).catch((err) => toastError(err, 'Could not sign this kiosk out.'));
    load();
  };

  const remove = async (id: string) => {
    try {
      await api.delete(`/api/kiosks/${id}`);
    } catch (err) {
      toastError(err, 'Could not remove this kiosk.');
      return;
    }
    if (activePairing) setActivePairing(null);
    load();
  };

  return (
    <div className="bg-panel rounded-2xl p-5 space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-ink">Kiosks</h2>
        <p className="text-ink-muted text-sm mt-1">
          Shared screens stay signed in across restarts. Scan the QR on the kiosk device, or open the pairing link there.
        </p>
      </div>

      <form onSubmit={create} className="flex flex-col sm:flex-row gap-3">
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Kitchen tablet"
          className="hz-input"
          required
        />
        <button
          type="submit"
          disabled={creating || !name.trim()}
          className="bg-brand-strong text-white px-4 py-3 rounded-xl font-medium min-h-[48px] active:scale-95 transition-transform disabled:opacity-50"
        >
          {creating ? 'Adding...' : 'Add Kiosk'}
        </button>
      </form>

      {error && <p className="text-negative text-sm">{error}</p>}

      {activePairing && (
        <div className="bg-panel-raised rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-ink font-semibold">Pair {activePairing.name}</h3>
              <p className="text-ink-muted text-sm mt-1">Open this on the kiosk. The code expires in 15 minutes.</p>
            </div>
            <button onClick={() => setActivePairing(null)} className="text-ink-muted text-2xl leading-none min-w-[44px] min-h-[44px]">×</button>
          </div>
          <PairingQr value={pairingUrl(activePairing.token)} />
          <CopyLink label="Pairing link" link={pairingUrl(activePairing.token)} />
        </div>
      )}

      <div className="horizon-card-grid">
        {kiosks.map((k) => (
          <div key={k.id} className="min-w-0 rounded-xl border border-border-subtle bg-panel-raised p-3 space-y-2">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="break-words text-ink font-medium">{k.name}</p>
                <p className="text-ink-muted text-sm">
                  {k.paired ? `Signed in · Last seen ${formatSeen(k.lastSeenAt, timezone)}` : 'Not signed in'}
                </p>
              </div>
              <span className={`text-xs font-medium px-2 py-1 rounded-lg ${k.paired ? 'bg-positive/20 text-positive' : 'bg-panel-hover text-ink-muted'}`}>
                {k.paired ? 'Active' : 'Waiting'}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              <button onClick={() => showQr(k)} className="text-brand text-sm px-1 py-1 min-h-[40px]">Show QR</button>
              {k.paired && (
                <button onClick={() => logout(k.id)} className="text-ink-muted text-sm px-1 py-1 min-h-[40px]">Log out</button>
              )}
              <button onClick={() => remove(k.id)} className="text-negative text-sm px-1 py-1 min-h-[40px]">Remove</button>
            </div>
          </div>
        ))}
        {kiosks.length === 0 && (
          <p className="text-ink-muted text-center py-4">No kiosks yet. Add one, then scan the QR from the tablet.</p>
        )}
      </div>
    </div>
  );
}
