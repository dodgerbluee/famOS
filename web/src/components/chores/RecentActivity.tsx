import { api, type ActivityDay, type FamilyMember } from '../../api/client';
import { useQuery } from '../../lib/query';
import { addDaysInTimezone, formatDate, getDateKey, todayInTimezone, useTimezone } from '../../lib/timezone';

export function useActivity(kind: ActivityDay['kind']) {
  const path = `/api/activity?days=84&kind=${kind}`;
  return useQuery<ActivityDay[]>(path, () => api.get(path), { staleTime: 30_000, refetchInterval: 120_000 });
}

function streakLabel(days: number) {
  if (days >= 30) return '🏆 30-day milestone';
  if (days >= 21) return '🏅 Three-week run';
  if (days >= 10) return '🔥 On fire';
  if (days >= 7) return '⭐ One-week streak';
  if (days >= 3) return '✨ Streak';
  return '';
}

export function RecentActivity({ members, kind }: { members: FamilyMember[]; kind: ActivityDay['kind'] }) {
  const { data } = useActivity(kind);
  const timezone = useTimezone();
  if (!data || !members.length) return null;
  const today = todayInTimezone(timezone);
  const dates = Array.from({ length: 84 }, (_, offset) => addDaysInTimezone(today, -offset, timezone));
  return (
    <section aria-label={kind === 'chore' ? 'Recent chore activity' : 'Recent task activity'} className="horizon-card-grid">
      {members.map(member => {
        const days = new Map(data.filter(row => row.memberId === member.id).map(row => [row.dateKey, row]));
        const complete = (row?: ActivityDay) => Boolean(row && row.total > 0 && row.completed >= row.total);
        let streak = 0;
        for (const [offset, date] of dates.entries()) {
          const row = days.get(getDateKey(date, timezone));
          if (complete(row)) streak++;
          else if (offset > 0) break;
        }
        const label = kind === 'chore' ? streakLabel(streak) : '';
        return (
          <div key={member.id} className="space-y-2 rounded-card border border-border-subtle bg-panel p-3">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <strong className="text-sm text-ink">{member.name}</strong>
              {label && <span className="text-xs text-brand-soft">{label} · {streak} days</span>}
            </div>
            <ol className="flex gap-1">
              {dates.slice(0, 7).reverse().map(date => {
                const row = days.get(getDateKey(date, timezone));
                const label = `${formatDate(date, timezone, { weekday: 'short', month: 'short', day: 'numeric' })}, ${row?.completed ?? 0} of ${row?.total ?? 0} complete`;
                return <li key={date.toISOString()} className={`h-2 min-w-0 flex-1 rounded-sm ${complete(row) ? 'bg-positive' : row?.completed ? 'bg-warning' : row?.total ? 'bg-negative/60' : 'bg-panel-hover'}`} title={label} aria-label={label} />;
              })}
            </ol>
          </div>
        );
      })}
    </section>
  );
}
