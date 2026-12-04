import { useState } from 'react';
import type { Countdown } from '../../api/client';
import { countdownHolidayArt, defaultCountdownIcon } from '../../lib/countdowns';
import { HorizonIcon } from '../dashboard/HorizonIcon';

export function CountdownEventImage({ countdown, variant }: { countdown: Countdown; variant: 'banner' | 'avatar' }) {
  const [failed, setFailed] = useState<string[]>([]);
  const holiday = countdown.category === 'holiday' ? countdownHolidayArt[countdown.id] : undefined;
  const photos = countdown.category === 'holiday'
    ? (countdown.bannerUrl && !failed.includes(countdown.bannerUrl) ? [{ name: countdown.title, photoUrl: countdown.bannerUrl }] : [])
    : (countdown.avatars ?? []).filter(photo => photo.photoUrl && !failed.includes(photo.photoUrl)).slice(0, 2);

  return (
    <span className={`countdown-event-image countdown-event-image--${variant}`} data-theme={holiday?.theme ?? countdown.category} data-holiday-photo={countdown.category === 'holiday' && photos.length > 0}>
      {photos.length ? photos.map(photo => (
        <img
          key={`${photo.name}:${photo.photoUrl}`}
          src={photo.photoUrl}
          alt={photo.name}
          loading="lazy"
          onError={() => setFailed(previous => [...previous, photo.photoUrl])}
        />
      )) : holiday ? (
        <span className="countdown-holiday-art" aria-hidden="true"><HorizonIcon name={holiday.icon} /></span>
      ) : (
        <span className="horizon-emoji countdown-image-emoji" aria-hidden="true">{countdown.icon || defaultCountdownIcon(countdown.category)}</span>
      )}
    </span>
  );
}
