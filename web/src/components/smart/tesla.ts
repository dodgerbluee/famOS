import type { Area, Entity, Settings } from './model';

export const sources = {
  tracker: 'Vehicle location',
  status: 'Wall Connector status',
  connected: 'Vehicle connected',
  session: 'Session energy',
  lifetime: 'Lifetime energy',
};
type Source = keyof typeof sources;
export const isTelemetry = (e: Entity) => e.kind === 'wall_connector' || e.id.startsWith('device_tracker.');

export function teslaData(areas: Area[], bindings: Settings['bindings']) {
  const list = [
    ...new Map(
      areas
        .flatMap((a) => a.entities)
        .filter(isTelemetry)
        .map((e) => [e.id, e]),
    ).values(),
  ];
  const trackers = list.filter((e) => e.id.startsWith('device_tracker.'));
  const wall = list.filter((e) => e.kind === 'wall_connector');
  const text = (e: Entity) => (e.id + ' ' + e.name).toLowerCase().replaceAll('_', ' ');
  const energy = wall.filter((e) => text(e).includes('energy') || /^(k|m)?wh$/i.test(e.unit));
  const options = {
    tracker: trackers,
    status: wall.filter((e) => e.id.startsWith('sensor.') && !energy.includes(e)),
    connected: wall.filter((e) => e.id.startsWith('binary_sensor.')),
    session: energy,
    lifetime: energy,
  };
  function match(source: Source) {
    const candidates = options[source].filter((e) => {
      switch (source) {
        case 'tracker':
          return e.kind === 'tesla_tracker' && !/route|destination|wall\s*connector|charger/.test(text(e));
        case 'session':
          return text(e).includes('session');
        case 'lifetime':
          return !text(e).includes('session');
        case 'status':
          return !text(e).includes('status code');
        default:
          return true;
      }
    });
    // Fleet exposes the vehicle GPS separately from router presence and destination trackers.
    if (source === 'tracker') {
      const gps = candidates.filter((e) => /\blocation tracker\b/.test(text(e)));
      if (gps.length) return gps.length === 1 ? gps[0] : undefined;
    }
    return candidates.length === 1 ? candidates[0] : undefined;
  }
  function read(source: Source) {
    const id = bindings['tesla:' + source];
    const e = id ? options[source].find((e) => e.id === id) : match(source);
    return e && bindings['hide:' + e.id] !== '1' ? e : undefined;
  }
  const state = read('status')?.state.trim().toLowerCase().replaceAll(' ', '_');
  const plugged = read('connected')?.state;
  const disconnected = plugged === 'off' || state === 'not_connected' || state === 'vehicle_not_connected';
  const charging = !disconnected && (state === 'charging' || state === 'charging_reduced');
  const known = state && !['unknown', 'unavailable', 'none'].includes(state);
  const status = disconnected
    ? 'Vehicle not connected'
    : state === 'charging' || state === 'connected'
      ? 'Vehicle connected'
      : state === 'charging_reduced'
        ? 'Reduced charging rate'
        : known
          ? state.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase())
          : plugged === 'on'
            ? 'Vehicle connected'
            : 'Status unavailable';
  return {
    options,
    match,
    home: read('tracker')?.state.trim().toLowerCase() === 'home',
    visible: (['status', 'connected', 'session', 'lifetime'] as const).some((k) => read(k)),
    charging,
    status,
    label: charging ? 'Charging' : known || disconnected ? 'Not charging' : 'Charging unknown',
    session: formatEnergy(read('session')),
    lifetime: formatEnergy(read('lifetime')),
  };
}

function formatEnergy(e?: Entity) {
  if (!e || !e.state.trim() || !Number.isFinite(Number(e.state))) return '—';
  const factor = ({ wh: 0.001, kwh: 1, mwh: 1000 } as Record<string, number>)[e.unit.toLowerCase()];
  return (
    (Number(e.state) * (factor ?? 1)).toLocaleString(undefined, { maximumFractionDigits: 3 }) +
    ' ' +
    (factor ? 'kWh' : e.unit)
  );
}
