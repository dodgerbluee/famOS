import { useRef, useState } from 'react';
import { api } from '../../api/client';
import type { Settings } from './model';

type Bindings = Settings['bindings'];

/** The choices for the house. Each one is saved as soon as it is made, one after the other. */
export function useBindings(start: Bindings, reload: () => Promise<void>) {
  const [bindings, setBindings] = useState(start);
  const [status, setStatus] = useState<{ text: string; failed?: boolean }>({ text: '' });
  const [waiting, setWaiting] = useState(0);
  const latest = useRef(start);
  const kept = useRef(start);
  const queue = useRef(Promise.resolve());

  const show = (next: Bindings) => { latest.current = next; setBindings(next); };
  function save(action: () => Promise<unknown>, done = 'Saved', undo?: () => void) {
    setWaiting((count) => count + 1);
    setStatus({ text: '' });
    const job = queue.current.then(async () => {
      try {
        await action();
        setStatus({ text: done });
        await reload().catch(() => undefined); // It is saved. The page reads it again by itself.
      } catch (error) {
        undo?.();
        setStatus({ text: error instanceof Error ? error.message : 'Could not save. Try again.', failed: true });
      } finally {
        setWaiting((count) => count - 1);
      }
    });
    queue.current = job;
    return job;
  }
  function update(changes: Record<string, string | undefined>) {
    const before = latest.current;
    const next = { ...before };
    for (const [key, value] of Object.entries(changes)) {
      if (value == null) delete next[key];
      else next[key] = value;
    }
    show(next);
    void save(async () => {
      // A change before this one may have failed and been taken back.
      const wanted = { ...kept.current };
      for (const key of Object.keys(changes)) {
        if (next[key] == null) delete wanted[key];
        else wanted[key] = next[key];
      }
      await api.put('/api/smart/bindings', wanted);
      kept.current = wanted;
    }, 'Saved', () => {
      const back = { ...latest.current };
      for (const key of Object.keys(changes)) {
        if (back[key] !== next[key]) continue; // Changed again since.
        if (kept.current[key] == null) delete back[key];
        else back[key] = kept.current[key];
      }
      show(back);
    });
  }
  return { bindings, update, save, status, saving: waiting > 0 };
}
export type Update = ReturnType<typeof useBindings>['update'];
