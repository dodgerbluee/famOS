export interface Entity {
  id: string;
  name: string;
  state: string;
  kind: string;
  unit: string;
  volume?: number;
  volumeSource?: string;
}
export interface Area {
  id: string;
  name: string;
  entities: Entity[];
}
export interface Pin {
  id: number;
  x: number;
  y: number;
}
export interface Fixture {
  name: string;
  domain: string;
  overlay: string;
  x: number;
  y: number;
}
export interface Photo {
  name: string;
  image: string;
  dayImage?: string;
  room?: number;
  pins: Pin[];
  devices?: Fixture[];
  christmasPaths?: string[];
}
export interface View {
  level: number;
  flat: boolean;
  portrait: boolean;
  pins: Pin[];
  bounds: [number, number, number, number];
  shapes: [number, string, string, string, string, number][];
}
export interface Profile {
  version: number;
  rooms: string[];
  views: View[];
  photos: Photo[];
}
export interface Settings {
  mode: 'admin' | 'control' | 'view';
  connected: boolean;
  url: string;
  profile: Profile | null;
  bindings: Record<string, string>;
}

/** A file brings its photos along. What the server keeps has their addresses. */
export function validProfile(p: Profile, from: 'file' | 'server' = 'file') {
  const image = (s: string) => /^data:image\/(jpeg|png|webp);base64,/.test(s) || (from === 'server' && /^\/api\/smart\/photo\/[0-9a-f]+$/.test(s));
  const validPin = (pin: Pin) => !!p.rooms[pin.id] && Number.isFinite(pin.x) && Number.isFinite(pin.y);
  return (
    p?.version === 1 &&
    Array.isArray(p.rooms) &&
    p.rooms.length > 0 &&
    p.rooms.every((s) => typeof s === 'string' && s.length > 0) &&
    Array.isArray(p.views) &&
    p.views.some((v) => v.level === 0 && !v.flat) &&
    p.views.every(
      (v) =>
        Array.isArray(v.bounds) &&
        v.bounds.length === 4 &&
        v.bounds.every(Number.isFinite) &&
        v.bounds[2] > 0 &&
        v.bounds[3] > 0 &&
        Array.isArray(v.pins) &&
        v.pins.length &&
        v.pins.every(validPin) &&
        Array.isArray(v.shapes) &&
        v.shapes.every((s) => Array.isArray(s) && typeof s[1] === 'string'),
    ) &&
    Array.isArray(p.photos) &&
    p.photos.every(
      (v) =>
        image(v.image) &&
        (v.dayImage === undefined || (typeof v.dayImage === 'string' && image(v.dayImage))) &&
        (v.christmasPaths === undefined ||
          (Array.isArray(v.christmasPaths) &&
            v.christmasPaths.length <= 100 &&
            v.christmasPaths.every(
              (d) =>
                typeof d === 'string' && d.length <= 4096 && /^[Mm][MmLlHhVvQqCcSsTtAaZz0-9., +-]+$/.test(d),
            ))) &&
        Array.isArray(v.pins) &&
        v.pins.every(validPin) &&
        (!v.devices || v.devices.every((d) => image(d.overlay))),
    )
  );
}

const normalize = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
export function matchArea(name: string, areas: Area[], bindings: Settings['bindings']) {
  const key = 'area:' + name;
  if (Object.hasOwn(bindings, key)) return areas.find((a) => !!a.id && a.id === bindings[key]);
  const matches = areas.filter((a) => !!a.id && normalize(a.name) === normalize(name));
  return matches.length === 1 ? matches[0] : undefined;
}

export function controls(area?: Area) {
  return area?.entities.filter((e) => /^(light|switch|fan)\./.test(e.id)) ?? [];
}

export function matchFixture(
  f: Fixture,
  room: string,
  area: Area | undefined,
  bindings: Settings['bindings'],
) {
  const key = room + '/' + f.name;
  const options = controls(area);
  if (Object.hasOwn(bindings, key)) return options.find((d) => d.id === bindings[key]);
  const matches = options.filter(
    (d) => d.id.startsWith(f.domain + '.') && normalize(d.name).includes(normalize(f.name)),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

// LocalThings may register the cycle sensors separately from the appliance controls.
export function laundryRoom(names: string[], area: Area, device: Entity) {
  if (!area.id && ['washer', 'dryer'].includes(device.kind)) {
    return names.find((name) => /^laundry( room)?$/i.test(name));
  }
}

// A per-entity assignment takes precedence over the area registry. Keep the
// original entity names for fixture matching even when the display name changes.
export function roomInventory(names: string[], areas: Area[], bindings: Settings['bindings']) {
  const rooms = names.map((name) => matchArea(name, areas, bindings));
  const contents = rooms.map(() => new Map<string, Entity>());
  for (const area of areas) {
    for (const device of area.entities) {
      if (bindings['hide:' + device.id] === '1') continue;
      const target = bindings['room:' + device.id] || laundryRoom(names, area, device);
      names.forEach((name, i) => {
        if (target ? target === name : rooms[i]?.id === area.id) contents[i].set(device.id, device);
      });
    }
  }
  return rooms.map((room, i) =>
    room || contents[i].size
      ? { id: room?.id ?? '', name: names[i], entities: [...contents[i].values()] }
      : undefined,
  );
}

export function canControl(d: Entity, admin: boolean, settings: Settings) {
  return (
    (d.state === 'on' || d.state === 'off') &&
    (admin || (settings.mode === 'control' && settings.bindings['admin:' + d.id] !== '1'))
  );
}

// Trim repeated area names and hardware identifiers only for display.
function deviceTitle(name: string, room: string) {
  const clean = name
    .trim()
    .replace(/\s+\([^()]*[\d_][^()]*\)/g, '')
    .replace(/^\S+ (washer|dryer) (?=.)/i, '$1 ')
    .replace(/\s+(?:[a-f\d]{6}|[a-f\d]{2}(?::[a-f\d]{2}){2,5})\b/gi, '')
    .replace(/^.*sound\s*(?:&|and|\+)\s*light\s+(light|sound)$/i, (_, word: string) =>
      word.toLowerCase() === 'light' ? 'Light' : 'Sound',
    );
  const rest = clean.slice(room.length);
  if (room && clean.toLowerCase().startsWith(room.toLowerCase()) && /^[\s·:–-]/.test(rest))
    return rest.replace(/^[\s·:–-]+/, '') || clean;
  return clean || name;
}

// Preserve identifying details when two controls would otherwise look the same.
export function deviceTitles(devices: Entity[], room: string, bindings: Settings['bindings']) {
  const titles = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const d of devices) {
    const label = bindings['label:' + d.id] || deviceTitle(d.name, room);
    titles.set(d.id, label);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  for (const d of devices) {
    const label = titles.get(d.id);
    if (label && !bindings['label:' + d.id] && (counts.get(label) ?? 0) > 1) titles.set(d.id, d.name);
  }
  return titles;
}

export const isOn = (device?: Entity) => device?.state === 'on';
