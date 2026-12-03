import type { CountdownAvatar } from '../../api/client';

const avatarSizes = {
  small: 'size-8',
  medium: 'size-14',
  large: 'size-20',
};

export function CountdownAvatars({ avatars, size = 'medium' }: { avatars: CountdownAvatar[]; size?: keyof typeof avatarSizes }) {
  return (
    <span className="inline-flex shrink-0 items-center -space-x-2">
      {avatars.map(({ name, photoUrl }) => (
        <img
          key={`${name}:${photoUrl}`}
          src={photoUrl}
          alt={name}
          loading="lazy"
          className={`shrink-0 rounded-full border-2 border-brand/55 bg-panel object-cover shadow-md ${avatarSizes[size]}`}
        />
      ))}
    </span>
  );
}
