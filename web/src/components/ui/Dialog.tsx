import { askConfirm } from '../../lib/confirm';
import { useUnsavedWork } from '../../lib/unsaved';
import { useWallRest } from '../../lib/wallRest';
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

export function Dialog({ title, children, onClose, className = '', keepsTyping = false, staysOnWall = false }: {
  title: string; children: ReactNode; onClose: () => void; className?: string;
  /** Ask before closing by accident throws away what was typed. */
  keepsTyping?: boolean;
  /** A wall screen that is left alone keeps showing it. */
  staysOnWall?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [typed, setTyped] = useState(false);
  useUnsavedWork(keepsTyping && typed);
  useWallRest(() => { if (!staysOnWall) onClose(); });
  const leave = async () => {
    if (!keepsTyping || !typed || await askConfirm('Close without saving?', 'Discard')) onClose();
  };
  // Before the page takes the dialog away, so closing it returns the keyboard to
  // the button that opened it.
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); void leave(); }}
      onInput={() => { setTyped(true); }}
      onClick={(event) => { if (event.target === event.currentTarget) void leave(); }}
      className={`horizon-dialog ${className}`}
    >
      <div className="horizon-dialog-content">
        <header className="mb-3 flex items-center justify-between gap-4">
          <h2 id={titleId} className="text-lg font-semibold text-ink">{title}</h2>
          <button type="button" onClick={() => void leave()} aria-label="Close dialog" className="grid size-11 shrink-0 place-items-center rounded-control text-xl text-ink-muted hover:bg-panel-hover">×</button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
