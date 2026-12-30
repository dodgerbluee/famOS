import assert from 'node:assert/strict';
import test from 'node:test';
import { moveStart, timesPayload, timesProblem } from '../src/components/calendar/eventTimes.ts';

const trip = { allDay: true, startDate: '2026-02-26', startTime: '09:00', endDate: '2026-03-02', endTime: '10:00' };

test('moving an event keeps its length', () => {
  assert.equal(moveStart(trip, '2026-12-30').endDate, '2027-01-03');
  assert.equal(moveStart({ ...trip, endDate: trip.startDate }, '2026-03-08').endDate, '2026-03-08');
});

test('an event has to end after it starts', () => {
  assert.equal(timesProblem(trip), '');
  assert.match(timesProblem({ ...trip, endDate: '2026-02-01' }), /end date/);
  const meeting = { ...trip, allDay: false, endDate: trip.startDate };
  assert.equal(timesProblem(meeting), '');
  assert.match(timesProblem({ ...meeting, endTime: '09:00' }), /end time/);
  assert.equal(timesProblem({ ...meeting, endDate: '2026-02-27', endTime: '01:00' }), '');
  assert.match(timesProblem({ ...meeting, startTime: '' }), /valid/);
  assert.deepEqual(timesPayload(trip), { startAt: '2026-02-26T00:00', endAt: '2026-03-02T23:59', allDay: true });
});

test('the end follows the start time', async () => {
  const { moveStartTime, newTimes } = await import('../src/components/calendar/eventTimes.ts');
  const times = { allDay: false, startDate: '2026-12-29', startTime: '09:00', endDate: '2026-12-29', endTime: '10:30' };
  assert.deepEqual(moveStartTime(times, '18:00'), { ...times, startTime: '18:00', endTime: '19:30' });
  assert.deepEqual(moveStartTime(times, '23:00'), { ...times, startTime: '23:00', endDate: '2026-12-30', endTime: '00:30' });
  assert.equal(moveStartTime(times, '').endTime, '10:30');
  assert.deepEqual([newTimes('2026-12-29', '14:20').startTime, newTimes('2026-12-29', '23:50').endTime, newTimes('2026-12-30').startTime], ['15:00', '23:00', '09:00']);
});

test('an all-day event that ends at midnight is on one day less', async () => {
  const { isMultiDayEvent, lastDayKey, eventSpansDate } = await import('../src/lib/calendar.ts');
  const event = (endAt) => ({ allDay: true, startAt: '2026-12-29T00:00:00-06:00', endAt });
  assert.equal(isMultiDayEvent(event('2026-12-30T00:00:00-06:00'), 'America/Chicago'), false);
  assert.equal(lastDayKey(event('2026-12-31T00:00:00-06:00'), 'America/Chicago'), '2026-12-30');
  assert.equal(eventSpansDate(event('2026-12-31T23:59:00-06:00'), '2026-12-31', 'America/Chicago'), true);
  assert.equal(eventSpansDate(event('2026-12-31T00:00:00-06:00'), '2026-12-31', 'America/Chicago'), false);
});

test('Home can sum up the day without AI', async () => {
  const { daySummary } = await import('../src/lib/daySummary.ts');
  const zone = 'America/Chicago';
  const at = (time) => `2026-12-29T${time}:00-06:00`;
  const event = (title, from, to) => ({ title, allDay: false, startAt: at(from), endAt: at(to) });
  const events = [event('Swim', '08:00', '09:00'), event('Dentist', '13:00', '14:00'), event('Dinner', '18:00', '19:00')];
  const chores = [{ tasks: [{ done: true }, { done: false }] }];
  const say = (list, tasks, time) => daySummary(list, tasks, '2026-12-29', new Date(at(time)), zone);
  assert.match(say(events, chores, '10:00'), /^2 things on the calendar\. Next is Dentist at 1:00\sPM\. 1 chore to go\.$/);
  assert.equal(say(events, [{ tasks: [{ done: true }] }], '20:00'), 'Nothing more on the calendar today. Every chore is done!');
  assert.equal(say(events, [], '18:30'), 'Today: Dinner.');
});

test('a calendar rule is read back into the choices of the form', async () => {
  const { readRepeat } = await import('../src/components/calendar/repeats.ts');
  const read = (rule) => readRepeat(rule, 'America/Chicago');
  assert.deepEqual(read(''), { repeat: '', until: '', days: [] });
  // The end of January 5 in Chicago is already January 6 in UTC.
  assert.deepEqual(read('FREQ=WEEKLY;UNTIL=20270106T055959Z'), { repeat: 'weekly', until: '2027-01-05', days: [] });
  assert.deepEqual(read('FREQ=DAILY;UNTIL=20270105'), { repeat: 'daily', until: '2027-01-05', days: [] });
  for (const [rule, repeat] of [
    ['FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', 'weekdays'], ['FREQ=WEEKLY;INTERVAL=2', 'biweekly'],
    ['FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1', 'monthly'], ['FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1', 'yearly'],
    ['FREQ=WEEKLY;BYDAY=TU,TH', 'weekly'], ['FREQ=MONTHLY;BYDAY=2TU', 'monthly-weekday'], ['FREQ=MONTHLY;BYDAY=2TU,4TU', 'custom'], ['FREQ=WEEKLY;INTERVAL=3', 'custom'], ['FREQ=DAILY;COUNT=5', 'custom'], ['FREQ=HOURLY', 'custom'],
  ]) assert.equal(read(rule).repeat, repeat, rule);
});

test('an event over midnight says when it starts and ends', async () => {
  const { barLabel, describeWhen, isMultiDayEvent, lastDayKey } = await import('../src/lib/calendar.ts');
  const zone = 'America/Chicago';
  const event = (startAt, endAt, allDay = false) => ({ title: 'Party', allDay, startAt: `${startAt}:00-06:00`, endAt: `${endAt}:00-06:00` });
  const say = (item) => Object.values(describeWhen(item, zone, { month: 'short', day: 'numeric' })).join(' | ').replaceAll('\u202f', ' ');
  const late = event('2026-12-30T21:00', '2026-12-31T00:00');
  assert.equal(isMultiDayEvent(late, zone), false);
  assert.equal(say(late), 'Dec 30 | 9:00 PM – 12:00 AM');
  const party = event('2026-12-31T19:00', '2027-01-01T00:30');
  assert.equal(lastDayKey(party, zone), '2027-01-01');
  assert.equal(say(party), 'Dec 31, 7:00 PM – Jan 1, 12:30 AM | ');
  assert.match(barLabel(party, true, zone), /^7:00.PM Party$/);
  assert.equal(barLabel(party, false, zone), '↳ Party');
  assert.equal(say(event('2027-01-14T00:00', '2027-01-17T00:00', true)), 'Jan 14 – Jan 16 | All day');
  assert.equal(say(event('2027-01-14T00:00', '2027-01-14T23:59', true)), 'Jan 14 | All day');
});

test('chosen days are sent to the server and said in words', async () => {
  const { readRepeat, repeatLabel, repeatPayload } = await import('../src/components/calendar/repeats.ts');
  const tuesday = '2027-02-09';
  const twice = readRepeat('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH', 'America/Chicago');
  assert.equal(repeatPayload(twice, tuesday), 'biweekly:TU,TH');
  assert.equal(repeatLabel(twice.repeat, tuesday, twice.days), 'Every 2 weeks on Tue, Thu');
  assert.equal(repeatPayload({ repeat: 'weekly', until: '', days: [] }, tuesday), 'weekly');
  assert.equal(repeatPayload({ repeat: 'weekly', until: '', days: ['WE', 'MO'] }, tuesday), 'weekly:MO,WE');
  assert.equal(repeatLabel('monthly-weekday', tuesday), 'Every month on the second Tuesday');
  assert.equal(repeatLabel('monthly-weekday', '2027-03-30'), 'Every month on the last Tuesday');
});

test('only a timed event that is on right now is marked', async () => {
  const { getEventVisualState } = await import('../src/lib/calendar.ts');
  const event = { allDay: false, startAt: '2027-01-05T10:00:00Z', endAt: '2027-01-05T11:00:00Z' };
  const at = (time, item = event) => getEventVisualState(item, new Date(`2027-01-05T${time}:00Z`));
  assert.deepEqual([at('09:59'), at('10:00'), at('10:59'), at('11:00')], ['normal', 'highlight', 'highlight', 'muted']);
  assert.equal(at('10:30', { ...event, allDay: true }), 'normal');
});

test('a countdown says Today on its day', async () => {
  const { countdownDays } = await import('../src/lib/countdowns.ts');
  assert.deepEqual([0, 1, 12].map((days) => countdownDays(days).spoken), ['Today', '1 day to go', '12 days to go']);
});
