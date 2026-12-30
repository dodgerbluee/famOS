import { createContext, type PointerEvent as ReactPointerEvent } from 'react';

export type KeyboardDrag = {
  start: (event: ReactPointerEvent) => void;
  move: (event: ReactPointerEvent) => boolean;
  end: (event: ReactPointerEvent) => boolean;
};

export const KeyboardDragContext = createContext<KeyboardDrag | null>(null);
