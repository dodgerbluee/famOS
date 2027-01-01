import { createContext, Fragment, useContext, useLayoutEffect, useReducer, useRef, type ReactNode } from 'react';
import { api } from '../api/client';
import { setDisplay, type Display } from './display';
import { useQuery } from './query';
import { formatDate, formatTime } from './timeFormat';

export { formatDate, formatTime };
export * from './zonedDates';

const TimezoneContext = createContext('UTC');

export function TimezoneProvider({ children, sessionKey }: { children: ReactNode; sessionKey?: string }) {
  // Asked for again after a settings change, a failed request and a lost connection.
  const { data: config } = useQuery<{ timezone: string } & Display>('/api/config', () => api.get('/api/config'), { enabled: Boolean(sessionKey) });
  const timezone = (sessionKey && config?.timezone) || 'UTC';
  const [revision, drawAgain] = useReducer((count: number) => count + 1, 0);
  const focused = useRef({ id: '', selected: null as [number, number] | null });

  // Layout effects draw again in one go. With a gap, what someone types in it is lost.
  useLayoutEffect(() => {
    if (!sessionKey || !config || !setDisplay(config)) return;
    const active = document.activeElement;
    const field = active instanceof HTMLInputElement ? active : null;
    focused.current = { id: active?.id ?? '', selected: field && field.selectionStart !== null && field.selectionEnd !== null ? [field.selectionStart, field.selectionEnd] : null };
    drawAgain();
  }, [sessionKey, config]);

  // Drawing everything again takes the keyboard away from the setting that was changed.
  useLayoutEffect(() => {
    const { id, selected } = focused.current;
    const field = id ? document.getElementById(id) : null;
    field?.focus({ preventScroll: true });
    if (selected && field instanceof HTMLInputElement) field.setSelectionRange(...selected);
    focused.current = { id: '', selected: null };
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
