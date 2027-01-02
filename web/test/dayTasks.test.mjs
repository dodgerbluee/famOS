import assert from 'node:assert/strict';
import test from 'node:test';
import { tasksOn } from '../src/lib/dayTasks.ts';

const keyOf = (moment) => moment?.slice(0, 10) ?? null;
const today = '2027-01-15'; // A Friday.
const task = (title, dueDate, more = {}) => ({ id: title, title, done: false, priority: 0, projectId: 1, dueDate: dueDate && `${dueDate}T12:00:00Z`, ...more });
const titles = (tasks) => tasks.map((one) => one.title);

test('today has what is due, overdue or finished today, and the rest is apart', () => {
  const day = tasksOn([
    task('today', today), task('overdue', '2027-01-12'), task('next week', '2027-01-20'), task('undated'),
    task('late but done', '2027-01-10', { done: true, doneOn: today }), task('done before', '2027-01-10', { done: true, doneOn: '2027-01-11' }),
    task('not started', '2027-01-15', { startDate: '2027-01-16T12:00:00Z' }),
  ], today, today, keyOf);
  assert.deepEqual(titles(day.due), ['late but done', 'overdue', 'today']);
  assert.deepEqual(titles(day.later), ['not started', 'next week']);
  assert.deepEqual(titles(day.anytime), ['undated']);
  assert.deepEqual(titles(day.finished), ['done before']);
});

test('a later day shows repeating tasks only on their own day, and not as done', () => {
  const tasks = [
    task('daily', today, { recurring: true, repeat: 'daily', done: true, doneOn: today }),
    task('weekly', '2027-01-08', { recurring: true, repeat: 'weekly' }),
    task('biweekly', today, { recurring: true, repeat: 'biweekly' }),
    task('monthly', '2026-12-31', { recurring: true, repeat: 'monthly' }),
    task('once', '2027-01-22'),
  ];
  const on = (day) => tasksOn(tasks, day, today, keyOf).due;
  assert.deepEqual(titles(on('2027-01-16')), ['daily']);
  assert.equal(on('2027-01-16')[0].done, false);
  assert.deepEqual(titles(on('2027-01-22')).sort(), ['daily', 'once', 'weekly']);
  assert.deepEqual(titles(on('2027-02-28')).sort(), ['daily', 'monthly']);
});
