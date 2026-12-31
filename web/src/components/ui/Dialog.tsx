import { askDiscard } from '../../lib/confirm';
import { LeaveDialog } from '../../lib/leaveDialog';
import { useUnsavedForm } from '../../lib/unsaved';
import { useWallRest } from '../../lib/wallRest';
import { wasWallScreen } from '../../lib/wallScreen';
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

const FIELD = 'input:not([type=hidden], [type=file], [type=checkbox], [type=color], [type=range], :disabled), textarea:not(:disabled), [aria-haspopup=listbox]:not(:disabled)';

export function Dialog({ title, description, children, onClose, size = 'regular', className = '', keepsTyping = false, busy = false, staysOnWall = false }: {
  title: string; description?: ReactNode; children: ReactNode; onClose: () => void;
  size?: 'small' | 'regular' | 'wide';
  className?: string;
  /** It is a form: start in its first field, and ask before throwing away what was changed. */
  keepsTyping?: boolean;
  /** Something is being saved, so it cannot be closed now. */
  busy?: boolean;
  /** A wall screen that is left alone keeps showing it. */
  staysOnWall?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [changed, setChanged] = useState(false);
  // Another form in the same dialog starts unchanged.
  const [wasForm, setWasForm] = useState(keepsTyping);
  if (wasForm !== keepsTyping) {
    setWasForm(keepsTyping);
    setChanged(false);
  }
  useUnsavedForm(keepsTyping && changed);
  useWallRest(() => { if (!staysOnWall) onClose(); });
  const leave = async () => {
    if (busy) return;
    if (!keepsTyping || !changed || await askDiscard()) onClose();
  };
  // Before the page takes the dialog away, so closing it returns the keyboard to
  // the button that opened it.
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    // A wall screen would cover the form with its keyboard before anyone read it.
    if (keepsTyping && !wasWallScreen()) dialog?.querySelector<HTMLElement>(`.hz-dialog-body :is(${FIELD})`)?.focus();
    // A question starts on the answer that changes nothing.
    else dialog?.querySelector<HTMLElement>('[data-keep]')?.focus();
    return () => dialog?.close();
  }, [keepsTyping]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={`${id}-title`}
      aria-describedby={description ? `${id}-description` : undefined}
      // Closing a file picker sends "cancel" too, from the field inside.
      onCancel={(event) => { if (event.target !== event.currentTarget) return; event.preventDefault(); void leave(); }}
      // Chrome closes it by itself on a second Escape. What was typed is still there.
      onClose={(event) => { if (event.target === event.currentTarget && ref.current?.isConnected && !ref.current.open) { ref.current.showModal(); void leave(); } }}
      onInput={() => { setChanged(true); }}
      onClick={(event) => {
        if (event.target === event.currentTarget) void leave();
        // Colors, days and roles are buttons (as is anything marked data-changes), which send no input event.
        else if ((event.target as Element).closest('[aria-pressed], [data-changes]')) setChanged(true);
      }}
      data-size={size}
      className={`horizon-dialog ${className}`}
    >
      <div className="horizon-dialog-content">
        <header className="mb-3 flex items-start justify-between gap-4">
          <div className="min-w-0 pt-2">
            <h2 id={`${id}-title`} className="text-lg font-semibold text-ink [overflow-wrap:anywhere]">{title}</h2>
            {description && <p id={`${id}-description`} className="mt-1 text-ink-muted">{description}</p>}
          </div>
          <button type="button" disabled={busy} onClick={() => void leave()} aria-label="Close dialog" className="grid size-11 shrink-0 place-items-center rounded-control text-xl text-ink-muted hover:bg-panel-hover">×</button>
        </header>
        <div className="hz-dialog-body"><LeaveDialog value={() => void leave()}>{children}</LeaveDialog></div>
      </div>
    </dialog>
  );
}
