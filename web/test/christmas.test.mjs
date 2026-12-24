import test from 'node:test';
import assert from 'node:assert/strict';
import { christmasDay, timeRemaining } from '../src/components/christmas/dates.ts';
import { holidayDevices } from '../src/components/christmas/devices.ts';

test('only December 24 and 25 open the Christmas dashboard each year', () => {
  assert.equal(christmasDay('2026-12-23'), null);
  assert.equal(christmasDay('2026-12-24'), 'eve');
  assert.equal(christmasDay('2027-12-25'), 'day');
  assert.equal(christmasDay('2026-12-26'), null);
  const midnight = Date.parse('2026-12-25T00:00:00-06:00');
  assert.deepEqual(timeRemaining(midnight, Date.parse('2026-12-24T21:01:02-06:00')), [2, 58, 58]);
  assert.deepEqual(timeRemaining(midnight, midnight - 1), [0, 0, 1]);
  assert.deepEqual(timeRemaining(midnight, midnight + 5000), [0, 0, 0]);
});

test('holiday switch matching honors mapped rooms, hidden devices and picture-only choices', () => {
  const areas = [
    {
      id: 'den',
      name: 'Den',
      entities: [
        { id: 'switch.tree', name: 'Lights', state: 'on' },
        { id: 'switch.fire', name: 'Fireplace', state: 'off' },
      ],
    },
    { id: '', name: 'Other', entities: [{ id: 'switch.plug', name: 'Outdoor plug', state: 'on' }] },
  ];
  const profile = {
    rooms: ['Kitchen', 'Lounge'],
    photos: [{ room: 1, christmasPaths: ['M0 0'], devices: [{ name: 'Fireplace', domain: 'switch' }] }],
  };
  const bindings = {
    'area:Lounge': 'den',
    'christmas:front': 'switch.plug',
    'christmas:room:Lounge': 'switch.tree',
  };
  const read = () => holidayDevices({ profile, bindings }, areas, 'Lounge');
  assert.equal(read().room, 1);
  assert.deepEqual(
    read().sources.map((s) => s.device?.id),
    ['switch.plug', 'switch.tree', 'switch.fire'],
  );
  bindings['hide:switch.fire'] = '1';
  bindings['hide:switch.plug'] = '1';
  bindings['christmas:room:Lounge'] = 'switch.plug';
  assert.deepEqual(
    read().sources.map((s) => s.device),
    [undefined, undefined, undefined],
  );
  assert.equal(read().sources[2].visible, false);
  delete bindings['christmas:front'];
  bindings['christmas:room:Lounge'] = 'hidden';
  assert.equal(read().sources[0].source.id, undefined);
  assert.equal(read().sources[1].visible, false);
  bindings['christmas:enabled'] = '0';
  assert.ok(read().sources.every((s) => !s.visible));
  assert.equal(holidayDevices(undefined, [], 'Lounge').canEnter, false);
});
