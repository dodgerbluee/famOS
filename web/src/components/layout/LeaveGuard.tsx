import { useEffect } from 'react';
import { useBlocker } from 'react-router-dom';
import { askDiscard } from '../../lib/confirm';
import { hasUnsavedForm } from '../../lib/unsaved';
import { isResting } from '../../lib/wallRest';

/** Asks before another page, also through the Back button, throws away a form. */
export function LeaveGuard() {
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    currentLocation.pathname !== nextLocation.pathname && hasUnsavedForm() && !isResting());
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    void askDiscard().then((leave) => (leave ? blocker.proceed() : blocker.reset()));
  }, [blocker]);
  return null;
}
