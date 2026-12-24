import assert from 'node:assert/strict';
import test from 'node:test';
import { formatDate, formatTime } from '../src/lib/timeFormat.ts';

const afternoon = '2026-12-24T19:34:53Z';
const zone = 'America/Chicago';

test('dashboard times stay 12-hour with AM/PM', () => {
  assert.equal(formatTime(afternoon, zone), '1:34 PM');
  assert.equal(formatTime(afternoon, zone, { hour: 'numeric', minute: '2-digit', second: '2-digit' }), '1:34:53 PM');
  assert.equal(formatDate(afternoon, zone, { hour: 'numeric' }), '1 PM');
  assert.equal(formatDate(afternoon, zone, { hour: 'numeric', minute: '2-digit' }), '1:34 PM');
});

test('calendar edit fields can still request 24-hour values', () => {
  assert.equal(formatTime(afternoon, zone, { hour: '2-digit', minute: '2-digit', hour12: false }), '13:34');
});
