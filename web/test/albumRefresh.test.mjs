import assert from 'node:assert/strict';
import test from 'node:test';
import { albumAfterRefresh } from '../src/lib/albumRefresh.ts';

const photo = (id) => ({ id, sourceId: 'src-1' });

test('the photo on screen keeps its slot when it is still in the album', () => {
  const current = [photo('a'), photo('b'), photo('c')];
  const fresh = [photo('x'), photo('a'), photo('b'), photo('c')];

  const result = albumAfterRefresh(current, 1, fresh);

  assert.deepEqual(result.photos, fresh, 'the fresh album order is used');
  assert.equal(result.index, 2, 'the photo on screen keeps showing');
  assert.equal(result.photos[result.index].id, 'b');
});

test('a removed photo is replaced by the next photo after it', () => {
  const current = [photo('a'), photo('b'), photo('c')];
  const fresh = [photo('a'), photo('c')];

  const result = albumAfterRefresh(current, 1, fresh);

  assert.deepEqual(result.photos, fresh);
  assert.equal(result.index, 1, 'moves to the next photo that survived');
  assert.equal(result.photos[result.index].id, 'c');
});

test('a removed photo wraps to the first survivor when it was last', () => {
  const current = [photo('a'), photo('b'), photo('c')];
  const fresh = [photo('b'), photo('d')];

  const result = albumAfterRefresh(current, 2, fresh);

  assert.equal(result.index, 0, 'wraps around to the first survivor');
  assert.equal(result.photos[result.index].id, 'b');
});

test('an empty album stops the screensaver', () => {
  const current = [photo('a'), photo('b')];

  const result = albumAfterRefresh(current, 0, []);

  assert.deepEqual(result.photos, []);
  assert.equal(result.index, -1);
});

test('nothing on screen starts at the first fresh photo', () => {
  const fresh = [photo('a'), photo('b')];

  const result = albumAfterRefresh([], 0, fresh);

  assert.deepEqual(result.photos, fresh);
  assert.equal(result.index, 0);
});
