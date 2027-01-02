import { Choose } from './Choose';
import { christmasEnabled, christmasSource } from './christmas';
import { controls, matchArea, matchFixture, type Area, type roomInventory, type Settings } from './model';
import { reading, roomTemperature, type temperatureSensors } from './readings';
import { sources, teslaData } from './tesla';
import type { Update } from './useBindings';

/** A room's own choices: its temperature, and how it is matched with Home Assistant. */
export function RoomSettings({ name, photo, mapped, areas, bindings, temperatures, update, hasPlan }: {
  name: string;
  photo?: NonNullable<Settings['profile']>['photos'][number];
  mapped?: ReturnType<typeof roomInventory>[number];
  areas: Area[];
  bindings: Settings['bindings'];
  temperatures: ReturnType<typeof temperatureSensors>;
  update: Update;
  hasPlan: boolean;
}) {
  const areaKey = 'area:' + name;
  const sensorKey = 'temperature:' + name;
  const auto = roomTemperature(name, mapped, temperatures, {});
  const sensor = roomTemperature(name, mapped, temperatures, bindings);
  const fixtures = photo?.devices ?? [];
  return (
    <section>
      <h4>About this room</h4>
      <div className="house-row">
        <span>Temperature <small>{reading(sensor) ?? (sensor ? 'Unavailable' : 'None')}</small></span>
        <Choose
          title={'Temperature · ' + name}
          value={bindings[sensorKey] ?? ''}
          choices={[
            { value: '', label: 'Automatic · ' + (auto?.name ?? 'No sensor found') },
            { value: 'off', label: 'Hide temperature' },
            ...[...temperatures.values()].map((d) => ({
              value: d.id,
              label: [bindings['hide:' + d.id] === '1' ? 'Show & use' : '', bindings['label:' + d.id] || d.name, reading(d), d.id].filter(Boolean).join(' · '),
            })),
          ]}
          onChange={(v) => update({ [sensorKey]: v || undefined, ...(temperatures.has(v) ? { ['hide:' + v]: undefined } : {}) })}
        />
      </div>
      {hasPlan && (
        <div className="house-row">
          <span>Area in Home Assistant</span>
          <Choose
            title={'Area of ' + name}
            value={bindings[areaKey] ?? '__auto'}
            onChange={(v) => update({ [areaKey]: v === '__auto' ? undefined : v })}
            choices={[
              { value: '__auto', label: 'Automatic · ' + (matchArea(name, areas, {})?.name ?? 'No match') },
              { value: '', label: 'None' },
              ...areas.filter((a) => a.id).map((a) => ({ value: a.id, label: a.name })),
            ]}
          />
        </div>
      )}
      {fixtures.length > 0 && <h4>Lights in the photo</h4>}
      {fixtures.map((f) => {
        const key = name + '/' + f.name;
        return (
          <div className="house-row" key={key}>
            <span>{f.name}</span>
            <Choose
              title={f.name + ' in the photo'}
              value={bindings[key] ?? '__auto'}
              onChange={(v) => update({ [key]: v === '__auto' ? undefined : v })}
              choices={[
                { value: '__auto', label: 'Automatic · ' + (matchFixture(f, name, mapped, {})?.name ?? 'No match') },
                { value: '', label: 'Hide' },
                ...controls(mapped).map((d) => ({ value: d.id, label: (bindings['label:' + d.id] || d.name) + ' · ' + d.id })),
              ]}
            />
          </div>
        );
      })}
    </section>
  );
}

export function ChristmasLightSettings({ profile, names, mapped, areas, bindings, update }: {
  profile: NonNullable<Settings['profile']>;
  names: string[];
  mapped: ReturnType<typeof roomInventory>;
  areas: Area[];
  bindings: Settings['bindings'];
  update: Update;
}) {
  const on = christmasEnabled(profile, bindings);
  return (
    <>
      <label className="house-row">
        <span>Show Christmas lights <small>A button that lights up the picture, and the real lights when you choose a switch.</small></span>
        <input type="checkbox" role="switch" className="hz-switch" checked={on} onChange={(e) => update({ 'christmas:enabled': e.target.checked ? '1' : '0' })} />
      </label>
      {on && [undefined, ...names].map((name) => {
        if (name === undefined && !profile.photos.some((p) => p.room == null)) return null;
        const { key, id, options } = christmasSource(name, mapped, names, bindings, areas);
        const label = name ?? 'Front of the house';
        return (
          <div className="house-row" key={key}>
            <span>{label}</span>
            <Choose
              title={'Christmas lights · ' + label}
              value={id ?? ''}
              choices={[
                { value: '', label: 'Only in the picture' },
                { value: 'hidden', label: 'Hide' },
                ...options.map((d) => ({ value: d.id, label: (bindings['label:' + d.id] || d.name) + ' · ' + d.id })),
              ]}
              onChange={(v) => update({ [key]: v || undefined })}
            />
          </div>
        );
      })}
    </>
  );
}

export function CarSettings({ areas, bindings, update }: { areas: Area[]; bindings: Settings['bindings']; update: Update }) {
  const tesla = teslaData(areas, bindings);
  return (
    <>
      <p>The floor plan shows the car while it is at home. Choose a source only if the automatic one is wrong.</p>
      {(Object.keys(sources) as (keyof typeof sources)[]).map((k) => {
        const key = 'tesla:' + k;
        return (
          <div key={k} className="house-row">
            <span>{sources[k]}</span>
            <Choose
              title={sources[k]}
              value={bindings[key] ?? ''}
              choices={[
                { value: '', label: 'Automatic · ' + (tesla.match(k)?.name ?? 'No match') },
                { value: 'disabled', label: 'Off' },
                ...tesla.options[k].map((e) => ({ value: e.id, label: e.name + ' · ' + e.id })),
              ]}
              onChange={(v) => update({ [key]: v || undefined })}
            />
          </div>
        );
      })}
    </>
  );
}
