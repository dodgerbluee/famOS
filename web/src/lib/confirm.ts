import { isResting } from './wallRest.ts';

interface Question { id: number; text: string; action: string; message?: string; cancel: string; answer: (yes: boolean) => void }

let question: Question | null = null;
let nextId = 1;
const listeners = new Set<() => void>();

function publish(next: Question | null) {
  question = next;
  listeners.forEach((listener) => listener());
}

/** Like window.confirm, but styled, touch-sized, and it does not freeze the page. */
export function askConfirm(text: string, action: string, { message, cancel = 'Cancel' }: { message?: string; cancel?: string } = {}): Promise<boolean> {
  question?.answer(false);
  return new Promise((answer) => publish({ id: nextId++, text, action, message, cancel, answer }));
}

/** A wall screen that goes back to Home by itself has nobody to ask. */
export const askDiscard = async () => isResting() || askConfirm('Discard changes?', 'Discard changes', { message: 'What you changed here is not saved yet.', cancel: 'Keep editing' });

export function answerConfirm(yes: boolean) {
  const current = question;
  publish(null);
  current?.answer(yes);
}

export function subscribeConfirm(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getConfirm() {
  return question;
}
