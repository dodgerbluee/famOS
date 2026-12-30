/** How this household reads times, weather, weeks and money. Chosen in Settings › Display. */
export interface Display {
  units: 'imperial' | 'metric';
  clock: '12' | '24';
  weekStart: 'sunday' | 'monday' | 'saturday';
  currencySymbol: string;
}

const storageKey = 'horizon-display';
const defaults: Display = { units: 'imperial', clock: '12', weekStart: 'sunday', currencySymbol: '$' };

// Kept outside React so plain formatting helpers can use it. TimezoneProvider
// draws the pages again when it changes.
let current: Display = { ...defaults, ...remembered() };

function remembered(): Partial<Display> {
  try {
    return JSON.parse(localStorage.getItem(storageKey) ?? '{}') as Partial<Display>;
  } catch {
    return {};
  }
}

export function display() {
  return current;
}

/** Returns whether anything changed. */
export function setDisplay(next: Partial<Display>) {
  const merged: Display = {
    units: next.units ?? current.units,
    clock: next.clock ?? current.clock,
    weekStart: next.weekStart ?? current.weekStart,
    currencySymbol: next.currencySymbol || current.currencySymbol,
  };
  const changed = (Object.keys(defaults) as (keyof Display)[]).some((key) => merged[key] !== current[key]);
  current = merged;
  try {
    localStorage.setItem(storageKey, JSON.stringify(current));
  } catch {
    // The choice is asked for again next time.
  }
  return changed;
}

/** The first column of a week, counted from Sunday. */
export function firstWeekday() {
  return { sunday: 0, monday: 1, saturday: 6 }[current.weekStart];
}
