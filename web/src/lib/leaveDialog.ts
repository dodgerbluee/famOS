import { createContext } from 'react';

/** Closes the dialog around a component, after asking when something was typed. */
export const LeaveDialog = createContext<() => void>(() => {});
