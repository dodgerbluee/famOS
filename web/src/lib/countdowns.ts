import type { ComponentProps } from 'react';
import type { Countdown } from '../api/client';
import type { HorizonIcon } from '../components/dashboard/HorizonIcon';

type IconName = ComponentProps<typeof HorizonIcon>['name'];

export const countdownHolidayArt: Record<string, { theme: string; icon: IconName }> = {
  'holiday:new-year': { theme: 'new-year', icon: 'newYear' },
  'holiday:july-fourth': { theme: 'july-fourth', icon: 'fireworks' },
  'holiday:mlk-day': { theme: 'mlk-day', icon: 'milestone' },
  'holiday:presidents-day': { theme: 'presidents-day', icon: 'calendar' },
  'holiday:memorial-day': { theme: 'memorial-day', icon: 'harvest' },
  'holiday:juneteenth': { theme: 'juneteenth', icon: 'sun' },
  'holiday:labor-day': { theme: 'labor-day', icon: 'timer' },
  'holiday:columbus-day': { theme: 'columbus-day', icon: 'partlyCloudy' },
  'holiday:veterans-day': { theme: 'veterans-day', icon: 'milestone' },
  'holiday:halloween': { theme: 'halloween', icon: 'pumpkin' },
  'holiday:thanksgiving': { theme: 'thanksgiving', icon: 'harvest' },
  'holiday:christmas': { theme: 'christmas', icon: 'tree' },
};

const fullDate = new Intl.DateTimeFormat(undefined, {
  weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
});
const shortDate = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', timeZone: 'UTC',
});

export function formatCountdownDate(date: string, compact = false) {
  const value = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(value.getTime()) ? (compact ? shortDate : fullDate).format(value) : date;
}

/** How far away a countdown is, as a big part, a small part, and one sentence. */
export function countdownDays(daysAway: number) {
  if (daysAway <= 0) return { big: 'Today', small: '', short: 'Today', spoken: 'Today' };
  const small = `${daysAway === 1 ? 'day' : 'days'} to go`;
  return { big: String(daysAway), small, short: `${daysAway}d`, spoken: `${daysAway} ${small}` };
}

export function countdownCategoryLabel(category: Countdown['category']) {
  return category.charAt(0).toUpperCase() + category.slice(1);
}

export function defaultCountdownIcon(category: Countdown['category']) {
  switch (category) {
    case 'birthday': return '🎂';
    case 'anniversary': return '💍';
    case 'holiday': return '🎉';
    case 'calendar': return '📅';
    default: return '✨';
  }
}

export function compareCountdownDates(a: Countdown, b: Countdown) {
  return a.eventDate.localeCompare(b.eventDate);
}
