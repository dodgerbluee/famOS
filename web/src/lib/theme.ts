import { useSyncExternalStore } from 'react';
import { wasWallScreen } from './wallScreen';

/** Light or dark, chosen for each device. public/theme.js does the same before the first paint. */
export type ThemeChoice = 'light' | 'dark' | 'system';

const KEY = 'horizon-theme';
const system = window.matchMedia('(prefers-color-scheme: light)');
// Read once, then only from the event: Chromium sends no event for a change that
// something already saw by reading `matches`.
let systemIsLight = system.matches;
const listeners = new Set<() => void>();
let picked: ThemeChoice | null = null;

/** A wall screen stays dark until someone chooses, as it hangs in a room at night. */
export function themeChoice(): ThemeChoice {
  if (picked) return picked;
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
  } catch { /* storage is off, so it lasts until the page closes */ }
  return wasWallScreen() ? 'dark' : 'system';
}

export function shownTheme(): 'light' | 'dark' {
  const choice = themeChoice();
  return choice === 'system' ? (systemIsLight ? 'light' : 'dark') : choice;
}

export function applyTheme() {
  const theme = shownTheme();
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#eef2f8' : '#061019');
  listeners.forEach((listener) => listener());
}

export function chooseTheme(choice: ThemeChoice) {
  picked = choice;
  try {
    localStorage.setItem(KEY, choice);
  } catch { /* it then lasts until the page closes */ }
  applyTheme();
}

system.addEventListener('change', (event) => { systemIsLight = event.matches; applyTheme(); });
window.addEventListener('storage', (event) => { if (event.key === KEY) { picked = null; applyTheme(); } });

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useTheme() {
  return { choice: useSyncExternalStore(subscribe, themeChoice), shown: useSyncExternalStore(subscribe, shownTheme) };
}
