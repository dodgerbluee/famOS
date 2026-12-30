import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useIdle } from '../../contexts/IdleContext';
import { CharacterKey, KeyButton, Chevron, ShiftMark, BackspaceMark, EnterMark } from './KeyboardKeys';
import { type KeyboardDrag, KeyboardDragContext } from './keyboardDrag';
import { type ArmedField, kindFromArmed, armField, releaseField, hidePanel, showPanel, typeInto, revealField, clampDrag } from './fieldTyping';
import { LETTER_ROWS, SYMBOL_ROWS, defaultLayout, fieldFromTarget, fieldKind, isKioskField, keyAllowed, keyboardFrame, keyboardWidth, type EditableField, type FieldKind, type KeyboardLayout } from './kioskKeyboardModel';

type DragSession = {
  pointerId: number;
  x: number;
  y: number;
  left: number;
  top: number;
  moved: boolean;
};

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
      const dialog = field.closest('dialog')?.getBoundingClientRect();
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
      }, dialog);
      panel.style.left = `${frame.left}px`;
      panel.style.top = `${frame.top}px`;
      panel.classList.add('is-placed');
      if (reveal) {
        revealField(field, frame.top, panel.offsetHeight || 232);
        const moved = field.getBoundingClientRect();
        const adjusted = keyboardFrame(moved, { width, height: panel.offsetHeight || 232 }, {
          width: window.innerWidth,
          height: window.innerHeight,
        }, dialog);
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
