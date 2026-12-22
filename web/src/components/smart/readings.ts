import type { Area, Entity, Settings } from './model';

export function temperatureSensors(areas: Area[]) {
  return new Map(
    areas
      .flatMap((a) => a.entities)
      .filter((d) => d.kind === 'temperature' && d.id.startsWith('sensor.'))
      .map((d) => [d.id, d]),
  );
}

export function roomTemperature(
  name: string,
  area: Area | undefined,
  sensors: Map<string, Entity>,
  bindings: Settings['bindings'],
) {
  const selected = bindings['temperature:' + name];
  if (selected) return bindings['hide:' + selected] === '1' ? undefined : sensors.get(selected);
  const local = area?.entities.filter((e) => sensors.has(e.id) && bindings['hide:' + e.id] !== '1');
  // Multiple readings can include appliance or equipment temperatures.
  return local?.length === 1 ? local[0] : undefined;
}

export function reading(d?: Entity) {
  if (!d || !d.state.trim() || !Number.isFinite(Number(d.state))) return;
  return Number(Number(d.state).toFixed(1)) + d.unit;
}

const phases: Record<string, string> = {
  idle: 'Idle',
  pause: 'Paused',
  active: 'Running',
  wash: 'Washing',
  rinse: 'Rinsing',
  spin: 'Spinning',
  finish: 'Finished',
  weightsensing: 'Sensing load',
  laundrysensing: 'Sensing load',
  delaywash: 'Delayed start',
  dryingwithdooropen: 'Venting',
  on: 'Running',
  off: 'Idle',
};

export function laundryReadings(area?: Area) {
  return ['washer', 'dryer'].flatMap((kind) => {
    const entries = area?.entities.filter((d) => d.kind === kind);
    if (!entries?.length) return [];
    const find = (pattern: RegExp) =>
      entries.find(
        (d) =>
          !/^(unknown|unavailable|none|)$/i.test(d.state.trim()) &&
          pattern.test((d.id + ' ' + d.name).toLowerCase().replaceAll('_', ' ').replaceAll('-', ' ')),
      );
    const machine = find(/machine state/);
    const phase = find(/job state|progress(?! percent)/);
    const running = find(/cycle active|running/);
    const percent = find(/progress percent/);
    const remaining = find(
      /completion time|completion minutes|time remaining|remaining time|remaining minutes/,
    );
    const finish = find(/estimated finish|finish time/);
    const status = machine?.state === 'pause' ? machine : (phase ?? machine ?? running);
    const state = status?.state.toLowerCase();
    const value = state
      ? Object.hasOwn(phases, state)
        ? phases[state]
        : state.replaceAll('_', ' ').replace(/^./, (s) => s.toUpperCase())
      : 'Unavailable';
    const details: string[] = [];
    if (!['Idle', 'Finished'].includes(value)) {
      const progress = reading(percent);
      if (progress) details.push(progress);
      if (remaining && reading(remaining))
        details.push(remaining.state + ' ' + (remaining.unit || 'min') + ' left');
      else if (finish && Number.isFinite(Date.parse(finish.state)))
        details.push(
          'Ends ' + new Date(finish.state).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
        );
    }
    return [{ kind, name: kind === 'washer' ? 'Washer' : 'Dryer', value, details: details.join(' · ') }];
  });
}
