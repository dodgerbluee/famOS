import assert from 'node:assert/strict';
import test from 'node:test';
import { clearQueryCache, discardQueries, getQueryData, invalidateQueriesWithPrefix, seedQueryData, setQueryData, updateQueryData } from '../src/lib/query.ts';
import { answerConfirm, askConfirm, getConfirm } from '../src/lib/confirm.ts';
import { dismissToast, getToasts, toast, toastError } from '../src/lib/toast.ts';

test('an early change edits what is cached and never invents data', () => {
  clearQueryCache();
  setQueryData('/api/tasks', [{ id: 1, done: false }]);
  updateQueryData('/api/tasks', (tasks) => tasks.map((task) => ({ ...task, done: true })));
  assert.deepEqual(getQueryData('/api/tasks'), [{ id: 1, done: true }]);
  updateQueryData('/api/missing', () => 'made up');
  assert.equal(getQueryData('/api/missing'), undefined);
});

test('invalidating keeps data on screen while discarding removes it', () => {
  clearQueryCache();
  setQueryData('/api/sanders-cash/accounts', ['a']);
  setQueryData('/api/tasks', ['t']);
  invalidateQueriesWithPrefix('/api/sanders-cash');
  assert.deepEqual(getQueryData('/api/sanders-cash/accounts'), ['a']);
  discardQueries((key) => key.startsWith('/api/sanders-cash'));
  assert.equal(getQueryData('/api/sanders-cash/accounts'), undefined);
  assert.deepEqual(getQueryData('/api/tasks'), ['t']);
});

test('seeding never replaces newer data', () => {
  clearQueryCache();
  setQueryData('/k', 'new');
  seedQueryData('/k', 'old');
  assert.equal(getQueryData('/k'), 'new');
});

test('a confirmation resolves with the answer, and a second one cancels the first', async () => {
  const first = askConfirm('Delete one?', 'Delete');
  const second = askConfirm('Delete two?', 'Delete');
  assert.equal(await first, false);
  assert.equal(getConfirm().text, 'Delete two?');
  answerConfirm(true);
  assert.equal(await second, true);
  assert.equal(getConfirm(), null);
});

test('toasts show at most three, without repeats, and expire', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  ['a', 'b', 'c', 'd', 'd'].forEach((text) => toast(text));
  assert.deepEqual(getToasts().map((item) => item.text), ['b', 'c', 'd']);
  dismissToast(getToasts()[0].id);
  toastError(new Error('No connection'), 'Fallback');
  toastError('odd', 'Fallback');
  assert.deepEqual(getToasts().slice(-2).map((item) => item.text), ['No connection', 'Fallback']);
  t.mock.timers.tick(8_000);
  assert.equal(getToasts().length, 0);
});
