import { useState } from 'react';
import { api, type FamilyMember } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { setQueryData, useQuery } from '../../lib/query';
import { refreshParticipation } from '../../lib/participation';

export function KidParticipation({ feature }: { feature: 'cashEnabled' | 'choresEnabled' }) {
  const { hasPermission } = useAuth();
  const canManage = hasPermission('family.manage');
  const { data, error } = useQuery<FamilyMember[]>('/api/family', () => api.get('/api/family'));
  const [pending, setPending] = useState<string | null>(null);
  const [saveError, setSaveError] = useState('');
  const kids = (data ?? []).filter(member => member.role === 'kid');
  const cash = feature === 'cashEnabled';

  async function update(id: string, enabled: boolean) {
    setPending(id);
    setSaveError('');
    try {
      const saved = await api.put<FamilyMember>(`/api/family/${encodeURIComponent(id)}/participation`, { [feature]: enabled });
      setQueryData('/api/family', data?.map(member => member.id === id ? saved : member) ?? [saved]);
      refreshParticipation();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Could not save participation.');
    } finally {
      setPending(null);
    }
  }

  return (
    <section className="space-y-3 rounded-card border border-border-subtle bg-panel p-4">
      <div>
        <h3 className="font-semibold text-ink">{cash ? 'Cash participation' : 'Kids’ chore participation'}</h3>
        <p className="text-sm text-ink-muted">{cash ? 'Pause Cash for a child and keep their balance and history.' : 'Pause a child’s chores in Horizon and keep their tasks in Vikunja.'}</p>
      </div>
      {(error || saveError) && <p role="alert" className="text-sm text-negative">{saveError || 'Could not load family members.'}</p>}
      {data && !kids.length && <p className="text-sm text-ink-muted">No kids in this family.</p>}
      <div className="grid gap-2 sm:grid-cols-2">
        {kids.map(kid => (
          <label key={kid.id} className="flex min-h-11 items-center justify-between gap-2 rounded-control border border-border-subtle bg-panel-raised px-3 py-2 text-sm text-ink">
            <span>{kid.name}</span>
            <input type="checkbox" role="switch" aria-label={`${cash ? 'Cash' : 'Chores'} for ${kid.name}`} checked={kid[feature] !== false} disabled={!canManage || pending !== null} onChange={event => void update(kid.id, event.target.checked)} className="size-5 shrink-0 accent-brand" />
          </label>
        ))}
      </div>
    </section>
  );
}
