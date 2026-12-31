import { Children, isValidElement, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

interface OptionProps {
  value?: string;
  children?: ReactNode;
  disabled?: boolean;
}
interface SelectProps {
  value: string;
  onValueChange: (value: string) => void;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  id?: string;
  'aria-label'?: string;
}

export function Select({ value, onValueChange, children, className = '', disabled, id, 'aria-label': label }: SelectProps) {
  const listId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const options = Children.toArray(children).flatMap(child => {
    if (!isValidElement<OptionProps>(child) || child.type !== 'option') return [];
    const text = Children.toArray(child.props.children).join('');
    return [{ ...child.props, value: child.props.value ?? text, label: text }];
  });
  const selected = options.find(option => option.value === value);

  function buttons() {
    return Array.from(list.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
  }

  function toggle(preferLast = false) {
    const panel = list.current;
    const anchor = trigger.current;
    if (!panel || !anchor) return;
    if (panel.matches(':popover-open')) {
      panel.hidePopover();
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const availableBelow = window.innerHeight - rect.bottom - 10;
    const availableAbove = rect.top - 10;
    const above = availableBelow < Math.min(options.length * 42, 220) && availableAbove > availableBelow;
    const width = Math.min(Math.max(rect.width, 165), window.innerWidth - 16);
    panel.style.width = `${width}px`;
    panel.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
    panel.style.top = above ? 'auto' : `${rect.bottom + 5}px`;
    panel.style.bottom = above ? `${window.innerHeight - rect.top + 5}px` : 'auto';
    panel.style.maxHeight = `${Math.max(44, Math.min(264, above ? availableAbove : availableBelow))}px`;
    panel.showPopover();
    const enabled = buttons();
    (enabled.find(button => button.dataset.value === value) ?? (preferLast ? enabled.at(-1) : enabled[0]))?.focus();
  }

  function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
    const enabled = buttons();
    const index = enabled.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      list.current?.hidePopover();
      trigger.current?.focus();
      return;
    }
    if (event.key === 'Tab') {
      list.current?.hidePopover();
      trigger.current?.focus();
      return;
    }
    const nextIndex = event.key === 'Home' ? 0
      : event.key === 'End' ? enabled.length - 1
      : event.key === 'ArrowDown' ? Math.min(enabled.length - 1, index + 1)
      : event.key === 'ArrowUp' ? Math.max(0, index - 1)
      : -1;
    if (nextIndex >= 0) {
      event.preventDefault();
      enabled[nextIndex]?.focus();
    } else if (event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey) {
      const match = [...enabled.slice(index + 1), ...enabled.slice(0, index + 1)]
        .find(button => button.textContent?.trim().toLowerCase().startsWith(event.key.toLowerCase()));
      if (match) {
        event.preventDefault();
        match.focus();
      }
    }
  }

  if (typeof HTMLElement !== 'undefined' && !HTMLElement.prototype.showPopover) {
    return (
      <select id={id} aria-label={label} value={value} disabled={disabled} onChange={event => onValueChange(event.target.value)} className={`horizon-select ${className}`}>
        {children}
      </select>
    );
  }

  return (
    <>
      <button
        ref={trigger}
        id={id}
        type="button"
        className={`horizon-select ${className}`}
        aria-label={label && `${label}: ${selected?.label ?? 'nothing chosen'}`}
        aria-haspopup="listbox"
        aria-controls={listId}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => toggle()}
        onKeyDown={event => {
          if (!open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            toggle(event.key === 'ArrowUp');
          }
        }}
      >
        <span>{selected?.children ?? 'Select…'}</span>
      </button>
      <div
        ref={list}
        id={listId}
        popover="auto"
        role="listbox"
        aria-label={label ?? 'Options'}
        className="horizon-select-options"
        onToggle={event => setOpen(event.newState === 'open')}
        onKeyDown={moveFocus}
      >
        {options.map(option => (
          <button
            key={option.value}
            type="button"
            role="option"
            data-value={option.value}
            aria-selected={option.value === value}
            disabled={option.disabled}
            onClick={() => {
              list.current?.hidePopover();
              trigger.current?.focus();
              onValueChange(option.value);
              // Like a native field, so a form around it knows that it changed.
              trigger.current?.dispatchEvent(new Event('input', { bubbles: true }));
            }}
          >
            {option.children}
            {option.value === value && <span aria-hidden="true">✓</span>}
          </button>
        ))}
      </div>
    </>
  );
}
