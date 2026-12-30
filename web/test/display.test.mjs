import assert from 'node:assert/strict';
import test from 'node:test';
import { firstWeekday, setDisplay } from '../src/lib/display.ts';
import { formatMoney, parseMoney, signedMoney } from '../src/lib/money.ts';
import { formatDate, formatTime } from '../src/lib/timeFormat.ts';

const midnight = '2026-12-25T06:05:00Z';
const zone = 'America/Chicago';

test('a household can choose its clock, money and first day of the week', () => {
  assert.equal(setDisplay({ clock: '24', currencySymbol: '€', weekStart: 'monday' }), true);
  assert.equal(setDisplay({ clock: '24' }), false);
  assert.equal(formatTime(midnight, zone), '00:05');
  assert.equal(formatDate(midnight, zone, { hour: 'numeric' }), '00');
  assert.equal(formatMoney(-250), '−€2.50');
  assert.equal(firstWeekday(), 1);
  setDisplay({ clock: '12', currencySymbol: '$', weekStart: 'sunday' });
  assert.equal(formatTime(midnight, zone), '12:05 AM');
  assert.equal(signedMoney(250), '+$2.50');
});

test('amounts can be typed with a point or a comma', () => {
  const amounts = { '1.50': 150, '1,50': 150, ',5': 50, '1,250.00': 125000, '1,250': 125000, '12': 1200, '3.': 300, '': 0, '1.2.3': 0, '1,2,3': 0, 'ten': 0 };
  for (const [typed, cents] of Object.entries(amounts)) assert.equal(parseMoney(typed), cents, typed);
});
