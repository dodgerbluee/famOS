import assert from 'node:assert/strict';
import test from 'node:test';
import { matchArea, controls, matchFixture, roomInventory, canControl } from '../src/components/smart/model.ts';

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
