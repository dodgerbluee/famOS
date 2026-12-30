import { Choose } from './Choose';
import { christmasEnabled, christmasSource } from './christmas';
import { controls, matchArea, matchFixture, type Area, type roomInventory, type Settings } from './model';
import { reading, roomTemperature, type temperatureSensors } from './readings';
import { sources, teslaData } from './tesla';

/** Links the rooms of the floor plan to Home Assistant. */
export function RoomSettings({ profile, showChristmas, names, mapped, areas, bindings, temperatures, query, update }: {
  profile: Settings['profile'];
  showChristmas: boolean;
  names: string[];
  mapped: ReturnType<typeof roomInventory>;
  areas: Area[];
  bindings: Settings['bindings'];
  temperatures: ReturnType<typeof temperatureSensors>;
  query: string;
  update: (key: string, value?: string) => void;
}) {
  const tesla = teslaData(areas, bindings);
  const rooms = names
    .map((name, i) => ({ name, i }))
    .filter(({ name }) => name.toLowerCase().includes(query.toLowerCase()));
  return (
    <>
      {profile && (
        <details className="smart-tesla-settings" open={showChristmas || undefined}>
          <summary>Christmas lights</summary>
          <p>
            Choose a smart plug, switch or light for the front of the house. Room lights use devices
            assigned to that room. Visual only changes the picture. Hiding a control leaves the real
            switch unchanged.
          </p>
          <label className="smart-check">
            <input
              type="checkbox"
              checked={christmasEnabled(profile, bindings)}
              onChange={(e) => update('christmas:enabled', e.target.checked ? '1' : '0')}
            />{' '}
            Show Christmas controls
          </label>
          {christmasEnabled(profile, bindings) &&
            [undefined, ...names].map((name) => {
              const { key, id, options } = christmasSource(name, mapped, names, bindings, areas);
              const label = name ?? 'Front exterior';
              if (name === undefined && !profile.photos.some((p) => p.room == null)) return null;
              if (
                !label.toLowerCase().includes(query.toLowerCase()) &&
                !'christmas lights'.includes(query.toLowerCase())
              )
                return null;
              return (
                <div className="device-config config-row room-config" key={key}>
                  <span>{label}</span>
                  <Choose
                    title={'Christmas lights · ' + label}
                    value={id ?? ''}
                    choices={[
                      { value: '', label: 'Visual only' },
                      { value: 'hidden', label: 'Hide' },
                      ...options.map((d) => ({
                        value: d.id,
                        label: (bindings['label:' + d.id] || d.name) + ' · ' + d.id,
                      })),
                    ]}
                    onChange={(v) => update(key, v || undefined)}
                  />
                </div>
              );
            })}
        </details>
      )}
      {names.some((n) => n.toLowerCase() === 'garage') &&
        'garage tesla wall connector vehicle location energy'.includes(query.toLowerCase()) && (
          <details className="smart-tesla-settings">
            <summary>Garage · Tesla Wall Connector &amp; location</summary>
            <p>
              The floor plan shows the car only when its location reports Home. Choose a source if
              automatic matching is ambiguous.
            </p>
            {(Object.keys(sources) as (keyof typeof sources)[]).map((k) => {
              const key = 'tesla:' + k;
              return (
                <div key={k} className="device-config config-row room-config">
                  <strong>{sources[k]}</strong>
                  <Choose
                    title={'Select ' + sources[k]}
                    value={bindings[key] ?? ''}
                    choices={[
                      { value: '', label: 'Auto · ' + (tesla.match(k)?.name ?? 'No unique match') },
                      { value: 'disabled', label: 'Off' },
                      ...tesla.options[k].map((e) => ({ value: e.id, label: e.name + ' · ' + e.id })),
                    ]}
                    onChange={(v) => update(key, v || undefined)}
                  />
                </div>
              );
            })}
          </details>
        )}

      <div className="smart-caption">
        <span>Floor plan</span>
        <span>Home Assistant area</span>
      </div>
      {!profile && <p>Smart uses Home Assistant areas until you import a floor plan.</p>}
      {rooms.map(({ name, i }) => {
        const area = matchArea(name, areas, bindings);
        const photo = profile?.photos.find((p) => p.room === i);
        const key = 'area:' + name;
        const sensorKey = 'temperature:' + name;
        const auto = roomTemperature(name, mapped[i], temperatures, {});
        const currentSensor = roomTemperature(name, mapped[i], temperatures, bindings);
        return (
          <div className="device-config" key={name}>
            {profile ? (
              <div className="config-row room-config">
                <div>
                  <strong>{name}</strong>
                  <small>
                    {controls(mapped[i]).length} controls · {area ? 'Linked' : 'No area'}
                  </small>
                </div>
                <Choose
                  title={'Link ' + name}
                  value={bindings[key] ?? '__auto'}
                  onChange={(v) => update(key, v === '__auto' ? undefined : v)}
                  choices={[
                    {
                      value: '__auto',
                      label: 'Auto · ' + (matchArea(name, areas, {})?.name ?? 'No match'),
                    },
                    { value: '', label: 'Unassigned' },
                    ...areas.filter((a) => a.id).map((a) => ({ value: a.id, label: a.name })),
                  ]}
                />
              </div>
            ) : (
              <strong>{name}</strong>
            )}
            <div className="config-row room-config smart-extra">
              <span>
                Temperature{' '}
                <small>{reading(currentSensor) ?? (currentSensor ? 'Unavailable' : '')}</small>
              </span>
              <Choose
                title={'Temperature · ' + name}
                value={bindings[sensorKey] ?? ''}
                choices={[
                  { value: '', label: 'Auto · ' + (auto?.name ?? 'No unique sensor') },
                  { value: 'off', label: 'Hide temperature' },
                  ...[...temperatures.values()].map((d) => ({
                    value: d.id,
                    label: [
                      bindings['hide:' + d.id] === '1' ? 'Show & use' : '',
                      bindings['label:' + d.id] || d.name,
                      reading(d),
                      d.id,
                    ]
                      .filter(Boolean)
                      .join(' · '),
                  })),
                ]}
                onChange={(v) => {
                  update(sensorKey, v || undefined);
                  if (temperatures.has(v)) update('hide:' + v, undefined);
                }}
              />
            </div>
            {photo?.devices?.map((f) => {
              const k = name + '/' + f.name;
              return (
                <div className="config-row room-config smart-extra" key={k}>
                  <span>{f.name}</span>
                  <Choose
                    title={'Link ' + f.name}
                    value={bindings[k] ?? '__auto'}
                    onChange={(v) => update(k, v === '__auto' ? undefined : v)}
                    choices={[
                      {
                        value: '__auto',
                        label: 'Auto · ' + (matchFixture(f, name, mapped[i], {})?.name ?? 'No match'),
                      },
                      { value: '', label: 'Hide marker' },
                      ...controls(mapped[i]).map((d) => ({
                        value: d.id,
                        label: (bindings['label:' + d.id] || d.name) + ' · ' + d.id,
                      })),
                    ]}
                  />
                </div>
              );
            })}
          </div>
        );
      })}
    </>
  );
}
