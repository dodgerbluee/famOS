import { Avatar } from '../ui/Avatar';

/** Someone's photo in a ring with one piece for each chore. A finished chore lights its piece. Decorative: say the count next to it. */
export function ChoreRing({ name, color, photo, done, total }: { name: string; color?: string; photo?: string; done: number; total: number }) {
  // The ring is 100 long. The round ends of a piece reach a little past it.
  const gap = total > 1 ? Math.min(3, 30 / total) + 1.5 : 0;
  const piece = Math.max(0.1, 100 / total - gap);
  return (
    <span className="chore-ring" aria-hidden="true" data-complete={total > 0 && done === total}>
      {total > 0 && (
        <svg viewBox="0 0 100 100">
          {Array.from({ length: total }, (_, index) => (
            <circle key={index} cx="50" cy="50" r="47" pathLength="100" data-lit={index < done}
              strokeDasharray={total > 1 ? `${piece} ${100 - piece}` : undefined} strokeDashoffset={-(index * 100 / total + gap / 2)} />
          ))}
        </svg>
      )}
      <Avatar name={name} color={color} photo={photo} />
    </span>
  );
}
