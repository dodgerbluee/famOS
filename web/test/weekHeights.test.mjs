import assert from 'node:assert/strict';
import test from 'node:test';
import { weekHeights } from '../src/lib/weekHeights.ts';

test('a full week gets room from the empty ones, and none gets too little', () => {
  const quiet = { least: 100, wanted: 44 };
  assert.deepEqual(weekHeights(800, [quiet, quiet, quiet, quiet]), [200, 200, 200, 200]);
  assert.deepEqual(weekHeights(600, [quiet, { least: 100, wanted: 300 }, quiet, quiet]), [100, 300, 100, 100]);
  assert.deepEqual(weekHeights(500, [quiet, { least: 100, wanted: 300 }, quiet, quiet]), [100, 200, 100, 100]);
  assert.deepEqual(weekHeights(300, [quiet, { least: 150, wanted: 300 }, quiet, quiet]), [100, 150, 100, 100]);
});
