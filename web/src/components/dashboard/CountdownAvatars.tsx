import type { CountdownAvatar } from '../../api/client';

export function CountdownAvatars({ avatars, size = 'medium' }: { avatars: CountdownAvatar[]; size?: 'small' | 'medium' }) {
  return (
    <span className="inline-flex shrink-0 items-center -space-x-1.5">
      {avatars.map(({ name, photoUrl }) => (
        <img
          key={`${name}:${photoUrl}`}
          src={photoUrl}
          alt={name}
          loading="lazy"
          className={`shrink-0 rounded-full border border-panel object-cover ${size === 'small' ? 'size-6' : 'size-10'}`}
        />
      ))}
    </span>
  );
}
