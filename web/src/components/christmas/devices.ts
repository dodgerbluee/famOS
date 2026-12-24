import { christmasEnabled, christmasSource } from '../smart/christmas.ts';
import { matchFixture, roomInventory, type Area, type Settings } from '../smart/model.ts';

export function holidayDevices(settings: Settings | undefined, areas: Area[], name: string) {
  const { profile, bindings = {} } = settings ?? {};
  const names = profile?.rooms ?? [];
  const rooms = roomInventory(names, areas, bindings);
  const index = names.indexOf(name);
  const photo = profile?.photos.find((p) => p.room === index);
  const front = christmasSource(undefined, rooms, names, bindings, areas);
  const tree = christmasSource(name, rooms, names, bindings, areas);
  const fireplace = photo?.devices?.find((d) => /^fireplace$/i.test(d.name));
  const fire = fireplace && matchFixture(fireplace, name, rooms[index], bindings);
  const seasonal = christmasEnabled(profile ?? null, bindings);
  return {
    canEnter: !!profile,
    room: photo ? index : undefined,
    sources: [
      {
        label: 'Outdoor lights',
        icon: 'lights',
        source: front,
        visible: seasonal && front.id !== 'hidden',
        device: front.entity,
      },
      {
        label: 'Christmas tree',
        icon: 'tree',
        source: tree,
        visible: seasonal && !!photo && tree.id !== 'hidden',
        device: tree.entity,
      },
      { label: 'Fireplace', icon: 'fire', source: undefined, visible: !!fire, device: fire },
    ] as const,
  };
}
