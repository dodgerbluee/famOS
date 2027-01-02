import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawingBox, visibleInk } from '../src/lib/ink.ts';

const lightness = (color) => Number(/ (\d+)%\)$/.exec(color)[1]);

test('ink can be seen on both pages and keeps its color', () => {
  assert.ok(lightness(visibleInk('#20242c', 'dark')) >= 72);
  assert.ok(lightness(visibleInk('#ffd9a3', 'light')) <= 36);
  assert.match(visibleInk('#1876c8', 'dark'), /^hsl\(208 /);
  assert.equal(visibleInk('hsl(10 80% 90%)', 'dark'), 'hsl(10 80% 90%)');
});

test('a drawing keeps its shape on another screen', () => {
  const stroke = { points: [], color: '#ffffff', width: 4 };
  assert.deepEqual(drawingBox([stroke], 300, 600), { x: 0, y: 0, width: 300, height: 600 });
  assert.deepEqual(drawingBox([{ ...stroke, ratio: 2 }], 300, 600), { x: 0, y: 225, width: 300, height: 150 });
  assert.deepEqual(drawingBox([{ ...stroke, ratio: 2 }], 1000, 200), { x: 300, y: 0, width: 400, height: 200 });
});
