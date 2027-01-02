import { useState } from 'react';
import { display } from '../../lib/display';
import { formatTime } from '../../lib/timezone';
import {
  altitudeWords, climbWords, distanceKm, distanceWords, flightName, localTime, operator, passWords, placeName, speedWords, whereToLook,
  type Flight, type FlightPlace,
} from './model';

export function FlightCard({ flight, now, timezone, following, onFollow }: {
  flight: Flight; now: number; timezone: string;
  /** The nearest aircraft is shown, whichever that is. */
  following: boolean; onFollow: () => void;
}) {
  const units = display().units;
  const pace = climbWords(flight);
  return (
    <section aria-labelledby="flight-name" className="flights-card">
      <Photo key={flight.photo} src={flight.photo} alt={`${flight.model || 'The aircraft'} ${flight.registration}`.trim()} />
      <div className="grid gap-4 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm text-ink-muted">{following ? 'Nearest to home' : 'You picked'}</p>
            <h2 id="flight-name" className="text-2xl font-bold [overflow-wrap:anywhere]">{flightName(flight)}</h2>
            <p className="text-ink-muted">{[operator(flight), flight.model].filter(Boolean).join(' · ')}</p>
          </div>
          {!following && <button type="button" className="hz-button" onClick={onFollow}>Show nearest</button>}
        </div>
        {flight.from || flight.to ? <Route flight={flight} now={now} timezone={timezone} /> : <p className="text-ink-muted">This aircraft does not share where it is going.</p>}
        <dl className="flights-look">
          <div><dt>Where to look</dt><dd>{whereToLook(flight)}</dd></div>
          <div><dt>Closest to home</dt><dd>{passWords(flight, units)}</dd></div>
        </dl>
        <dl className="flights-readings">
          <div><dt>Distance</dt><dd>{distanceWords(distanceKm(flight), units)}</dd></div>
          <div><dt>Height</dt><dd>{altitudeWords(flight, units)}</dd></div>
          <div><dt>Speed</dt><dd>{speedWords(flight.speedKt, units)}</dd></div>
          {pace && <div><dt>Going</dt><dd>{pace}</dd></div>}
        </dl>
      </div>
    </section>
  );
}

function Photo({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return null;
  return <img src={src} alt={alt} referrerPolicy="no-referrer" className="flights-photo" onError={() => setFailed(true)} />;
}

function Route({ flight, now, timezone }: { flight: Flight; now: number; timezone: string }) {
  const percent = flight.progress === null ? null : Math.round(flight.progress * 100);
  const clock = (seconds: number) => formatTime(new Date(seconds * 1000).toISOString(), timezone);
  return (
    <div className="grid gap-2">
      <div className="flex items-start justify-between gap-4">
        <Place label="From" place={flight.from} now={now} />
        <Place label="To" place={flight.to} now={now} end />
      </div>
      {percent !== null && (
        <div role="progressbar" aria-label="Part of the trip flown" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} className="flights-progress">
          <span style={{ width: `${percent}%` }} />
        </div>
      )}
      <p className="flex flex-wrap justify-between gap-x-4 text-sm text-ink-muted">
        <span>{flight.departed > 0 && `Left ${clock(flight.departed)} our time`}</span>
        {flight.routeKm > 0 && <span>{distanceWords(flight.routeKm, display().units)} trip</span>}
        <span>{flight.arrives > 0 && `Lands ${clock(flight.arrives)} our time`}</span>
      </p>
    </div>
  );
}

function Place({ label, place, now, end = false }: { label: string; place: FlightPlace | null; now: number; end?: boolean }) {
  const there = localTime(place, now);
  return (
    <div className={`min-w-0 flex-1 ${end ? 'text-right' : ''}`}>
      <p className="text-sm text-ink-muted">{label}</p>
      <p className="text-3xl font-bold tracking-tight">{place?.code || '?'}</p>
      <p className="font-medium [overflow-wrap:anywhere]">{placeName(place)}</p>
      {place?.country && <p className="text-sm text-ink-muted">{place.country}</p>}
      {there && <p className="text-sm text-ink-muted">{formatTime(there.toISOString(), 'UTC')} there</p>}
    </div>
  );
}
