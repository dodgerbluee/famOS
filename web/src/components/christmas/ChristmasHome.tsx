import { useState } from 'react';
import { formatDate, formatTime, makeZonedDate, getDateParts, useTimezone } from '../../lib/timezone';
import { timeRemaining } from './dates';
import { HouseLink } from '../dashboard/HouseLink';
import type { ChristmasArt } from './season';
import './home.css';

type Props = {
  scene: 'eve' | 'day';
  now: Date;
  art?: ChristmasArt | null;
  family?: string;
};

export function ChristmasHome({ scene, now, art, family }: Props) {
  const zone = useTimezone();
  const [inside, setInside] = useState(false);
  const eve = scene === 'eve';
  const picture = inside ? (eve ? art?.roomEve : art?.roomDay) : art?.[scene];
  const midnight = makeZonedDate(getDateParts(now, zone).year, 12, 25, zone, 0);
  const name = family?.trim().replace(/ family$/i, '');

  return (
    <section className="christmas-home" data-scene={scene}>
      {picture ? (
        <button className="christmas-picture" onClick={() => setInside(!inside)}
          aria-label={inside ? 'Show the house' : 'Show the living room'}>
          <img src={picture} alt={inside ? 'By the Christmas tree' : 'Home for Christmas'} />
          <span>{inside ? 'Outside' : 'By the tree'} ›</span>
        </button>
      ) : <div className="christmas-globe" aria-hidden="true" />}
      <div className="christmas-greeting">
        <p>✦ {formatDate(now, zone, { weekday: 'long', month: 'long', day: 'numeric' })} ✦</p>
        <h1>{eve ? 'Christmas Eve' : 'Merry Christmas'}</h1>
        {eve ? (
          <div role="timer" className="christmas-count">
            {timeRemaining(midnight.getTime(), now.getTime()).map((part, i) => (
              <div key={i}>{String(part).padStart(2, '0')}<small>{['Hours', 'Minutes', 'Seconds'][i]}</small></div>
            ))}
            <p>Until Christmas</p>
          </div>
        ) : <h2>{name ? 'For the ' + name + ' family, with love' : 'With love to the whole family'}</h2>}
        <time>{formatTime(now, zone)}</time>
        <HouseLink className="house-link--plain" />
      </div>
    </section>
  );
}
