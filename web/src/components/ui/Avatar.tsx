import { useState, type CSSProperties } from 'react';

/** Decorative: always place the person's name next to it. */
export function Avatar({ name, color, photo, size = 44 }: { name: string; color?: string; photo?: string; size?: number }) {
  const [failed, setFailed] = useState('');
  return (
    <span
      aria-hidden="true"
      className="horizon-avatar"
      style={{ '--avatar-size': `${size}px`, '--person': color || 'var(--color-brand)' } as CSSProperties}
    >
      {photo && failed !== photo
        ? <img src={photo} alt="" onError={() => setFailed(photo)} />
        : <span>{Array.from(name.trim())[0]?.toUpperCase()}</span>}
    </span>
  );
}
