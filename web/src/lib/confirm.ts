interface Question { id: number; text: string; action: string; answer: (yes: boolean) => void }

let question: Question | null = null;
let nextId = 1;
const listeners = new Set<() => void>();

function publish(next: Question | null) {
  question = next;
  listeners.forEach((listener) => listener());
}

/** Like window.confirm, but styled, touch-sized, and it does not freeze the page. */
export function askConfirm(text: string, action: string): Promise<boolean> {
  question?.answer(false);
  return new Promise((answer) => publish({ id: nextId++, text, action, answer }));
}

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
