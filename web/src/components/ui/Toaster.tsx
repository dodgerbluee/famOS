import { useEffect, useRef, useSyncExternalStore } from 'react';
import { dismissToast, getToasts, subscribeToasts } from '../../lib/toast';

export function Toaster() {
  const toasts = useSyncExternalStore(subscribeToasts, getToasts);
  const panel = useRef<HTMLDivElement>(null);
  const newest = toasts.at(-1)?.id;

  // Reopening puts messages above any dialog that opened since the last one.
  useEffect(() => {
    const element = panel.current;
    if (!element?.showPopover) return;
    if (element.matches(':popover-open')) element.hidePopover();
    if (newest !== undefined) element.showPopover();
  }, [newest]);

  return (
    <div ref={panel} popover="manual" className="horizon-toasts" role="log" aria-live="polite">
      {toasts.map((toast) => (
        <button key={toast.id} type="button" aria-live={toast.tone === 'error' ? 'assertive' : undefined} data-tone={toast.tone} onClick={() => dismissToast(toast.id)}>
          {toast.text}<span className="sr-only"> (tap to dismiss)</span>
        </button>
      ))}
    </div>
  );
}
