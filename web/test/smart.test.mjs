import assert from 'node:assert/strict';
import test from 'node:test';
import {
  matchArea,
  deviceTitles,
  controls,
  matchFixture,
  roomInventory,
  canControl,
} from '../src/components/smart/model.ts';

const room = {
  id: 'den',
  name: 'Den',
  entities: [
    { id: 'sensor.temp', name: 'Temperature' },
    { id: 'light.desk', name: 'Den desk lamp' },
    { id: 'fan.den', name: 'Desk fan' },
  ],
};
test('area matching ignores punctuation, spacing and case, but never guesses between duplicates', () => {
  const area = { ...room, name: 'Kids’ room' };
  assert.equal(matchArea("KIDS' ROOM", [area], {}), area);
  assert.equal(matchArea('KidsRoom', [area, { ...area, id: 'duplicate' }], {}), undefined);
  assert.equal(matchArea('Study', [room], { 'area:Study': 'den' }), room);
  assert.equal(matchArea('Den', [room], { 'area:Den': '' }), undefined);
});

test('fixture bindings must be controls in their mapped area', () => {
  assert.equal(controls(room).length, 2);
  const f = { domain: 'light', name: 'Desk lamp' };
  assert.equal(matchFixture(f, 'Den', room, {}).id, 'light.desk');
  assert.equal(matchFixture(f, 'Den', room, { 'Den/Desk lamp': 'light.other' }), undefined);
  assert.equal(matchFixture(f, 'Den', room, { 'Den/Desk lamp': 'sensor.temp' }), undefined);
});

test('explicit moves and hidden devices override area membership', () => {
  const [den, hall] = roomInventory(['Den', 'Hall'], [room], {
    'room:fan.den': 'Hall',
    'hide:light.desk': '1',
  });
  assert.deepEqual(controls(den), []);
  assert.deepEqual(controls(hall), [room.entities[2]]);
});

test('kiosk access and device restrictions both apply', () => {
  const device = { id: 'fan.den', state: 'off' };
  const settings = { mode: 'control', bindings: {} };
  assert.equal(canControl(device, false, settings), true);
  assert.equal(canControl(device, false, { ...settings, mode: 'view' }), false);
  settings.bindings['admin:fan.den'] = '1';
  assert.equal(canControl(device, false, settings), false);
  assert.equal(canControl(device, true, settings), true);
  assert.equal(canControl({ ...device, state: 'unavailable' }, true, settings), false);
});

test('unlinking an area never assigns all unplaced devices to it', () => {
  const unassigned = { ...room, id: '', name: 'Unassigned' };
  const bindings = { 'area:Den': '', 'room:fan.den': 'Den' };
  assert.equal(matchArea('Den', [unassigned], bindings), undefined);
  assert.deepEqual(controls(roomInventory(['Den'], [unassigned], bindings)[0]), [room.entities[2]]);
});

import { teslaData } from '../src/components/smart/tesla.ts';

test('Wall Connector distinguishes unplugged, connected, charging and finished with independent energy units', () => {
  const status = {
    id: 'sensor.wall_connector_status',
    name: 'Status',
    kind: 'wall_connector',
    state: 'not_connected',
    unit: '',
  };
  const entities = [
    status,
    { ...status, id: 'sensor.wall_connector_session_energy', state: '1250', unit: 'Wh' },
    { ...status, id: 'sensor.wall_connector_energy', state: '42', unit: 'kWh' },
  ];
  const read = () => teslaData([{ id: '', entities }], {});
  assert.equal(read().status, 'Vehicle not connected');
  assert.equal(read().label, 'Not charging');
  assert.equal(read().session, (1.25).toLocaleString() + ' kWh');
  assert.equal(read().lifetime, '42 kWh');
  for (const state of ['connected', 'charging_finished', 'unavailable', 'charging', 'charging_reduced']) {
    status.state = state;
    assert.equal(read().charging, ['charging', 'charging_reduced'].includes(state));
    assert.equal(read().home, false);
  }
  entities[1].state = 'unavailable';
  assert.equal(read().session, '—');
});

test('only an explicit Home from a single matching vehicle places the car on the plan', () => {
  const car = { id: 'device_tracker.model_y', kind: 'tesla_tracker', name: 'Vehicle', state: 'Home' };
  const entities = [car];
  const read = (b = {}) => teslaData([{ entities }], b).home;
  assert.equal(read(), true);
  for (const state of ['not_home', 'unavailable', 'unknown', 'work', 'away']) {
    car.state = state;
    assert.equal(read(), false);
  }
  entities.push({ ...car, id: 'device_tracker.another', state: 'home' });
  assert.equal(read(), false);
  assert.equal(read({ 'tesla:tracker': 'device_tracker.another' }), true);
  assert.equal(read({ 'tesla:tracker': 'device_tracker.missing' }), false);
});

import { christmasEnabled, christmasSource } from '../src/components/smart/christmas.ts';

test('Christmas controls are optional, with separate exterior and room assignments', () => {
  const blank = { photos: [] };
  const styled = { photos: [{ christmasPaths: ['M0 1L2 3'] }] };
  assert.equal(christmasEnabled(blank, {}), false);
  assert.equal(christmasEnabled(styled, {}), true);
  assert.equal(christmasEnabled(styled, { 'christmas:enabled': '0' }), false);
  const bindings = { 'christmas:front': 'light.desk', 'christmas:room:Hall': 'light.desk' };
  const lookup = (name) => christmasSource(name, [room, undefined], ['Den', 'Hall'], bindings);
  assert.equal(lookup(undefined).entity.id, 'light.desk');
  assert.equal(lookup('Hall').entity, undefined);
  assert.equal(lookup('Den').entity, undefined);
  assert.deepEqual(
    lookup('Den').options.map((d) => d.id),
    ['light.desk'],
  );
  assert.equal(
    christmasSource(undefined, roomInventory(['Den'], [room], { 'hide:light.desk': '1' }), ['Den'], bindings)
      .entity,
    undefined,
  );
});

import { markerFrame, markersIn, soundControl } from '../src/components/smart/markers.ts';

test('camera and sound icons stay independent and scoped to one scene', () => {
  const m = { kind: 'nanit', x: 30, y: 40, label: 'Monitor', scene: 'room:Den' };
  const bindings = {
    'marker:1': JSON.stringify(m),
    'marker:2': JSON.stringify({ ...m, kind: 'sound' }),
    'marker:invalid': 'bad json',
    'area:Den': 'den',
  };
  assert.deepEqual(
    markersIn('room:Den', bindings).map((row) => row.marker.kind),
    ['nanit', 'sound'],
  );
  assert.equal(markersIn('exterior', bindings).length, 0);
  assert.equal(soundControl({ id: 'media_player.sound', state: 'playing' }).state, 'on');
  assert.equal(soundControl({ id: 'media_player.sound', state: 'idle' }).state, 'off');
  assert.equal(soundControl({ id: 'media_player.sound', state: 'unavailable' }).state, 'unavailable');
});
test('floor marker follows the same physical point after projection changes', () => {
  const frame = (path) => markerFrame({ bounds: [0, 0, 100, 100], shapes: [[0, path, '', 'surface']] });
  const start = frame('M0,0 100,0 100,100 0,100Z');
  const rotated = frame('M100,2.4e-16 100,100 0,100 0,0Z');
  const { x, y } = start.store(25, 40);
  const target = rotated.display(x, y);
  assert.equal(target.x, 60);
  assert.equal(target.y, 25);
});

import { volumePercent } from '../src/components/smart/markers.ts';
test('Sound + Light handles volume as a percentage or a media player fraction', () => {
  assert.equal(volumePercent({ id: 'number.noise_volume', state: '36' }), 36);
  assert.equal(volumePercent({ id: 'media_player.noise', state: 'idle', volume: 0.37 }), 37);
  assert.equal(volumePercent({ id: 'media_player.noise', state: 'playing', volume: 0 }), 0);
  assert.equal(volumePercent({ id: 'number.noise_volume', state: 'unavailable' }), undefined);
});

test('vehicle GPS wins over a generic presence tracker, destination and charger', () => {
  const gps = { id: 'device_tracker.ev_location_tracker', state: 'home', name: 'Car', kind: 'tesla_tracker' };
  const entities = [
    gps,
    ...['teslawallconnector', 'ev_destination_location_tracker', 'tesla'].map((name) => ({
      ...gps,
      id: 'device_tracker.' + name,
      name,
    })),
  ];
  const read = (bindings = {}) => teslaData([{ entities }], bindings).home;
  assert.equal(read(), true);
  assert.equal(read({ 'tesla:tracker': 'disabled' }), false);
  assert.equal(read({ ['hide:' + gps.id]: '1' }), false);
  gps.state = 'away';
  assert.equal(read(), false);
  assert.equal(read({ 'tesla:tracker': 'device_tracker.tesla' }), true);
  entities.push({ ...gps, id: 'device_tracker.other_location_tracker', state: 'home' });
  assert.equal(read(), false);
  assert.equal(teslaData([{ entities: entities.slice(1, 3) }], {}).home, false);
});

test('card names keep overrides and distinguish controls after trimming repeated names and IDs', () => {
  const names = [
    'Den - Spots',
    'Brand Dryer (MODEL_01) Drum light',
    'Den Fan',
    'Task ABC123',
    'Task ABC124',
    'Den Sound & Light Light',
    'Den Sound & Light Sound',
  ];
  const devices = names.map((name, i) => ({ id: 'light.' + i, name }));
  const labels = deviceTitles(devices, 'Den', { 'label:light.2': 'Den ceiling fan' });
  assert.deepEqual(
    [...labels.values()],
    ['Spots', 'Dryer Drum light', 'Den ceiling fan', 'Task ABC123', 'Task ABC124', 'Light', 'Sound'],
  );
  assert.deepEqual(
    devices.map((d) => d.name),
    names,
  );
});

import {
  laundryReadings,
  roomTemperature,
  temperatureSensors,
  reading,
} from '../src/components/smart/readings.ts';

test('front lights can use an unassigned plug while room lights stay scoped and hidden switches stay hidden', () => {
  const plug = { id: 'switch.outdoor', state: 'on' };
  const areas = [room, { id: '', entities: [plug, { id: 'switch.hidden' }, { id: 'lock.front' }] }];
  const bindings = { 'christmas:front': plug.id, 'hide:switch.hidden': '1', 'christmas:room:Den': plug.id };
  const front = christmasSource(undefined, [room], ['Den'], bindings, areas);
  assert.equal(front.entity, plug);
  assert.deepEqual(
    front.options.map((d) => d.id),
    ['light.desk', plug.id],
  );
  assert.equal(christmasSource('Den', [room], ['Den'], bindings, areas).entity, undefined);
  assert.equal(
    christmasSource(undefined, [room], ['Den'], { ...bindings, ['hide:' + plug.id]: '1' }, areas).entity,
    undefined,
  );
});

test('room temperature can follow a selected sensor across areas while respecting visibility and offline readings', () => {
  const local = { id: 'sensor.room', kind: 'temperature', state: '72.57', unit: '°F' };
  const other = { ...local, id: 'sensor.hall', state: '70' };
  const den = { entities: [local] };
  const sensors = temperatureSensors([den, { entities: [other, { id: 'switch.ac', kind: 'temperature' }] }]);
  const source = { 'temperature:Den': other.id };
  assert.equal(sensors.size, 2);
  assert.equal(reading(roomTemperature('Den', den, sensors, {})), '72.6°F');
  assert.equal(reading(roomTemperature('Den', den, sensors, source)), '70°F');
  assert.equal(roomTemperature('Den', { entities: [local, other] }, sensors, {}), undefined);
  assert.equal(roomTemperature('Den', den, sensors, { ...source, 'hide:sensor.hall': '1' }), undefined);
  assert.equal(roomTemperature('Den', den, sensors, { 'temperature:Den': 'off' }), undefined);
  assert.equal(roomTemperature('Den', den, sensors, { 'temperature:Den': 'sensor.gone' }), undefined);
  assert.equal(reading({ ...other, state: 'unavailable' }), undefined);
});

test('laundry separates cycle state and progress from hidden drum switches and sensor overrides', () => {
  const sensor = (kind, id, state, unit = '') => ({
    kind,
    id: 'sensor.' + kind + '_' + id,
    name: id,
    state,
    unit,
  });
  const areas = [
    {
      id: '',
      entities: [
        sensor('washer', 'progress_percentage', '45', '%'),
        sensor('washer', 'progress', 'rinse'),
        sensor('washer', 'completion_minutes', '14', 'min'),
        sensor('dryer', 'machine_state', 'idle'),
        sensor('dryer', 'progress', 'unknown'),
        sensor('dryer', 'completion_minutes', '0', 'min'),
        { id: 'light.drum', state: 'off' },
      ],
    },
  ];
  const rooms = roomInventory(['Laundry Room', 'Hall'], areas, { 'hide:light.drum': '1' });
  assert.deepEqual(laundryReadings(rooms[0]), [
    { kind: 'washer', name: 'Washer', value: 'Rinsing', details: '45% · 14 min left' },
    { kind: 'dryer', name: 'Dryer', value: 'Idle', details: '' },
  ]);
  assert.deepEqual(controls(rooms[0]), []);
  assert.deepEqual(laundryReadings(rooms[1]), []);
  assert.equal(
    laundryReadings({
      entities: [sensor('washer', 'progress', 'wash'), sensor('washer', 'machine_state', 'pause')],
    })[0].value,
    'Paused',
  );
  assert.equal(
    laundryReadings({ entities: [sensor('dryer', 'machine_state', 'unavailable')] })[0].value,
    'Unavailable',
  );
});
