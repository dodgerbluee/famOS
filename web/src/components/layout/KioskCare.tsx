import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { useScreensaverBlocked } from '../../contexts/IdleContext';
import { useConnected } from '../../contexts/WebSocketContext';
import { hasUnsavedWork } from '../../lib/unsaved';
import { ABANDONED, restAfter, restWall } from '../../lib/wallRest';
import { newBuildAvailable, reloadLatestApp } from '../../lib/appVersion';

const HOUR = 60 * 60_000;
const QUIET = 60_000;

/** Someone may still need what is on screen, so nothing should replace it. */
function inUse() {
  return hasUnsavedWork() || Boolean(document.querySelector('dialog[open], [role=dialog]'));
}

/**
 * A wall screen stays open for weeks, so it has to fetch a new version itself.
 * It looks after every lost connection, which an update causes, and each hour.
 * Then it waits until nobody is using it or watching a camera.
 */
export function KioskCare() {
  const isKiosk = useAuth().user?.role === 'kiosk';
  const connected = useConnected();
  const screensaverBlocked = useScreensaverBlocked();
  const [waiting, setWaiting] = useState(false);
  const lastTouch = useRef(0);
  const rested = useRef(true);
  const navigate = useNavigate();
  const { pathname } = useLocation();

  useEffect(() => {
    if (!isKiosk || !connected || waiting) return;
    const check = () => { void newBuildAvailable().then((found) => { if (found) setWaiting(true); }); };
    check();
    const timer = window.setInterval(check, HOUR);
    return () => window.clearInterval(timer);
  }, [isKiosk, connected, waiting]);

  useEffect(() => {
    if (!isKiosk) return;
    const touched = () => { lastTouch.current = Date.now(); rested.current = false; };
    window.addEventListener('pointerdown', touched, true);
    window.addEventListener('keydown', touched, true);
    return () => {
      window.removeEventListener('pointerdown', touched, true);
      window.removeEventListener('keydown', touched, true);
    };
  }, [isKiosk]);

  // Left alone, a wall screen shows today on Home again, not the day or page
  // someone looked at last, and closes what was open. Something half typed gets
  // longer; Notes saves its text when it is left. A camera that is kept open stays.
  const rest = useEffectEvent(() => {
    const alone = Date.now() - lastTouch.current;
    if (rested.current || alone < restAfter(pathname)) return;
    if (hasUnsavedWork() && (alone < ABANDONED || !connected)) return;
    rested.current = true;
    restWall();
    if (pathname !== '/') navigate('/');
  });
  useEffect(() => {
    if (!isKiosk || screensaverBlocked) return;
    const timer = window.setInterval(() => rest(), 15_000);
    return () => window.clearInterval(timer);
  }, [isKiosk, screensaverBlocked]);

  useEffect(() => {
    if (!waiting || !connected || screensaverBlocked) return;
    const tryReload = () => {
      if (Date.now() - lastTouch.current > QUIET && !inUse()) reloadLatestApp();
    };
    tryReload();
    const timer = window.setInterval(tryReload, 5_000);
    return () => window.clearInterval(timer);
  }, [waiting, connected, screensaverBlocked]);

  return null;
}
