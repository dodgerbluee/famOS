import { useState } from 'react';
import { api, type Kiosk } from '../../api/client';
import { invalidateQuery, useQuery } from '../../lib/query';
import { formatDate, useTimezone } from '../../lib/timezone';
import { toastError } from '../../lib/toast';
import { PairingQr } from '../kiosk/PairingQr';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { CopyLink } from '../ui/CopyLink';
import { Dialog } from '../ui/Dialog';
import { FormDialog } from '../ui/FormDialog';
import { Badge, Section, SettingRow } from '../ui/SettingRow';
import { LoadError, LoadingRows } from '../ui/States';

const PATH = '/api/kiosks';

function formatSeen(value: string | undefined, timezone: string) {
  const seen = value ? new Date(value).getTime() : NaN;
  if (Number.isNaN(seen)) return 'never';
  const diff = Date.now() - seen;
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return formatDate(new Date(seen), timezone, { month: 'short', day: 'numeric' });
}

interface Pairing { name: string; token: string }

export function KiosksTab() {
  const timezone = useTimezone();
  const { data: kiosks, error, refetch } = useQuery<Kiosk[]>(PATH, () => api.get(PATH));
  const [adding, setAdding] = useState(false);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [asking, setAsking] = useState<{ what: 'sign-out' | 'remove'; kiosk: Kiosk } | null>(null);
  const refresh = () => invalidateQuery(PATH);

  const pair = (kiosk: Kiosk) => {
    api.post<{ pairingToken: string }>(`${PATH}/${kiosk.id}/pairing`, {})
      .then(({ pairingToken }) => setPairing({ name: kiosk.name, token: pairingToken }))
      .catch((err) => toastError(err, 'Could not make a pairing code.'));
  };

  return (
    <Section title="Kiosks" intro="Shared screens, which stay signed in across restarts." action={<button type="button" className="hz-button" onClick={() => setAdding(true)}>Add kiosk</button>}>
      {error && <LoadError what="kiosks" onRetry={refetch} shown={Boolean(kiosks)} />}
      {!kiosks && !error && <LoadingRows label="Loading kiosks" />}
      {kiosks?.length === 0 && <p className="py-3 text-ink-muted">No kiosks yet. Add one, then open its pairing link on the tablet.</p>}
      <div className="hz-rows">
        {kiosks?.map((kiosk) => (
          <SettingRow key={kiosk.id} title={kiosk.name} badge={<Badge status={kiosk.paired ? 'on' : 'off'}>{kiosk.paired ? 'Signed in' : 'Waiting'}</Badge>} about={kiosk.paired ? `Last seen ${formatSeen(kiosk.lastSeenAt, timezone)}` : 'Open its pairing link on the screen.'}>
            <button type="button" className="hz-button" aria-label={`Pair ${kiosk.name}`} onClick={() => pair(kiosk)}>Pair</button>
            {kiosk.paired && <button type="button" className="hz-button" aria-label={`Sign out ${kiosk.name}`} onClick={() => setAsking({ what: 'sign-out', kiosk })}>Sign out</button>}
            <button type="button" className="hz-button hz-button--ghost text-negative" aria-label={`Remove ${kiosk.name}`} onClick={() => setAsking({ what: 'remove', kiosk })}>Remove</button>
          </SettingRow>
        ))}
      </div>
      {adding && <AddDialog onAdded={setPairing} onClose={() => { setAdding(false); refresh(); }} />}
      {pairing && <PairingDialog {...pairing} onClose={() => { setPairing(null); refresh(); }} />}
      {asking?.what === 'sign-out' && <ConfirmDialog title={`Sign out ${asking.kiosk.name}?`} message="It shows a pairing code until someone pairs it again." action="Sign out" danger onConfirm={async () => { await api.post(`${PATH}/${asking.kiosk.id}/logout`, {}); refresh(); }} onClose={() => setAsking(null)} />}
      {asking?.what === 'remove' && <ConfirmDialog title={`Remove ${asking.kiosk.name}?`} message="The screen is signed out right away. To use it again, add it as a new kiosk." action={`Remove ${asking.kiosk.name}`} danger onConfirm={async () => { await api.delete(`${PATH}/${asking.kiosk.id}`); refresh(); }} onClose={() => setAsking(null)} />}
    </Section>
  );
}

function AddDialog({ onAdded, onClose }: { onAdded: (pairing: Pairing) => void; onClose: () => void }) {
  const [name, setName] = useState('');
  const save = async () => {
    const kiosk = await api.post<Kiosk>(PATH, { name: name.trim() });
    if (kiosk.pairingToken) onAdded({ name: kiosk.name, token: kiosk.pairingToken });
  };
  return (
    <FormDialog size="small" title="Add a kiosk" action="Add kiosk" save={save} canSave={Boolean(name.trim())} onClose={onClose}>
      <label className="hz-field">Name<input className="hz-input" required placeholder="Kitchen tablet" value={name} onChange={(event) => setName(event.target.value)} /></label>
    </FormDialog>
  );
}

function PairingDialog({ name, token, onClose }: Pairing & { onClose: () => void }) {
  const link = `${window.location.origin}/kiosk/pair/${token}`;
  return (
    <Dialog title={`Pair ${name}`} description="Open this on the kiosk. The code expires in 15 minutes." onClose={onClose}>
      <div className="space-y-4">
        <PairingQr value={link} />
        <CopyLink label="Pairing link" link={link} />
      </div>
      <div className="hz-dialog-actions"><button type="button" className="hz-button hz-button--primary" onClick={onClose}>Done</button></div>
    </Dialog>
  );
}
