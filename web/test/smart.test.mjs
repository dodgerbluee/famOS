import assert from 'node:assert/strict';
import test from 'node:test';
import { matchArea, controls, matchFixture } from '../src/components/smart/model.ts';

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
