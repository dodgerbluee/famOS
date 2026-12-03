import { createContext, useContext, type ReactNode } from 'react';

export interface ShellContext {
  duskTheme: boolean;
  setDuskTheme: (value: boolean) => void;
  editing: boolean;
  setEditing: (v: boolean | ((prev: boolean) => boolean)) => void;
}

const ShellStateContext = createContext<ShellContext>({
  duskTheme: false,
  setDuskTheme: () => {},
  editing: false,
  setEditing: () => {},
});

export function ShellStateProvider({ value, children }: { value: ShellContext; children: ReactNode }) {
  return <ShellStateContext.Provider value={value}>{children}</ShellStateContext.Provider>;
}

export function useShell() {
  return useContext(ShellStateContext);
}
