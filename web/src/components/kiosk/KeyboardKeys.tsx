import { useContext, useEffect, useRef, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { KeyboardDragContext } from './keyboardDrag';

export function CharacterKey({ label, disabled, onPress }: { label: string; disabled: boolean; onPress: () => void }) {
  return (
    <KeyButton ariaLabel={label} disabled={disabled} onPress={onPress}>
      {label}
    </KeyButton>
  );
}

export function KeyButton({
  children,
  ariaLabel,
  className = '',
  disabled = false,
  repeat = false,
  toggled,
  onPress,
}: {
  children: ReactNode;
  ariaLabel: string;
  className?: string;
  disabled?: boolean;
  repeat?: boolean;
  toggled?: boolean;
  onPress: () => void;
}) {
  const drag = useContext(KeyboardDragContext);
  const timers = useRef<number[]>([]);
  const press = useRef(onPress);
  const pointed = useRef(false);
  const repeated = useRef(false);

  useEffect(() => {
    press.current = onPress;
  });
  useEffect(() => () => clearHold(timers), []);

  const stop = () => clearHold(timers);
  const start = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    pointed.current = true;
    repeated.current = false;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // A click without an active pointer still types; it just cannot repeat.
    }
    drag?.start(event);
    if (!repeat) return;
    const delay = window.setTimeout(() => {
      repeated.current = true;
      press.current();
      const tick = window.setInterval(() => press.current(), 45);
      timers.current.push(tick);
    }, 360);
    timers.current.push(delay);
  };
  const move = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!drag?.move(event)) return;
    repeated.current = true;
    stop();
  };
  const finish = (event: ReactPointerEvent<HTMLButtonElement>) => {
    stop();
    const moved = drag?.end(event) ?? false;
    if (moved || repeated.current || disabled) return;
    press.current();
  };
  const cancel = (event: ReactPointerEvent<HTMLButtonElement>) => {
    stop();
    drag?.end(event);
  };
  const activate = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (pointed.current) {
      pointed.current = false;
      return;
    }
    if (!disabled) press.current();
  };

  return (
    <button
      type="button"
      tabIndex={-1}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-pressed={toggled}
      className={`kiosk-key ${className}${toggled ? ' is-on' : ''}`}
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={finish}
      onPointerCancel={cancel}
      onClick={activate}
    >
      {children}
    </button>
  );
}

export function Chevron() {
  return (
    <svg viewBox="0 0 20 12" width="18" height="10" aria-hidden="true">
      <path d="M2 2.5 10 9l8-6.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ShiftMark() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path d="M12 4.2 4.8 12h4.1v7.2h6.2V12h4.1L12 4.2Z" fill="currentColor" />
    </svg>
  );
}

export function BackspaceMark() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path d="M8.2 5.5h11.1A1.7 1.7 0 0 1 21 7.2v9.6a1.7 1.7 0 0 1-1.7 1.7H8.2l-5.4-6.5 5.4-6.5Z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
      <path d="m11 10 5 5M16 10l-5 5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

export function EnterMark() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path d="M19 7v6.2a2 2 0 0 1-2 2H6.8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M9.2 12.2 6 15.2l3.2 3" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function clearHold(timers: { current: number[] }) {
  for (const id of timers.current) {
    window.clearTimeout(id);
    window.clearInterval(id);
  }
  timers.current = [];
}
