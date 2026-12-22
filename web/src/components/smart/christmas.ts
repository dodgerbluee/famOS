import type { Area, Settings } from './model';

export function christmasEnabled(profile: Settings['profile'], bindings: Settings['bindings']) {
  return (
    !!profile &&
    (bindings['christmas:enabled'] ?? (profile.photos.some((p) => p.christmasPaths?.length) ? '1' : '0')) ===
      '1'
  );
}
export function christmasSource(
  room: string | undefined,
  rooms: (Area | undefined)[],
  names: string[],
  bindings: Settings['bindings'],
  areas?: Area[],
) {
  const key = room === undefined ? 'christmas:front' : 'christmas:room:' + room;
  const targets = room === undefined ? (areas ?? rooms) : [rooms[names.indexOf(room)]];
  const options = [
    ...new Map(
      targets
        .flatMap((a) => a?.entities ?? [])
        .filter((d) => /^(switch|light)\./.test(d.id) && bindings['hide:' + d.id] !== '1')
        .map((d) => [d.id, d]),
    ).values(),
  ];
  const id = bindings[key];
  return { key, id, options, entity: options.find((d) => d.id === id) };
}
