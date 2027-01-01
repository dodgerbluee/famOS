import type { DailyBriefing } from '../../api/client';
import { api } from '../../api/client';
import { useQuery } from '../../lib/query';

/** The written summary when an AI is connected, and a plain one when not. */
export function DailyBriefingCard({ otherwise }: { otherwise: string }) {
  const { data: briefing, error } = useQuery<DailyBriefing>(
    '/api/ai/briefing',
    () => api.get<DailyBriefing>('/api/ai/briefing'),
    { staleTime: 60_000 },
  );
  if (!briefing && !error) return <p className="text-sm text-ink-muted">Looking for today’s summary…</p>;
  if (!briefing?.summary) return <p className="text-sm text-ink">{otherwise}</p>;
  return <p className="text-sm text-ink">{briefing.summary} <span className="whitespace-nowrap text-ink-muted">Written by AI</span></p>;
}
