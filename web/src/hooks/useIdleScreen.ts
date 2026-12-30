import { useEffect, useRef } from 'react';
import { useScreensaverBlocked } from '../contexts/IdleContext';
import { useIdleTimeout } from './useIdleTimeout';

/** Whether nobody touched the page for so long that a screensaver may cover it. A locked camera never lets that happen. */
export function useIdleScreen(timeoutSeconds: number) {
  const { isIdle, resetIdle } = useIdleTimeout(timeoutSeconds);
  const blocked = useScreensaverBlocked();
  const wasBlocked = useRef(false);
  useEffect(() => {
    if (blocked || wasBlocked.current) resetIdle();
    wasBlocked.current = blocked;
  }, [blocked, resetIdle]);
  return { active: isIdle && timeoutSeconds > 0 && !blocked, resetIdle };
}
