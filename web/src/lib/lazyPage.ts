import { lazy, type ComponentType } from 'react';

const RETRY_MS = 3_000;

/**
 * A page loaded when it is first opened. When the server is away the page keeps
 * asking, so a wall screen tapped during a restart opens by itself afterwards.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the same bound React.lazy uses
export function lazyPage<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return lazy(async () => {
    for (;;) {
      try {
        return await load();
      } catch (error) {
        // A file that could not be fetched is a TypeError. Anything else is a fault in the page.
        if (!(error instanceof TypeError)) throw error;
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      }
    }
  });
}
