export interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'success' | 'error';
}

let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function publish(next: Toast[]) {
  toasts = next;
  listeners.forEach((listener) => listener());
}

export function dismissToast(id: number) {
  publish(toasts.filter((toast) => toast.id !== id));
}

export function toast(text: string, tone: Toast['tone'] = 'info') {
  const id = nextId++;
  publish([...toasts.filter((item) => item.text !== text).slice(-2), { id, text, tone }]);
  setTimeout(() => dismissToast(id), tone === 'error' ? 8_000 : 4_000);
}

export function toastError(error: unknown, fallback: string) {
  toast(error instanceof Error && error.message ? error.message : fallback, 'error');
}

export function subscribeToasts(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getToasts() {
  return toasts;
}
