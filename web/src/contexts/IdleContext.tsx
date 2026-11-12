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
  const [isIdle, setIsIdle] = useState(false);
  const [screensaverBlocked, setScreensaverBlocked] = useState(false);
  const value = useMemo(() => ({ isIdle, setIsIdle, screensaverBlocked, setScreensaverBlocked }), [isIdle, screensaverBlocked]);

  useEffect(() => {
    if (!screensaverBlocked || !('wakeLock' in navigator)) return;
    let released = false;
    let sentinel: WakeLockSentinel | null = null;
    const acquire = async () => {
      if (released || document.visibilityState !== 'visible') return;
      try {
        sentinel = await navigator.wakeLock.request('screen');
        sentinel.addEventListener('release', () => { sentinel = null; }, { once: true });
      } catch {
        // famOS still blocks its own screensaver when the platform denies this.
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !sentinel) void acquire();
    };
    void acquire();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      released = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      void sentinel?.release();
      sentinel = null;
    };
  }, [screensaverBlocked]);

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
