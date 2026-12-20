import test from 'node:test';
import assert from 'node:assert/strict';
import { fitFloor, floorLayout } from '../src/components/smart/floorLayout.ts';

const rectangle = {
  bounds: [0, 0, 100, 100],
  shapes: [[0, 'M10,10 90,10 90,90 10,90Z']],
};

test('single floor fills the limiting dimension after removing export padding', () => {
  const frame = fitFloor(rectangle, 800, 600);
  assert.equal(frame.top + frame.width * 0.1, 16);
  assert.equal(frame.left + frame.width / 2, 400);
  assert.equal(floorLayout([rectangle], 800, 600), undefined);
});

test('paired floors align at opposite corners without overlapping on wide or tall screens', () => {
  for (const [w, h] of [
    [1300, 600],
    [400, 800],
    [700, 700],
  ]) {
    const [a, b] = floorLayout([rectangle, rectangle], w, h);
    assert.ok(a.left + a.width * 0.1 >= 7);
    assert.ok(a.top + a.width * 0.9 <= h - 7);
    assert.ok(b.left + b.width * 0.9 <= w - 7);
    assert.ok(b.top + b.width * 0.1 >= 7);
    assert.ok(
      a.left + a.width * 0.9 < b.left + b.width * 0.1 || a.top + a.width * 0.1 > b.top + b.width * 0.9,
    );
  }
});

test('diagonal plans can interlock while keeping transparent corners clickable below', () => {
  const diagonal = { bounds: [0, 0, 100, 100], shapes: [[0, 'M0,0 30,0 100,70 100,100 70,100 0,30Z']] };
  const [a, b] = floorLayout([diagonal, diagonal], 900, 900);
  assert.ok(a.left + a.width > b.left && b.top + b.width > a.top);
  assert.match(b['--floor-clip'], /^polygon/);
});
