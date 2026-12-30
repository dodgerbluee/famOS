const HOUR = 60 * 60_000;
/** From here on the page says how old the weather is. */
export const WEATHER_OLD = 1.5 * HOUR;
/** From here on an old forecast is worse than none. */
export const WEATHER_GONE = 12 * HOUR;

/** How old a forecast is, and which of its hours are not over yet. */
export function asOf<Hour extends { time: string }>(weather: { fetchedAt: string; hourly: Hour[] | null } | null | undefined, now: Date) {
  const at = now.getTime();
  return {
    age: at - Date.parse(weather?.fetchedAt ?? ''),
    hours: (weather?.hourly ?? []).filter(({ time }) => Date.parse(time) + HOUR > at),
  };
}
