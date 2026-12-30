import { useEffect } from 'react';

let holders = 0;

/** True while someone has work on screen that a reload would lose. */
export function hasUnsavedWork() {
  return holders > 0;
}

export function useUnsavedWork(unsaved: boolean) {
  useEffect(() => {
    if (!unsaved) return;
    holders++;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => { holders--; window.removeEventListener('beforeunload', warn); };
  }, [unsaved]);
}
