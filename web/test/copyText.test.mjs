import assert from 'node:assert/strict';
import test from 'node:test';
import { copyText } from '../src/lib/copyText.ts';

/** A page over plain http, where only the older way to copy is left. */
function plainPage(t, { dialogs = [], works = true } = {}) {
  const added = [];
  const place = (name) => ({ name, append: (field) => added.push([name, field.value]) });
  const before = { focused: 0, focus() { this.focused++; } };
  const page = {
    body: place('page'),
    activeElement: before,
    createElement: () => ({ style: {}, select() {}, remove() { added.push('removed'); } }),
    querySelectorAll: (selector) => (selector === 'dialog:modal' ? dialogs.map(place) : []),
    execCommand: () => works,
  };
  for (const [name, value] of [['document', page], ['navigator', {}]]) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => (old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]));
  }
  return { added, before };
}

test('without a clipboard it copies from the page and gives the focus back', async (t) => {
  const { added, before } = plainPage(t);
  assert.equal(await copyText('hello'), true);
  assert.deepEqual(added, [['page', 'hello'], 'removed']);
  assert.equal(before.focused, 1);
});

test('it copies from inside the top dialog, as nothing else can be selected then', async (t) => {
  const { added } = plainPage(t, { dialogs: ['form', 'question'] });
  assert.equal(await copyText('hello'), true);
  assert.deepEqual(added, [['question', 'hello'], 'removed']);
});

test('it says so when the browser refuses', async (t) => {
  plainPage(t, { works: false });
  assert.equal(await copyText('hello'), false);
});
