import assert from 'node:assert/strict';
import test from 'node:test';
import { formatMoney, parseMoney, signedMoney } from '../src/lib/money.ts';
import { ageOn } from '../src/lib/people.ts';
import { dayResult, streakLength } from '../src/lib/streaks.ts';
import { formatDuration, justFinished, secondsLeft } from '../src/lib/timers.ts';

test('money is shown in dollars and kept in whole cents', () => {
  assert.equal(formatMoney(1205), '$12.05');
  assert.equal(formatMoney(-50), '−$0.50');
  assert.equal(formatMoney(123456789), '$1,234,567.89');
  assert.equal(signedMoney(500), '+$5.00');
  assert.equal(signedMoney(-500), '−$5.00');
  assert.equal(signedMoney(0), '$0.00');
  assert.equal(parseMoney('0.29'), 29);
  assert.equal(parseMoney('19.99'), 1999);
  assert.equal(parseMoney(''), 0);
  assert.equal(parseMoney('abc'), 0);
});

test('age changes on the birthday itself', () => {
  assert.equal(ageOn('2016-12-29', '2026-12-28'), 9);
  assert.equal(ageOn('2016-12-29', '2026-12-29'), 10);
  assert.equal(ageOn('', '2026-12-29'), null);
  assert.equal(ageOn('2030-01-01', '2026-12-29'), null);
});

const day = (dateKey, completed, total, memberId = 'kid') => ({ dateKey, completed, total, memberId });

test('a day is done, partly done, missed or free', () => {
  assert.equal(dayResult(day('2026-12-01', 3, 3)), 'done');
  assert.equal(dayResult(day('2026-12-01', 1, 3)), 'part');
  assert.equal(dayResult(day('2026-12-01', 0, 3)), 'missed');
  assert.equal(dayResult(day('2026-12-01', 0, 0)), 'free');
  assert.equal(dayResult(undefined), 'free');
});

test('an unfinished today does not break a streak, but an unfinished yesterday does', () => {
  const past = [day('2026-12-26', 2, 2), day('2026-12-27', 0, 0), day('2026-12-28', 2, 2)];
  assert.equal(streakLength([...past, day('2026-12-29', 1, 2)], 'kid', '2026-12-29'), 2);
  assert.equal(streakLength([...past, day('2026-12-29', 2, 2)], 'kid', '2026-12-29'), 3);
  assert.equal(streakLength([day('2026-12-27', 2, 2), day('2026-12-28', 1, 2)], 'kid', '2026-12-29'), 0);
  assert.equal(streakLength(past, 'someone-else', '2026-12-29'), 0);
});

const now = Date.parse('2026-12-29T12:00:00Z');
const timer = (over) => ({ id: 't', title: 'Pasta', status: 'running', endsAt: '2026-12-29T12:01:30Z', remainingSeconds: 90, ...over });

test('timers count down while running and hold still while paused', () => {
  assert.equal(secondsLeft(timer(), now), 90);
  assert.equal(secondsLeft(timer(), now + 200_000), 0);
  assert.equal(secondsLeft(timer({ status: 'paused', remainingSeconds: 42 }), now + 200_000), 42);
  assert.equal(formatDuration(65), '01:05');
  assert.equal(formatDuration(3_725), '1:02:05');
});

test('only timers that ran out recently ring', () => {
  const ends = Date.parse(timer().endsAt);
  assert.equal(justFinished([timer()], ends - 1, 60_000).length, 0);
  assert.equal(justFinished([timer()], ends, 60_000).length, 1);
  assert.equal(justFinished([timer()], ends + 60_000, 60_000).length, 0);
  assert.equal(justFinished([timer({ status: 'paused' })], ends, 60_000).length, 0);
});

test('a screen with a wrong clock counts down to the same moment', async () => {
  const { noteServerTime, onThisClock } = await import('../src/lib/serverClock.ts');
  const real = Date.parse('2026-12-29T10:00:00Z');
  const date = new Date(real).toUTCString();
  noteServerTime(date, real + 120_000);
  assert.equal(onThisClock('2026-12-29T10:05:00Z'), '2026-12-29T10:07:00.000Z');
  noteServerTime(null, real);
  assert.equal(onThisClock('2026-12-29T10:05:00Z'), '2026-12-29T10:07:00.000Z');
  noteServerTime(date, real + 900);
  assert.equal(onThisClock('2026-12-29T10:05:00Z'), '2026-12-29T10:05:00Z');
});

test('weather leaves out hours that are over and knows its age', async () => {
  const { asOf } = await import('../src/lib/weatherAge.ts');
  const weather = { fetchedAt: '2026-12-29T08:00:00-06:00', hourly: ['08', '09', '10'].map((hour) => ({ time: `2026-12-29T${hour}:00:00-06:00` })) };
  const { age, hours } = asOf(weather, new Date('2026-12-29T09:30:00-06:00'));
  assert.equal(age, 90 * 60_000);
  assert.equal(hours.length, 2);
  assert.deepEqual(asOf(undefined, new Date()).hours, []);
});
