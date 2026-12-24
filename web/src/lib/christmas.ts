export const CHRISTMAS_ZONE = 'America/Chicago';

export type ChristmasMode = 'eve' | 'day';
export type ChristmasOverride = ChristmasMode | 'off' | null;

export interface ChicagoClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: string;
}

export interface ChristmasHomeState {
  active: boolean;
  mode: ChristmasMode;
  preview: boolean;
  calendar: ChristmasMode | null;
}

const clockFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: CHRISTMAS_ZONE,
  weekday: 'long',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function chicagoClock(now: Date): ChicagoClock {
  const parts = Object.fromEntries(clockFormat.formatToParts(now).map((part) => [part.type, part.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: parts.weekday ?? '',
  };
}

export function christmasCalendarDay(now: Date): ChristmasMode | null {
  const { month, day } = chicagoClock(now);
  if (month === 12 && day === 24) return 'eve';
  if (month === 12 && day === 25) return 'day';
  return null;
}

export function parseChristmasOverride(search: string | URLSearchParams): ChristmasOverride {
  const params = typeof search === 'string' ? new URLSearchParams(search.startsWith('?') ? search.slice(1) : search) : search;
  const value = (params.get('christmas') ?? '').trim().toLowerCase();
  if (value === 'eve' || value === '24' || value === 'christmas-eve') return 'eve';
  if (value === 'day' || value === '25' || value === 'christmas-day') return 'day';
  if (value === 'off' || value === '0' || value === 'normal' || value === 'classic') return 'off';
  if ((params.get('home') ?? '').trim().toLowerCase() === 'normal') return 'off';
  return null;
}

export function resolveChristmasHome(now: Date, search: string | URLSearchParams = ''): ChristmasHomeState {
  const calendar = christmasCalendarDay(now);
  const override = parseChristmasOverride(search);
  if (override === 'off') {
    return { active: false, mode: calendar ?? 'eve', preview: true, calendar };
  }
  if (override === 'eve' || override === 'day') {
    return { active: true, mode: override, preview: true, calendar };
  }
  if (!calendar) return { active: false, mode: 'eve', preview: false, calendar };
  return { active: true, mode: calendar, preview: false, calendar };
}

export function remainingUntilChristmasMorning(now: Date): number {
  const clock = chicagoClock(now);
  if (clock.month === 12 && clock.day === 24) {
    return Math.max(0, 86400 - clock.hour * 3600 - clock.minute * 60 - clock.second);
  }
  if (clock.month === 12 && clock.day === 25) return 0;
  return 0;
}

export function formatChicagoClock(now: Date) {
  const clock = chicagoClock(now);
  const hour = clock.hour % 12 || 12;
  return {
    clock: hour + ':' + String(clock.minute).padStart(2, '0'),
    period: clock.hour >= 12 ? 'PM' : 'AM',
  };
}

export function christmasDateLabel(mode: ChristmasMode, now = new Date()) {
  const year = chicagoClock(now).year;
  const day = mode === 'day' ? 25 : 24;
  return new Intl.DateTimeFormat('en-US', {
    timeZone: CHRISTMAS_ZONE,
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(new Date(`${year}-12-${String(day).padStart(2, '0')}T18:00:00Z`));
}

export function christmasAssetUrl(name: 'eve' | 'day' | 'living-eve' | 'living-day' | 'sprites') {
  return `/api/christmas/${name}.webp`;
}

export function isLivingRoomName(name?: string) {
  return !!name && /living/i.test(name);
}

export function christmasSearch(mode: ChristmasMode | 'off', extra?: Record<string, string>) {
  const params = new URLSearchParams(extra);
  params.set('christmas', mode);
  return '?' + params.toString();
}
