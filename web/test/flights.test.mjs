import assert from 'node:assert/strict';
import test from 'node:test';
import { agoWords, closestPass, labelsThatFit, moved, passWords, rings, skyFacts, whereToLook } from '../src/components/flights/model.ts';

const plane = (change) => ({ id: 'a', x: 0, y: 0, altitudeFt: 30_000, speedKt: 360, heading: 90, onGround: false, routeKm: 0, trail: [], ...change });

test('an aircraft is carried on along its course, but not for ever without news', () => {
  // 360 knots is 0.1852 km each second.
  const later = moved(plane({ x: -10 }), 10);
  assert.ok(Math.abs(later.x - -8.148) < 1e-6 && Math.abs(later.y) < 1e-6);
  assert.equal(moved(plane(), 9_000).x, moved(plane(), 90).x);
  assert.equal(moved(plane({ onGround: true }), 10).x, 0);
  assert.equal(moved(plane({ heading: null }), 10).x, 0);
});

test('the closest pass is found ahead only', () => {
  const pass = closestPass(plane({ x: -18.52, y: 3 }));
  assert.equal(Math.round(pass.seconds), 100);
  assert.ok(Math.abs(pass.km - 3) < 1e-6);
  assert.equal(closestPass(plane({ x: 5 })), null);
  assert.equal(passWords(plane({ x: -18.52, y: 3 }), 'metric'), 'In 2 min, 3 km away');
  assert.equal(passWords(plane({ x: 5 }), 'metric'), 'Flying away from home');
});

test('where to look says the direction and how far up', () => {
  assert.equal(whereToLook(plane({ x: 1, y: 1 })), 'Almost straight up');
  assert.equal(whereToLook(plane({ x: 0, y: -10 })), 'To the south, about halfway up');
  assert.equal(whereToLook(plane({ x: -20, y: 20 })), 'To the north-west, low in the sky');
  assert.equal(whereToLook(plane({ x: 90, y: 0 })), 'To the east, near the horizon');
  assert.equal(whereToLook(plane({ x: -1, y: 30, onGround: true })), 'On the ground, to the north');
});

test('rings are round numbers in both units', () => {
  assert.deepEqual(rings(50, 'metric').map((ring) => ring.label), ['20 km', '40 km']);
  assert.deepEqual(rings(50, 'imperial').map((ring) => ring.label), ['10 mi', '20 mi', '30 mi']);
});

test('names that would cover one another are left out, later ones first', () => {
  const box = (name, x) => ({ name, x, y: 0, width: 50, height: 20 });
  assert.deepEqual(labelsThatFit([box('first', 0), box('covered', 30), box('clear', 60)]).map(({ name }) => name), ['first', 'clear']);
});

test('what stands out leaves out parked aircraft and unknown routes', () => {
  const facts = skyFacts([plane({ id: 'parked', onGround: true, altitudeFt: 90_000 }), plane({ id: 'up' })], 'imperial');
  assert.deepEqual(facts.map(({ label, flight }) => [label, flight.id]), [['Highest', 'up'], ['Fastest', 'up']]);
});

test('how long ago is said in the largest whole unit', () => {
  assert.deepEqual([-5, 59, 60, 3_599, 3_600, 7_200, 86_400, 200_000].map(agoWords), ['Just now', 'Just now', '1 min ago', '59 min ago', '1 hour ago', '2 hours ago', '1 day ago', '2 days ago']);
});
