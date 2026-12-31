import { useEffect } from 'react';

let holders = 0;
let forms = 0;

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

/** A form that is lost when the page changes. Notes is not one: it saves itself. */
export function useUnsavedForm(unsaved: boolean) {
  useUnsavedWork(unsaved);
  useEffect(() => {
    if (!unsaved) return;
    forms++;
    return () => { forms--; };
  }, [unsaved]);
}

export function hasUnsavedForm() {
  return forms > 0;
}
