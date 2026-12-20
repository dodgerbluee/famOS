import assert from 'node:assert/strict';
import test from 'node:test';
import { isDaylight, sceneImage } from '../src/components/smart/daylight.ts';

test('Smart uses local sunrise inclusive and sunset exclusive across UTC midnight', () => {
  const weather = { sunrise: '2026-07-01T05:24', sunset: '2026-07-01T20:30' };
  const day = (time) => isDaylight(new Date(time), 'America/Chicago', weather);
  assert.equal(day('2026-07-01T10:23Z'), false);
  assert.equal(day('2026-07-01T10:24Z'), true);
  assert.equal(day('2026-07-02T01:29Z'), true);
  assert.equal(day('2026-07-02T01:30Z'), false);
  assert.equal(day('2026-07-02T10:24Z'), false);
});

test('Smart falls back to local hours and keeps the base image until a day image exists', () => {
  const photo = { image: 'original', dayImage: 'day' };
  assert.equal(isDaylight(new Date('2026-12-01T13:00Z'), 'America/Chicago'), true);
  assert.equal(isDaylight(new Date('2026-12-02T01:00Z'), 'America/Chicago'), false);
  assert.equal(sceneImage(photo, true), 'day');
  assert.equal(sceneImage(photo, false), 'original');
  assert.equal(sceneImage({ image: 'original' }, true), 'original');
});
