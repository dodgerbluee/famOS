import { allowsValue, applyTextEdit, fieldKind, normalizeNumber, readCaret, type EditableField, type FieldKind } from './kioskKeyboardModel';

export type ArmedField = {
  element: EditableField;
  inputMode: string | null;
  policy: string | null;
  type: 'number' | 'email' | null;
};

export function kindFromArmed(field: EditableField, armed: ArmedField | null): FieldKind {
  if (armed?.element === field && (armed.type === 'number' || armed.inputMode === 'decimal')) return 'number';
  return fieldKind(field);
}

export function armField(field: EditableField, armedRef: { current: ArmedField | null }) {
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

export function releaseField(armed: ArmedField | null) {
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

export function hidePanel(panel: HTMLDivElement | null) {
  panel?.classList.remove('is-placed');
  if (panel?.matches(':popover-open')) panel.hidePopover();
}

export function showPanel(panel: HTMLDivElement) {
  if (!panel.showPopover || panel.matches(':popover-open')) return;
  try {
    panel.showPopover();
  } catch {
    // The panel can already be open if a layout pass races a focus change.
  }
}

export function typeInto(field: EditableField, insert: string | null, kind: FieldKind) {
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

export function revealField(field: EditableField, frameTop: number, frameHeight: number) {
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

export function clampDrag(value: number, min: number, max: number) {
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
