import assert from 'node:assert/strict';
import test from 'node:test';
import { christmasFixtureY, christmasSceneSrc } from '../src/components/smart/christmasScene.ts';

test('Christmas Smart scenes swap the front house and living room by Eve or Day', () => {
  const front = { name: 'Front', image: 'front', pins: [], room: undefined };
  const living = { name: 'Living room', image: 'living', pins: [], room: 0 };
  const kitchen = { name: 'Kitchen', image: 'kitchen', pins: [], room: 1 };
  assert.equal(christmasSceneSrc(front, undefined, 'eve'), '/api/christmas/eve.webp');
  assert.equal(christmasSceneSrc(front, undefined, 'day'), '/api/christmas/day.webp');
  assert.equal(christmasSceneSrc(living, 'Living room', 'eve'), '/api/christmas/living-eve.webp');
  assert.equal(christmasSceneSrc(living, 'Living room', 'day'), '/api/christmas/living-day.webp');
  assert.equal(christmasSceneSrc(kitchen, 'Kitchen', 'day'), undefined);
});

test('Christmas living room keeps the fireplace control aligned with the hearth', () => {
  assert.equal(christmasFixtureY('Fireplace', 62, true), 76);
  assert.equal(christmasFixtureY('Fireplace', 62, false), 62);
  assert.equal(christmasFixtureY('Tree lights', 40, true), 40);
});
