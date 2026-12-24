import { createContext, type ReactNode } from 'react';

export interface ChristmasArt {
  version: 1;
  room: string;
  eve: string;
  day: string;
  roomEve: string;
  roomDay: string;
}

export const artURL = '/api/christmas/art';

export type Holiday = 'eve' | 'day';
export const ChristmasContext = createContext<{
  mode: Holiday;
  art?: ChristmasArt | null;
  room: string;
  decorations: Record<string, boolean>;
  setDecoration: (key: string, on: boolean) => void;
  renderFront: (front: boolean, tree: boolean) => ReactNode;
} | null>(null);
