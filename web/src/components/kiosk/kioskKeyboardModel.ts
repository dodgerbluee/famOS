export type EditableField = HTMLInputElement | HTMLTextAreaElement;
export type FieldKind = 'text' | 'number' | 'tel';
export type KeyboardLayout = 'letters' | 'symbols';

export const LETTER_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'] as const;

export const SYMBOL_ROWS = [
  '1234567890',
  '@#$%&*-+()',
  `"':;/?!,._`,
] as const;

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

const BLOCKED_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'date',
  'datetime-local',
  'file',
  'hidden',
  'image',
  'month',
  'radio',
  'range',
  'reset',
  'submit',
  'time',
  'week',
]);

export function isKioskField(target: EventTarget | null): target is EditableField {
  if (!(target instanceof HTMLInputElement) && !(target instanceof HTMLTextAreaElement)) return false;
  if (target.disabled || target.readOnly) return false;
  if (target.closest('[data-kiosk-keyboard="off"]')) return false;
  if (target instanceof HTMLInputElement && BLOCKED_INPUT_TYPES.has(target.type)) return false;
  return true;
}

export function fieldFromTarget(target: EventTarget | null): EditableField | null {
  if (!(target instanceof Element)) return null;
  if (isKioskField(target)) return target;
  const label = target.closest('label');
  if (!(label instanceof HTMLLabelElement)) return null;
  return isKioskField(label.control) ? label.control : null;
}

export function fieldKind(field: EditableField): FieldKind {
  if (field instanceof HTMLInputElement && (field.type === 'number' || field.type === 'tel')) return field.type;
  if (field.inputMode === 'decimal') return 'number';
  return 'text';
}

export function defaultLayout(kind: FieldKind): KeyboardLayout {
  return kind === 'text' ? 'letters' : 'symbols';
}

export function keyAllowed(kind: FieldKind, key: string): boolean {
  if (kind === 'number') return /^[0-9.-]$/.test(key);
  if (kind === 'tel') return /^[0-9+\-().\s]$/.test(key);
  return true;
}

export function allowsValue(kind: FieldKind, value: string): boolean {
  if (kind === 'number') return /^-?\d*\.?\d*$/.test(value);
  if (kind === 'tel') return /^[0-9+\-().\s]*$/.test(value);
  return true;
}

export function normalizeNumber(value: string): string {
  const trimmed = value.trim();
  if (trimmed === '' || trimmed === '-' || trimmed === '.' || trimmed === '-.') return '';
  const negative = trimmed.startsWith('-');
  let body = negative ? trimmed.slice(1) : trimmed;
  if (body.endsWith('.')) body = body.slice(0, -1);
  if (body.startsWith('.')) body = `0${body}`;
  if (!/^\d+(\.\d+)?$/.test(body)) return '';
  return `${negative ? '-' : ''}${body}`;
}

export function readCaret(field: EditableField): { start: number; end: number } {
  const endOfValue = field.value.length;
  try {
    const start = field.selectionStart;
    const end = field.selectionEnd;
    if (start == null || end == null) return { start: endOfValue, end: endOfValue };
    return { start, end };
  } catch {
    return { start: endOfValue, end: endOfValue };
  }
}

export function applyTextEdit(
  value: string,
  start: number,
  end: number,
  insert: string | null,
  maxLength: number,
): { value: string; caret: number } | null {
  const from = clamp(Math.min(start, end), 0, value.length);
  const to = clamp(Math.max(start, end), 0, value.length);
  const cut = insert == null && from === to ? previousBoundary(value, from) : from;
  const next = value.slice(0, cut) + (insert ?? '') + value.slice(to);
  const caret = insert == null ? cut : cut + insert.length;
  if (maxLength >= 0 && next.length > maxLength) return null;
  if (next === value && caret === from) return null;
  return { value: next, caret };
}

export function keyboardFrame(
  field: Pick<DOMRect, 'left' | 'width' | 'top' | 'bottom'>,
  keyboard: { width: number; height: number },
  viewport: { width: number; height: number },
  dialog?: Pick<DOMRect, 'left' | 'right'>,
) {
  const gutter = 12;
  const gap = 8;
  const available = Math.max(0, viewport.width - gutter * 2);
  const width = Math.min(keyboard.width, available);
  let left = field.left + (field.width - width) / 2;
  left = clamp(left, gutter, gutter + available - width);
  // Beside a dialog the keyboard hides none of its other fields and buttons.
  if (dialog && dialog.right + gap + width <= viewport.width - gutter) {
    const top = clamp(field.top - keyboard.height / 2, gutter, Math.max(gutter, viewport.height - gutter - keyboard.height));
    return { left: Math.round(dialog.right + gap), top: Math.round(top), width: Math.round(width) };
  }
  const below = field.bottom + gap;
  const above = field.top - gap - keyboard.height;
  const docked = viewport.height - gutter - keyboard.height;
  let top = below;
  if (below + keyboard.height > viewport.height - gutter) {
    top = above >= gutter ? above : Math.max(gutter, docked);
  }
  return {
    left: Math.round(left),
    top: Math.round(top),
    width: Math.round(width),
  };
}

export function keyboardWidth(fieldWidth: number, viewportWidth: number) {
  const gutter = 12;
  const available = Math.max(0, viewportWidth - gutter * 2);
  const preferred = Math.min(680, Math.max(fieldWidth, Math.min(520, available)));
  return Math.round(Math.min(preferred, available));
}

function previousBoundary(value: string, index: number) {
  if (index <= 0) return 0;
  let cut = 0;
  for (const part of graphemes.segment(value.slice(0, index))) cut = part.index;
  return cut;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}
