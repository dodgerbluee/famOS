import { tinted } from '../../lib/tinted';
import { memo } from 'react';
import type { CalendarEvent } from '../../api/client';
import { describeWhen, getEventVisualState, isMultiDayEvent } from '../../lib/calendar';
import { colorWithAlpha, formatCalendarLabel } from '../../lib/calendarDisplay';
import { useNow } from '../../hooks/useNow';
import { useTimezone } from '../../lib/timezone';

interface EventCardProps {
  event: CalendarEvent;
  compact?: boolean;
  onSelect?: (event: CalendarEvent) => void;
  referenceTime?: Date;
}

export const EventCard = memo(function EventCard({ event, compact, onSelect, referenceTime }: EventCardProps) {
  const timezone = useTimezone();
  const now = useNow(60_000, !referenceTime);
  const visualState = getEventVisualState(event, referenceTime ?? now);
  const when = describeWhen(event, timezone, { month: 'short', day: 'numeric' });
  const timeLabel = `${visualState === 'highlight' ? 'Now · ' : ''}${isMultiDayEvent(event, timezone) ? when.days : when.hours}`;

  return (
    <button
      onClick={() => onSelect?.(event)}
      className={`event-card flex w-full text-left ${compact ? 'gap-1.5 rounded-lg px-1.5 py-1' : 'gap-3 rounded-xl border border-border-subtle bg-gradient-to-br from-panel-raised to-panel p-3 shadow-md shadow-black/10 hover:border-border hover:shadow-lg'} ${visualState === 'muted' ? 'saturate-50' : ''} ${visualState === 'highlight' ? 'ring-1 ring-inset ring-warning/50 bg-warning/10' : ''} ${onSelect ? 'active:scale-[0.98] transition-all' : ''}`}
    >
      <div
        className={`flex-shrink-0 rounded-full ${compact ? 'w-0.5' : 'w-1 shadow-[0_0_12px_currentColor]'}`}
        style={{ backgroundColor: event.sourceColor || '#6366f1', color: tinted(event.sourceColor || '#6366f1') }}
      />
      <div className="flex-1 min-w-0">
        <p className={`font-medium truncate ${visualState === 'muted' ? 'text-ink-muted' : 'text-ink'} ${compact ? 'text-xs' : ''}`}>
          {event.title}
        </p>
        <p className={`text-ink-muted mt-0.5 truncate ${compact ? 'text-2xs' : 'text-xs'}`}>
          <span>{timeLabel}</span>
          {event.location && (
            <>
              <span> · </span>
              <span>{event.location}</span>
            </>
          )}
        </p>
        {event.aiEnrichment && !compact && (
          <p className="text-info text-xs mt-1 italic">
            {tryParseEnrichment(event.aiEnrichment)}
          </p>
        )}
        {!compact && event.sourceName && (
          <span
            className="inline-block text-xs px-2 py-0.5 rounded-full mt-1"
            style={{
              backgroundColor: colorWithAlpha(event.sourceColor || '#6366f1'),
              color: tinted(event.sourceColor || '#6366f1'),
            }}
          >
            {formatCalendarLabel(event.sourceCalendarName || event.sourceName)}
          </span>
        )}
      </div>
    </button>
  );
});

function tryParseEnrichment(raw: string): string {
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw);
    return parsed.summary || parsed.note || raw;
  } catch {
    return raw;
  }
}
