import { useAuth } from './AuthContext';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

interface IdleContextValue {
  isIdle: boolean;
  setIsIdle: (idle: boolean) => void;
  screensaverBlocked: boolean;
  setScreensaverBlocked: (blocked: boolean) => void;
}

const IdleContext = createContext<IdleContextValue>({
  isIdle: false,
  setIsIdle: () => {},
  screensaverBlocked: false,
  setScreensaverBlocked: () => {},
});

export function IdleProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [isIdle, setIsIdle] = useState(false);
  const [screensaverBlocked, setScreensaverBlocked] = useState(false);
  const value = useMemo(() => ({ isIdle, setIsIdle, screensaverBlocked, setScreensaverBlocked }), [isIdle, screensaverBlocked]);

  const keepScreenAwake = user?.role === 'kiosk' || screensaverBlocked;

  useEffect(() => {
    if (!keepScreenAwake || !('wakeLock' in navigator)) return;
    let disposed = false;
    let requesting = false;
    let sentinel: WakeLockSentinel | null = null;
    const acquire = async () => {
      if (disposed || requesting || sentinel || document.visibilityState !== 'visible') return;
      requesting = true;
      try {
        const lock = await navigator.wakeLock.request('screen');
        if (disposed) {
          await lock.release();
          return;
        }
        if (!lock.released) {
          sentinel = lock;
          lock.addEventListener('release', () => { if (sentinel === lock) sentinel = null; }, { once: true });
        }
      } catch {
        // The browser or device can deny a screen wake lock.
      } finally {
        requesting = false;
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !sentinel) void acquire();
    };
    void acquire();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      void sentinel?.release();
      sentinel = null;
    };
  }, [keepScreenAwake]);

  return <IdleContext.Provider value={value}>{children}</IdleContext.Provider>;
}

export function useIdle() {
  return useContext(IdleContext).isIdle;
}

export function useIdleReporter() {
  return useContext(IdleContext).setIsIdle;
}

export function useScreensaverBlocked() {
  return useContext(IdleContext).screensaverBlocked;
}

export function useScreensaverBlock(blocked: boolean) {
  const setBlocked = useContext(IdleContext).setScreensaverBlocked;
  useEffect(() => {
    setBlocked(blocked);
    return () => setBlocked(false);
  }, [blocked, setBlocked]);
}
