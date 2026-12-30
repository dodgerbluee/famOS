import { useState, type CSSProperties } from 'react';

/** Decorative: always place the person's name next to it. */
export function Avatar({ name, color, photo, size = 44, progress }: { name: string; color?: string; photo?: string; size?: number; progress?: number }) {
  const [failed, setFailed] = useState('');
  return (
    <span
      aria-hidden="true"
      className="horizon-avatar"
      data-ring={progress !== undefined}
      style={{ '--avatar-size': `${size}px`, '--person': color || 'var(--color-brand)', '--progress': `${Math.round((progress ?? 0) * 360)}deg` } as CSSProperties}
    >
      {photo && failed !== photo
        ? <img src={photo} alt="" onError={() => setFailed(photo)} />
        : <span>{Array.from(name.trim())[0]?.toUpperCase()}</span>}
    </span>
  );
}
