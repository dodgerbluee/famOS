import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useIdle } from '../../contexts/IdleContext';
import {
  LETTER_ROWS,
  SYMBOL_ROWS,
  allowsValue,
  applyTextEdit,
  defaultLayout,
  fieldFromTarget,
  fieldKind,
  isKioskField,
  keyAllowed,
  keyboardFrame,
  keyboardWidth,
  normalizeNumber,
  readCaret,
  type EditableField,
  type FieldKind,
  type KeyboardLayout,
} from './kioskKeyboardModel';

type ArmedField = {
  element: EditableField;
  inputMode: string | null;
  policy: string | null;
  type: 'number' | 'email' | null;
};

type DragSession = {
  pointerId: number;
  x: number;
  y: number;
  left: number;
  top: number;
  moved: boolean;
};

type KeyboardDrag = {
  start: (event: ReactPointerEvent) => void;
  move: (event: ReactPointerEvent) => boolean;
  end: (event: ReactPointerEvent) => boolean;
};

const KeyboardDragContext = createContext<KeyboardDrag | null>(null);

export function KioskKeyboard() {
  const { user } = useAuth();
  if (user?.role !== 'kiosk') return null;
  return <KioskKeyboardPad />;
}

function KioskKeyboardPad() {
  const screensaver = useIdle();
  const [target, setTarget] = useState<EditableField | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [layout, setLayout] = useState<KeyboardLayout>('letters');
  const [shift, setShift] = useState(false);
  const [kind, setKind] = useState<FieldKind>('text');
  const [trackedScreensaver, setTrackedScreensaver] = useState(screensaver);
  if (screensaver !== trackedScreensaver) {
    setTrackedScreensaver(screensaver);
    if (screensaver) {
      setTarget(null);
      setDismissed(false);
    }
  }
  const targetRef = useRef<EditableField | null>(null);
  const dismissedRef = useRef(false);
  const armedRef = useRef<ArmedField | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const blurFrame = useRef(0);
  const manualPosition = useRef<{ left: number; top: number } | null>(null);
  const dragSession = useRef<DragSession | null>(null);
  const [dragging, setDragging] = useState(false);
  const drag = useMemo<KeyboardDrag>(() => ({
    start(event) {
      const panel = panelRef.current;
      if (!panel || event.button !== 0) return;
      const rect = panel.getBoundingClientRect();
      dragSession.current = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        left: rect.left,
        top: rect.top,
        moved: false,
      };
    },
    move(event) {
      const session = dragSession.current;
      const panel = panelRef.current;
      if (!session || !panel || session.pointerId !== event.pointerId) return false;
      const dx = event.clientX - session.x;
      const dy = event.clientY - session.y;
      if (!session.moved && Math.hypot(dx, dy) < 8) return false;
      if (!session.moved) setDragging(true);
      session.moved = true;
      const width = panel.offsetWidth;
      const height = panel.offsetHeight;
      const left = clampDrag(session.left + dx, 8, window.innerWidth - width - 8);
      const top = clampDrag(session.top + dy, 8, window.innerHeight - height - 8);
      manualPosition.current = { left, top };
      panel.style.left = `${Math.round(left)}px`;
      panel.style.top = `${Math.round(top)}px`;
      return true;
    },
    end(event) {
      const session = dragSession.current;
      if (!session || session.pointerId !== event.pointerId) return false;
      dragSession.current = null;
      if (session.moved) setDragging(false);
      return session.moved;
    },
  }), []);

  const visible = target != null && !dismissed && !screensaver;

  useEffect(() => {
    const cancelBlurCheck = () => cancelAnimationFrame(blurFrame.current);

    const open = (field: EditableField) => {
      cancelBlurCheck();
      const same = targetRef.current === field;
      const nextKind = armedRef.current?.element === field ? kindFromArmed(field, armedRef.current) : fieldKind(field);
      targetRef.current = field;
      dismissedRef.current = false;
      armField(field, armedRef);
      if (!same) {
        manualPosition.current = null;
        setLayout(defaultLayout(nextKind));
        setShift(false);
        setKind(nextKind);
      }
      setDismissed(false);
      setTarget(field);
    };

    const close = () => {
      cancelBlurCheck();
      targetRef.current = null;
      dismissedRef.current = false;
      manualPosition.current = null;
      releaseField(armedRef.current);
      armedRef.current = null;
      setTarget(null);
      setDismissed(false);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('.kiosk-keyboard')) return;
      const field = fieldFromTarget(event.target);
      if (!field) return;
      open(field);
    };

    const onFocusIn = (event: FocusEvent) => {
      if (!isKioskField(event.target)) return;
      open(event.target);
    };

    const onFocusOut = () => {
      cancelBlurCheck();
      blurFrame.current = requestAnimationFrame(() => {
        const active = document.activeElement;
        if (isKioskField(active)) {
          open(active);
          return;
        }
        if (active instanceof Element && active.closest('.kiosk-keyboard')) return;
        close();
      });
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focus', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut);
    if (isKioskField(document.activeElement)) open(document.activeElement);
    return () => {
      cancelBlurCheck();
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focus', onFocusIn, true);
      document.removeEventListener('focusout', onFocusOut);
      releaseField(armedRef.current);
      armedRef.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel || visible) return;
    panel.classList.remove('is-placed');
    if (panel.matches(':popover-open')) panel.hidePopover();
  }, [visible]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const field = target;
    if (!visible || !panel || !field) return;

    const place = (reveal: boolean) => {
      if (!field.isConnected || field.getClientRects().length === 0) return;
      showPanel(panel);
      const rect = field.getBoundingClientRect();
      const width = keyboardWidth(rect.width, window.innerWidth);
      panel.style.width = `${width}px`;
      const manual = manualPosition.current;
      if (manual) {
        const height = panel.offsetHeight || 232;
        const left = clampDrag(manual.left, 8, window.innerWidth - width - 8);
        const top = clampDrag(manual.top, 8, window.innerHeight - height - 8);
        manualPosition.current = { left, top };
        panel.style.left = `${Math.round(left)}px`;
        panel.style.top = `${Math.round(top)}px`;
        panel.classList.add('is-placed');
        return;
      }
      const frame = keyboardFrame(rect, { width, height: panel.offsetHeight || 232 }, {
        width: window.innerWidth,
        height: window.innerHeight,
      });
      panel.style.left = `${frame.left}px`;
      panel.style.top = `${frame.top}px`;
      panel.classList.add('is-placed');
      if (reveal) {
        revealField(field, frame.top, panel.offsetHeight || 232);
        const moved = field.getBoundingClientRect();
        const adjusted = keyboardFrame(moved, { width, height: panel.offsetHeight || 232 }, {
          width: window.innerWidth,
          height: window.innerHeight,
        });
        panel.style.left = `${adjusted.left}px`;
        panel.style.top = `${adjusted.top}px`;
      }
    };

    place(true);
    const follow = () => place(false);
    const observer = new ResizeObserver(follow);
    observer.observe(field);
    window.addEventListener('resize', follow);
    document.addEventListener('scroll', follow, true);
    window.visualViewport?.addEventListener('resize', follow);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', follow);
      document.removeEventListener('scroll', follow, true);
      window.visualViewport?.removeEventListener('resize', follow);
    };
  }, [visible, target, layout]);

  const insert = (value: string | null) => {
    const field = targetRef.current;
    if (!field) return;
    const kindNow = kindFromArmed(field, armedRef.current);
    if (value != null && !keyAllowed(kindNow, value)) return;
    const changed = typeInto(field, value, kindNow);
    if (!changed) return;
    if (value != null && shift) setShift(false);
    const panel = panelRef.current;
    if (!panel) return;
    const box = panel.getBoundingClientRect();
    revealField(field, box.top, box.height);
  };

  const dismiss = () => {
    const field = targetRef.current;
    field?.blur();
    targetRef.current = null;
    dismissedRef.current = false;
    manualPosition.current = null;
    releaseField(armedRef.current);
    armedRef.current = null;
    hidePanel(panelRef.current);
    setTarget(null);
    setDismissed(false);
  };

  useLayoutEffect(() => {
    if (!screensaver) return;
    const field = targetRef.current;
    targetRef.current = null;
    dismissedRef.current = false;
    manualPosition.current = null;
    field?.blur();
    releaseField(armedRef.current);
    armedRef.current = null;
    hidePanel(panelRef.current);
  }, [screensaver]);

  const showEnter = target instanceof HTMLTextAreaElement;

  return (
    <KeyboardDragContext.Provider value={drag}>
    <div
      ref={panelRef}
      popover="manual"
      role="group"
      aria-label="On-screen keyboard"
      aria-hidden={visible ? undefined : true}
      className={`kiosk-keyboard${dragging ? ' is-dragging' : ''}`}
      hidden={!visible}
      onPointerDown={(event) => {
        event.preventDefault();
        if (event.target instanceof Element && event.target.closest('button')) return;
        drag.start(event);
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // The pad still follows the pointer while it stays over the frame.
        }
      }}
      onPointerMove={(event) => { drag.move(event); }}
      onPointerUp={(event) => { drag.end(event); }}
      onPointerCancel={(event) => { drag.end(event); }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <button
        type="button"
        tabIndex={-1}
        className="kiosk-keyboard-hide"
        aria-label="Hide keyboard"
        onPointerDown={(event) => {
          event.preventDefault();
          drag.start(event);
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // A tap still hides the keyboard when capture is unavailable.
          }
        }}
        onPointerMove={(event) => { drag.move(event); }}
        onPointerUp={(event) => {
          if (drag.end(event)) return;
          dismissedRef.current = true;
          setDismissed(true);
        }}
        onPointerCancel={(event) => { drag.end(event); }}
      >
        <Chevron />
      </button>

      <div className="kiosk-keyboard-rows">
        {layout === 'letters' ? (
          <>
            <div className="kiosk-keyboard-row is-top">
              {LETTER_ROWS[0].split('').map((key) => (
                <CharacterKey key={key} label={shift ? key.toUpperCase() : key} disabled={!keyAllowed(kind, key)} onPress={() => insert(shift ? key.toUpperCase() : key)} />
              ))}
            </div>
            <div className="kiosk-keyboard-row is-mid">
              {LETTER_ROWS[1].split('').map((key) => (
                <CharacterKey key={key} label={shift ? key.toUpperCase() : key} disabled={!keyAllowed(kind, key)} onPress={() => insert(shift ? key.toUpperCase() : key)} />
              ))}
            </div>
            <div className="kiosk-keyboard-home">
              <div className="kiosk-keyboard-side">
                <KeyButton className="is-shift" ariaLabel={shift ? 'Shift on' : 'Shift'} toggled={shift} onPress={() => setShift((on) => !on)}>
                  <ShiftMark />
                </KeyButton>
              </div>
              <div className="kiosk-keyboard-cluster">
                {LETTER_ROWS[2].split('').map((key) => (
                  <CharacterKey key={key} label={shift ? key.toUpperCase() : key} disabled={!keyAllowed(kind, key)} onPress={() => insert(shift ? key.toUpperCase() : key)} />
                ))}
              </div>
              <div className="kiosk-keyboard-side">
                {showEnter && (
                  <KeyButton className="is-enter" ariaLabel="New line" onPress={() => insert('\n')}>
                    <EnterMark />
                  </KeyButton>
                )}
              </div>
            </div>
          </>
        ) : (
          SYMBOL_ROWS.map((row) => (
            <div key={row} className="kiosk-keyboard-row is-top">
              {row.split('').map((key) => (
                <CharacterKey key={key} label={key} disabled={!keyAllowed(kind, key)} onPress={() => insert(key)} />
              ))}
            </div>
          ))
        )}
      </div>

      <div className="kiosk-keyboard-bottom">
        <KeyButton className="is-mode" ariaLabel={layout === 'letters' ? 'Numbers and symbols' : 'Letters'} onPress={() => {
          setLayout((current) => (current === 'letters' ? 'symbols' : 'letters'));
          setShift(false);
        }}>
          {layout === 'letters' ? '123' : 'ABC'}
        </KeyButton>
        <KeyButton className="is-space" ariaLabel="Space" disabled={!keyAllowed(kind, ' ')} onPress={() => insert(' ')}>
          space
        </KeyButton>
        <KeyButton className="is-backspace" ariaLabel="Backspace" repeat onPress={() => insert(null)}>
          <BackspaceMark />
        </KeyButton>
        <KeyButton className="is-done" ariaLabel="Done" onPress={dismiss}>
          Done
        </KeyButton>
      </div>
    </div>
    </KeyboardDragContext.Provider>
  );
}

function CharacterKey({ label, disabled, onPress }: { label: string; disabled: boolean; onPress: () => void }) {
  return (
    <KeyButton ariaLabel={label} disabled={disabled} onPress={onPress}>
      {label}
    </KeyButton>
  );
}

function KeyButton({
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

function Chevron() {
  return (
    <svg viewBox="0 0 20 12" width="18" height="10" aria-hidden="true">
      <path d="M2 2.5 10 9l8-6.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ShiftMark() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path d="M12 4.2 4.8 12h4.1v7.2h6.2V12h4.1L12 4.2Z" fill="currentColor" />
    </svg>
  );
}

function BackspaceMark() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path d="M8.2 5.5h11.1A1.7 1.7 0 0 1 21 7.2v9.6a1.7 1.7 0 0 1-1.7 1.7H8.2l-5.4-6.5 5.4-6.5Z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
      <path d="m11 10 5 5M16 10l-5 5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

function EnterMark() {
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

function kindFromArmed(field: EditableField, armed: ArmedField | null): FieldKind {
  if (armed?.element === field && armed.type === 'number') return 'number';
  return fieldKind(field);
}

function armField(field: EditableField, armedRef: { current: ArmedField | null }) {
  if (armedRef.current?.element === field) {
    hideSystemKeyboard();
    return;
  }
  releaseField(armedRef.current);
  const rewrite = field instanceof HTMLInputElement && (field.type === 'number' || field.type === 'email') ? field.type : null;
  const armed: ArmedField = {
    element: field,
    inputMode: field.getAttribute('inputmode'),
    policy: field.getAttribute('virtualkeyboardpolicy'),
    type: rewrite,
  };
  armedRef.current = armed;
  if (rewrite && field instanceof HTMLInputElement) {
    field.type = 'text';
    field.focus({ preventScroll: true });
  }
  field.setAttribute('inputmode', 'none');
  field.setAttribute('virtualkeyboardpolicy', 'manual');
  hideSystemKeyboard();
}

function releaseField(armed: ArmedField | null) {
  if (!armed) return;
  const { element } = armed;
  if (armed.type && element instanceof HTMLInputElement && element.isConnected) {
    if (armed.type === 'number') {
      const normalized = normalizeNumber(element.value);
      if (normalized !== element.value) writeFieldValue(element, normalized);
    }
    element.type = armed.type;
  }
  restoreAttribute(element, 'inputmode', armed.inputMode);
  restoreAttribute(element, 'virtualkeyboardpolicy', armed.policy);
}

function hideSystemKeyboard() {
  const keyboard = (navigator as Navigator & { virtualKeyboard?: { hide: () => void } }).virtualKeyboard;
  keyboard?.hide();
}

function restoreAttribute(element: HTMLElement, name: string, value: string | null) {
  if (value == null) element.removeAttribute(name);
  else element.setAttribute(name, value);
}

function hidePanel(panel: HTMLDivElement | null) {
  panel?.classList.remove('is-placed');
  if (panel?.matches(':popover-open')) panel.hidePopover();
}

function showPanel(panel: HTMLDivElement) {
  if (!panel.showPopover || panel.matches(':popover-open')) return;
  try {
    panel.showPopover();
  } catch {
    // The panel can already be open if a layout pass races a focus change.
  }
}

function typeInto(field: EditableField, insert: string | null, kind: FieldKind) {
  if (document.activeElement !== field) field.focus({ preventScroll: true });
  const { start, end } = readCaret(field);
  const next = applyTextEdit(field.value, start, end, insert, field.maxLength);
  if (!next || !allowsValue(kind, next.value)) return false;
  writeFieldValue(field, next.value, insert);
  placeCaret(field, next.caret);
  requestAnimationFrame(() => {
    if (document.activeElement === field) placeCaret(field, next.caret);
  });
  return true;
}

function writeFieldValue(field: EditableField, value: string, insert: string | null = value) {
  // React tracks the value through its own setter. The prototype setter leaves
  // that tracker stale, so the bubbling input event updates controlled inputs.
  const prototype = Object.getPrototypeOf(field) as EditableField;
  const set = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  if (set) set.call(field, value);
  else field.value = value;
  field.dispatchEvent(new InputEvent('input', {
    bubbles: true,
    inputType: insert == null ? 'deleteContentBackward' : 'insertText',
    data: insert,
  }));
}

function placeCaret(field: EditableField, caret: number) {
  const max = field.value.length;
  const next = Math.max(0, Math.min(caret, max));
  try {
    field.setSelectionRange(next, next);
  } catch {
    // Email fields can reject a programmatic caret.
  }
}

function revealField(field: EditableField, frameTop: number, frameHeight: number) {
  const margin = 12;
  const frameBottom = frameTop + frameHeight;
  if (field instanceof HTMLTextAreaElement) {
    const lineTop = caretLineTop(field);
    if (lineTop != null) {
      const line = Number.parseFloat(getComputedStyle(field).lineHeight) || 24;
      const lineBottom = lineTop + line;
      if (lineBottom > frameTop - margin && lineTop < frameBottom) field.scrollTop += lineBottom - (frameTop - margin);
    }
  }
  const rect = field.getBoundingClientRect();
  const parent = scrollParent(field);
  if (!parent || rect.bottom <= frameTop - margin || rect.top >= frameBottom + margin) return;
  if (frameTop > rect.top) parent.scrollTop += rect.bottom - (frameTop - margin);
  else parent.scrollTop -= frameBottom + margin - rect.top;
  const lifted = field.getBoundingClientRect();
  if (lifted.top < margin) parent.scrollTop -= margin - lifted.top;
}

function caretLineTop(field: HTMLTextAreaElement) {
  const { start } = readCaret(field);
  const style = getComputedStyle(field);
  const mirror = document.createElement('div');
  mirror.style.position = 'absolute';
  mirror.style.visibility = 'hidden';
  mirror.style.whiteSpace = 'pre-wrap';
  mirror.style.overflowWrap = 'break-word';
  mirror.style.width = `${field.clientWidth}px`;
  mirror.style.font = style.font;
  mirror.style.letterSpacing = style.letterSpacing;
  mirror.style.padding = style.padding;
  mirror.style.boxSizing = 'border-box';
  mirror.textContent = field.value.slice(0, start);
  const marker = document.createElement('span');
  marker.textContent = '\u200b';
  mirror.append(marker);
  document.body.append(mirror);
  const top = field.getBoundingClientRect().top + marker.offsetTop - field.scrollTop;
  mirror.remove();
  return top;
}

function clampDrag(value: number, min: number, max: number) {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

function scrollParent(element: HTMLElement) {
  let parent = element.parentElement;
  while (parent) {
    const style = getComputedStyle(parent);
    if (/(auto|scroll)/.test(style.overflowY) && parent.scrollHeight > parent.clientHeight + 1) return parent;
    parent = parent.parentElement;
  }
  return null;
}
