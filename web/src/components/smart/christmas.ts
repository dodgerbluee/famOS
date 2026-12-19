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
) {
  const key = room === undefined ? 'christmas:front' : 'christmas:room:' + room;
  const targets = room === undefined ? rooms : [rooms[names.indexOf(room)]];
  const options = [
    ...new Map(
      targets
        .flatMap((a) => a?.entities ?? [])
        .filter((d) => /^(switch|light)\./.test(d.id))
        .map((d) => [d.id, d]),
    ).values(),
  ];
  const id = bindings[key];
  return { key, id, options, entity: options.find((d) => d.id === id) };
}
