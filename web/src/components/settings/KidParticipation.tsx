import { useState } from 'react';
import { api, type FamilyMember } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { refreshParticipation } from '../../lib/participation';
import { setQueryData, useQuery } from '../../lib/query';
import { toastError } from '../../lib/toast';
import { Section } from '../ui/SettingRow';
import { LoadError } from '../ui/States';

export function KidParticipation({ feature }: { feature: 'cashEnabled' | 'choresEnabled' }) {
  const { hasPermission } = useAuth();
  const canManage = hasPermission('family.manage');
  const { data, error, refetch } = useQuery<FamilyMember[]>('/api/family', () => api.get('/api/family'));
  const [pending, setPending] = useState<string | null>(null);
  const kids = (data ?? []).filter((member) => member.role === 'kid');
  const cash = feature === 'cashEnabled';

  async function update(id: string, enabled: boolean) {
    setPending(id);
    try {
      const saved = await api.put<FamilyMember>(`/api/family/${encodeURIComponent(id)}/participation`, { [feature]: enabled });
      setQueryData('/api/family', data?.map((member) => (member.id === id ? saved : member)) ?? [saved]);
      refreshParticipation();
    } catch (err) {
      toastError(err, 'Could not save this change.');
    } finally {
      setPending(null);
    }
  }

  return (
    <Section title={cash ? 'Kids who use Cash' : 'Kids who have chores'} intro={cash ? 'Turning it off keeps their balance and history.' : 'Turning it off keeps their chores for later.'}>
      {error && <LoadError what="the kids" onRetry={refetch} shown={Boolean(data)} />}
      {data && !kids.length && <p className="py-3 text-ink-muted">No kids in this family.</p>}
      <div className="hz-rows">
        {kids.map((kid) => (
          <label key={kid.id} className="flex min-h-14 cursor-pointer items-center justify-between gap-3">
            <span className="font-semibold [overflow-wrap:anywhere]">{kid.name}</span>
            <input type="checkbox" role="switch" aria-label={`${cash ? 'Cash' : 'Chores'} for ${kid.name}`} checked={kid[feature] !== false} disabled={!canManage || pending !== null} onChange={(event) => void update(kid.id, event.target.checked)} className="size-6 shrink-0 accent-brand" />
          </label>
        ))}
      </div>
    </Section>
  );
}
