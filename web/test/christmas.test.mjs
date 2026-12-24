import assert from 'node:assert/strict';
import test from 'node:test';
import {
  chicagoClock,
  christmasCalendarDay,
  parseChristmasOverride,
  remainingUntilChristmasMorning,
  resolveChristmasHome,
} from '../src/lib/christmas.ts';

test('Christmas Home uses America/Chicago dates, including the UTC midnight offset', () => {
  // 2026-12-24 00:00:00 CST is 06:00 UTC.
  assert.equal(christmasCalendarDay(new Date('2026-12-24T05:59:59Z')), null);
  assert.equal(christmasCalendarDay(new Date('2026-12-24T06:00:00Z')), 'eve');
  assert.equal(christmasCalendarDay(new Date('2026-12-25T05:59:59Z')), 'eve');
  assert.equal(christmasCalendarDay(new Date('2026-12-25T06:00:00Z')), 'day');
  assert.equal(christmasCalendarDay(new Date('2026-12-26T05:59:59Z')), 'day');
  assert.equal(christmasCalendarDay(new Date('2026-12-26T06:00:00Z')), null);
});

test('Christmas Eve switches to Christmas Day at midnight Central time', () => {
  const before = resolveChristmasHome(new Date('2026-12-25T05:59:59Z'));
  const after = resolveChristmasHome(new Date('2026-12-25T06:00:00Z'));
  assert.deepEqual(before, { active: true, mode: 'eve', preview: false, calendar: 'eve' });
  assert.deepEqual(after, { active: true, mode: 'day', preview: false, calendar: 'day' });
  assert.equal(remainingUntilChristmasMorning(new Date('2026-12-25T05:59:59Z')), 1);
  assert.equal(remainingUntilChristmasMorning(new Date('2026-12-25T06:00:00Z')), 0);
});

test('outside December 24-25 the normal Home page stays in place', () => {
  const state = resolveChristmasHome(new Date('2026-12-23T18:00:00Z'));
  assert.equal(state.active, false);
  assert.equal(state.calendar, null);
  assert.equal(resolveChristmasHome(new Date('2026-07-04T17:00:00Z')).active, false);
});

test('query-param overrides preview Eve, Day, or the classic Home page', () => {
  const july = new Date('2026-07-04T17:00:00Z');
  assert.equal(parseChristmasOverride('?christmas=eve'), 'eve');
  assert.equal(parseChristmasOverride('christmas=day'), 'day');
  assert.equal(parseChristmasOverride('?christmas=off'), 'off');
  assert.equal(parseChristmasOverride('?home=normal'), 'off');
  assert.deepEqual(resolveChristmasHome(july, '?christmas=eve'), {
    active: true,
    mode: 'eve',
    preview: true,
    calendar: null,
  });
  assert.equal(resolveChristmasHome(new Date('2026-12-24T18:00:00Z'), '?christmas=off').active, false);
  assert.equal(resolveChristmasHome(new Date('2026-12-24T18:00:00Z'), '?christmas=day').mode, 'day');
});

test('Chicago clock parts stay on Central wall time', () => {
  const clock = chicagoClock(new Date('2026-12-25T06:00:00Z'));
  assert.equal(clock.month, 12);
  assert.equal(clock.day, 25);
  assert.equal(clock.hour, 0);
  assert.equal(clock.minute, 0);
  assert.equal(clock.second, 0);
});
