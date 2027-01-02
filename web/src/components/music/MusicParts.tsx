import { memo, useState, type ReactNode } from 'react';
import { MUSIC_TOUCH_TARGET_CLASS, musicCardSubtitle, type MusicLibraryItem, type MusicSectionId } from '../../api/music';

/**
 * A cover, in the square shape Music Assistant stores it in: the image is
 * cropped from the centre rather than stretched, and an item with no artwork at
 * all keeps the same square and shows the note glyph, which is what holds the
 * grid's columns level. The corners are rounded here rather than on the card,
 * because the card has no background of its own to round.
 */
export function ItemArtwork({ src, eager = false }: { src: string; eager?: boolean }) {
  const [failedSrc, setFailedSrc] = useState('');
  return (
    <span aria-hidden="true" className="relative grid aspect-square w-full place-items-center overflow-hidden rounded-xl bg-panel text-ink-muted">
      <MusicNoteIcon className="size-1/3" />
      {src && failedSrc !== src && (
        <img src={src} alt="" decoding="async" loading={eager ? 'eager' : 'lazy'}
          className="absolute inset-0 size-full object-cover" onError={() => setFailedSrc(src)} />
      )}
    </span>
  );
}

export function MusicNoteIcon({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden="true">
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
    </svg>
  );
}

/**
 * The small glyph in front of a tab label. The mockup puts one on every tab,
 * and four labels of similar length are hard to tell apart at a glance on a
 * wall panel, which is what the shape is for.
 */
export function SectionIcon({ section }: { section: MusicSectionId }) {
  const paths: Record<MusicSectionId, ReactNode> = {
    favorites: <path d="m12 2 3 6.2 6.8 1-4.9 4.8 1.1 6.8-6-3.2-6 3.2 1.1-6.8-4.9-4.8 6.8-1Z" />,
    playlists: (
      <>
        <path d="M8 5h13M8 12h13M8 19h13" />
        <path d="M3 5h.1M3 12h.1M3 19h.1" />
      </>
    ),
    albums: (
      <>
        <circle cx="12" cy="12" r="9" />
        <circle cx="12" cy="12" r="2.2" />
      </>
    ),
    artists: (
      <>
        <circle cx="12" cy="7" r="4" />
        <path d="M3 22v-2a5 5 0 0 1 5-5h8a5 5 0 0 1 5 5v2" />
      </>
    ),
  };
  return (
    <svg className="size-6 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[section]}
    </svg>
  );
}

export function PagerArrow({
  direction,
  disabled,
  onTurn,
}: {
  direction: 'previous' | 'next';
  disabled: boolean;
  onTurn: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={direction === 'previous' ? 'Previous page' : 'Next page'}
      onClick={onTurn}
      disabled={disabled}
      className={`grid w-[3.4rem] ${MUSIC_TOUCH_TARGET_CLASS} place-items-center rounded-xl border music-pager-arrow transition-colors ${disabled ? 'text-ink-muted/70' : 'text-ink hover:bg-panel-raised'}`}
    >
      <svg
        className="h-6 w-6"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.9}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {direction === 'previous' ? <path d="M15 5l-7 7 7 7" /> : <path d="m9 5 7 7-7 7" />}
      </svg>
    </button>
  );
}

export const MediaCard = memo(function MediaCard({
  item,
  albumLayout,
  disabled,
  starting,
  onPlay,
}: {
  item: MusicLibraryItem;
  albumLayout: boolean;
  disabled: boolean;
  starting: boolean;
  onPlay: (item: MusicLibraryItem) => void;
}) {
  const subtitle = starting ? 'Starting…' : musicCardSubtitle(item);
  return (
    // The play badge is decorative; the entire card is one touch target.
    <button
      type="button"
      aria-label={`Play ${item.name}`}
      disabled={disabled || starting}
      onClick={() => onPlay(item)}
      className={`group/card min-w-0 self-start text-left disabled:opacity-65 ${MUSIC_TOUCH_TARGET_CLASS}`}
    >
      <span className="music-cover relative mx-auto block" data-album={albumLayout}>
        <ItemArtwork src={item.artwork} />
        <span aria-hidden="true" className="music-cover-badge absolute grid place-items-center rounded-full bg-black/70 text-white group-hover/card:bg-brand-strong group-hover/card:text-on-brand group-focus-visible/card:bg-brand-strong group-focus-visible/card:text-on-brand">
          {starting ? (
            <svg className="size-2/3 animate-spin text-ink" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <path d="M21 12a9 9 0 1 1-6.2-8.6" />
            </svg>
          ) : (
            <svg className="size-2/3" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5v14l11-7z" />
            </svg>
          )}
        </span>
      </span>
      {/* Cards are barely wider than a cover at the widest layout, so both
          lines are kept short and cut off with an ellipsis rather than
          wrapping and pushing the rows below them out of step. */}
      <span className="block h-[2.625rem] min-w-0 px-1.5 pt-1.5">
        <span className="block truncate text-sm leading-[1.15rem] font-semibold text-ink">{item.name}</span>
        {subtitle && <span className="block truncate text-sm text-ink-muted">{subtitle}</span>}
      </span>
    </button>
  );
});
