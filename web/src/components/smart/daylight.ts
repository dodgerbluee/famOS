import type { Photo } from './model';

export function sceneImage(photo: Photo, daylight: boolean) {
  return (daylight && photo.dayImage) || photo.image;
}

// The weather service returns local wall times without UTC offsets.
// Compare in the household zone, even when the viewer is traveling.
export function isDaylight(now: Date, timezone: string, weather?: { sunrise: string; sunset: string }) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  const date = [part('year'), part('month'), part('day')].join('-');
  const clock = part('hour') + ':' + part('minute');
  const localTime = (stamp?: string) =>
    stamp?.startsWith(date + 'T') && /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(stamp.slice(11))
      ? stamp.slice(11, 16)
      : undefined;
  const rise = localTime(weather?.sunrise);
  const set = localTime(weather?.sunset);
  return rise && set && rise < set ? clock >= rise && clock < set : clock >= '07:00' && clock < '19:00';
}
