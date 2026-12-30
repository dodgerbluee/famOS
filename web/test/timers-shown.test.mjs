import assert from 'node:assert/strict';
import test from 'node:test';
import { shownTimers } from '../src/lib/timers.ts';

test('finished timers go last and leave after an hour', () => {
  const now = Date.parse('2026-12-29T12:00:00Z');
  const timer = (id, minutes, status = 'running') => ({ id, status, endsAt: new Date(now + minutes * 60_000).toISOString(), remainingSeconds: status === 'paused' ? 30 : 0 });
  const timers = [timer('old', -61), timer('rang', -5, 'complete'), timer('later', 20), timer('soon', 2), timer('paused', -300, 'paused')];
  assert.deepEqual(shownTimers(timers, now).map(({ id }) => id), ['paused', 'soon', 'later', 'rang']);
});
