import { createContext, Fragment, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../api/client';
import { setDisplay, type Display } from './display';
import { formatDate, formatTime } from './timeFormat';

export { formatDate, formatTime };
export * from './zonedDates';

const TimezoneContext = createContext('UTC');

const displayChanged = 'horizon:display';

/** Reads the display settings again, here and on every page that is showing. */
export function announceDisplayChange() {
  window.dispatchEvent(new Event(displayChanged));
}

export function TimezoneProvider({ children, sessionKey }: { children: ReactNode; sessionKey?: string }) {
  const [timezone, setTimezone] = useState('UTC');
  const [revision, setRevision] = useState(0);
  const focused = useRef({ id: '', caret: null as number | null });

  useEffect(() => {
    if (!sessionKey) return;
    let current = true;
    let asked = 0;
    const load = () => {
      const mine = ++asked;
      api.get<{ timezone: string } & Display>('/api/config')
        .then((config) => {
          // Two changes in a row can be answered the other way round.
          if (!current || mine !== asked) return;
          if (config.timezone) setTimezone(config.timezone);
          if (!setDisplay(config)) return;
          const active = document.activeElement;
          focused.current = { id: active?.id ?? '', caret: active instanceof HTMLInputElement ? active.selectionStart : null };
          setRevision((value) => value + 1);
        })
        .catch(() => {});
    };
    load();
    window.addEventListener(displayChanged, load);
    return () => { current = false; window.removeEventListener(displayChanged, load); setTimezone('UTC'); };
  }, [sessionKey]);

  // Drawing everything again takes the keyboard away from the setting that was changed.
  useEffect(() => {
    const { id, caret } = focused.current;
    const field = id ? document.getElementById(id) : null;
    field?.focus({ preventScroll: true });
    if (caret !== null && field instanceof HTMLInputElement) field.setSelectionRange(caret, caret);
    focused.current = { id: '', caret: null };
  }, [revision]);

  // The formatting helpers are not hooks, so a new key draws everything again.
  return (
    <TimezoneContext.Provider value={timezone}>
      <Fragment key={revision}>{children}</Fragment>
    </TimezoneContext.Provider>
  );
}

export function useTimezone() {
  return useContext(TimezoneContext);
}
