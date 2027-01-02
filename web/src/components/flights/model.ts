export interface FlightPlace {
  code: string; name: string; city: string; country: string;
  utcOffset: number | null;
  /** Kilometers east and north of home, for airports near enough to draw. */
  x: number | null; y: number | null;
}

export interface Flight {
  id: string; number: string; callsign: string; airline: string; model: string; registration: string; photo: string;
  helicopter: boolean;
  /** Kilometers east and north of home. */
  x: number; y: number;
  trail: [number, number][];
  altitudeFt: number | null; speedKt: number | null; heading: number | null; climbFpm: number | null;
  onGround: boolean;
  from: FlightPlace | null; to: FlightPlace | null;
  /** Unix seconds, 0 when unknown. */
  departed: number; arrives: number;
  progress: number | null;
  routeKm: number;
}

/** One that was overhead earlier. */
export interface RecentFlight extends Flight { seenAt: number; closestKm: number }

export interface Sky {
  status: 'ok' | 'missing' | 'unavailable';
  rangeKm: number;
  /** Seconds since FlightRadar24 last had news, at the moment this was received. */
  age: number;
  flights: Flight[];
  /** The last ones that have left, newest first. */
  recent: RecentFlight[];
  receivedAt: number;
}

type Units = 'imperial' | 'metric';

/** Without news for this long a position is a guess, so aircraft stop moving. */
const MOVE_FOR = 90;
/** With aircraft around, something changes at every reading. */
export const STALE_AFTER = 180;

export const ageAt = (sky: Sky, now: number) => sky.age + Math.max(0, now - sky.receivedAt) / 1000;

/** Kilometers east and north per second. */
function velocity({ speedKt, heading, onGround }: Flight): [number, number] {
  if (onGround || !speedKt || heading === null) return [0, 0];
  const speed = speedKt * 1.852 / 3600;
  const angle = heading * Math.PI / 180;
  return [speed * Math.sin(angle), speed * Math.cos(angle)];
}

/** Carries an aircraft on along its course since the last reading. */
export function moved(flight: Flight, seconds: number): Flight {
  const [vx, vy] = velocity(flight);
  const time = Math.min(MOVE_FOR, Math.max(0, seconds));
  return { ...flight, x: flight.x + vx * time, y: flight.y + vy * time };
}

export const distanceKm = ({ x, y }: { x: number; y: number }) => Math.hypot(x, y);

const DIRECTIONS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const direction = (x: number, y: number) => DIRECTIONS[Math.round(((Math.atan2(x, y) * 180 / Math.PI) + 360) / 45) % 8];

/** Where to look from the garden. */
export function whereToLook(flight: Flight): string {
  const toward = direction(flight.x, flight.y);
  if (flight.onGround) return `On the ground, to the ${toward}`;
  if (flight.altitudeFt === null) return `To the ${toward}`;
  const up = Math.atan2(flight.altitudeFt * 0.0003048, distanceKm(flight)) * 180 / Math.PI;
  if (up >= 65) return 'Almost straight up';
  return `To the ${toward}, ${up >= 35 ? 'about halfway up' : up >= 12 ? 'low in the sky' : 'near the horizon'}`;
}

/** When it comes nearest to home if it keeps its course, or null when it is leaving or not close soon. */
export function closestPass(flight: Flight): { seconds: number; km: number } | null {
  const [vx, vy] = velocity(flight);
  const speed = vx * vx + vy * vy;
  if (!speed) return null;
  const seconds = -(flight.x * vx + flight.y * vy) / speed;
  if (seconds < 15 || seconds > 20 * 60) return null;
  return { seconds, km: Math.hypot(flight.x + vx * seconds, flight.y + vy * seconds) };
}

export function passWords(flight: Flight, units: Units): string {
  const pass = closestPass(flight);
  if (!pass) return velocity(flight).some(Boolean) ? 'Flying away from home' : 'Not moving';
  const minutes = Math.round(pass.seconds / 60);
  return `${minutes < 1 ? 'In less than a minute' : `In ${minutes} min`}, ${distanceWords(pass.km, units)} away`;
}

const number = (value: number, digits = 0) => value.toLocaleString('en-US', { maximumFractionDigits: digits });

export function distanceWords(km: number, units: Units) {
  const value = units === 'metric' ? km : km / 1.609344;
  return `${number(value, value < 10 ? 1 : 0)} ${units === 'metric' ? 'km' : 'mi'}`;
}

export function altitudeWords({ altitudeFt, onGround }: Flight, units: Units) {
  if (onGround) return 'On the ground';
  if (altitudeFt === null) return 'Unknown';
  return units === 'metric' ? `${number(altitudeFt * 0.3048)} m` : `${number(altitudeFt)} ft`;
}

export function speedWords(speedKt: number | null, units: Units) {
  if (speedKt === null) return 'Unknown';
  return units === 'metric' ? `${number(speedKt * 1.852)} km/h` : `${number(speedKt * 1.150779)} mph`;
}

export function climbWords({ climbFpm, onGround }: Flight) {
  if (onGround || climbFpm === null) return '';
  return climbFpm > 250 ? 'Climbing' : climbFpm < -250 ? 'Descending' : 'Level';
}

export type Height = 'low' | 'middle' | 'high';
export function height({ altitudeFt, onGround }: Flight): Height {
  if (onGround || altitudeFt === null || altitudeFt < 10_000) return 'low';
  return altitudeFt < 28_000 ? 'middle' : 'high';
}

export const flightName = (flight: Flight) => flight.number || flight.callsign || flight.registration || 'Unlisted aircraft';
export const operator = (flight: Flight) => flight.airline || (flight.helicopter ? 'Helicopter' : 'Private or unlisted');
export const placeName = (place: FlightPlace | null) => place?.city || place?.name || place?.code || 'Unknown';
export const routeWords = ({ from, to }: Flight) => from || to ? `${placeName(from)} to ${placeName(to)}` : 'Route not shared';

/** The time of day at an airport, as a date whose UTC hours are its local ones. */
export const localTime = (place: FlightPlace | null, now: number) =>
  place?.utcOffset == null ? null : new Date(now + place.utcOffset * 1000);

export interface Fact { label: string; value: string; flight: Flight }

/** What stands out among everything overhead. */
export function skyFacts(flights: Flight[], units: Units): Fact[] {
  const flying = flights.filter((flight) => !flight.onGround);
  const top = (score: (flight: Flight) => number) => flying.reduce<Flight | null>((best, flight) => score(flight) > (best ? score(best) : 0) ? flight : best, null);
  const facts: Fact[] = [];
  const highest = top((flight) => flight.altitudeFt ?? 0);
  const fastest = top((flight) => flight.speedKt ?? 0);
  const longest = top((flight) => flight.routeKm);
  if (highest) facts.push({ label: 'Highest', value: altitudeWords(highest, units), flight: highest });
  if (fastest) facts.push({ label: 'Fastest', value: speedWords(fastest.speedKt, units), flight: fastest });
  if (longest) facts.push({ label: 'Longest trip', value: distanceWords(longest.routeKm, units), flight: longest });
  return facts;
}

/** Ring distances that read as round numbers in the family's units. */
export function rings(rangeKm: number, units: Units): { km: number; label: string }[] {
  const unit = units === 'metric' ? 1 : 1.609344;
  const range = rangeKm / unit;
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500].find((size) => range / size <= 4) ?? 1000;
  return Array.from({ length: Math.floor(range / step) }, (_, index) => (index + 1) * step)
    .map((distance) => ({ km: distance * unit, label: `${distance} ${units === 'metric' ? 'km' : 'mi'}` }));
}

interface Box { x: number; y: number; width: number; height: number }

/** Which names fit without covering one another. Earlier ones matter more. */
export function labelsThatFit<T extends Box>(boxes: T[]): T[] {
  const shown: T[] = [];
  for (const box of boxes) {
    const clear = shown.every((other) => box.x + box.width <= other.x || other.x + other.width <= box.x || box.y + box.height <= other.y || other.y + other.height <= box.y);
    if (clear) shown.push(box);
  }
  return shown;
}

export function agoWords(seconds: number) {
  const minutes = Math.floor(Math.max(0, seconds) / 60);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}
