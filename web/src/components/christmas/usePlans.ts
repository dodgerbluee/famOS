import { useCalendarEvents } from '../../lib/calendarQuery';
import { eventSpansDate } from '../../lib/calendar';
import { formatTime, fromDateKey, useTimezone } from '../../lib/timezone';
import { useAuth } from '../../contexts/AuthContext';

const suggestions = [
  [
    ['Afternoon', 'Decorate cookies together'],
    ['Evening', 'Have cocoa by the tree'],
    ['Bedtime', 'Pick a Christmas movie'],
  ],
  [
    ['Morning', 'Open stockings together'],
    ['Brunch', 'Make cinnamon rolls'],
    ['Afternoon', 'Play a family game'],
  ],
];

export function usePlans(date: string) {
  const { hasPermission } = useAuth();
  const zone = useTimezone();
  const year = date.slice(0, 4);
  const allowed = hasPermission('calendar.view');
  const { data, error, loading } = useCalendarEvents(
    fromDateKey(year + '-12-23', zone, 0),
    fromDateKey(year + '-12-27', zone, 0),
    { enabled: allowed },
  );
  const notice =
    allowed && !data && (loading || error) ? (error ? 'Calendar unavailable' : 'Loading plans…') : '';
  const events = (allowed ? (data ?? []) : [])
    .filter((e) => eventSpansDate(e, date, zone))
    .sort((a, b) => Number(a.allDay) - Number(b.allDay) || Date.parse(a.startAt) - Date.parse(b.startAt));
  const ideas = !events.length && !notice;
  const entries = ideas
    ? suggestions[date.endsWith('24') ? 0 : 1].map(([time, title]) => ({ time, title, detail: '' }))
    : events.map((e) => ({
        time: e.allDay ? 'All day' : formatTime(e.startAt, zone),
        title: e.title,
        detail: e.location,
      }));
  return {
    ideas,
    notice,
    entries,
    title: ideas ? 'Family ideas' : date.endsWith('24') ? 'Eve plans' : 'Christmas plans',
  };
}
