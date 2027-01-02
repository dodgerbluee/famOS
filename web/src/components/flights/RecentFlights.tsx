import { useState } from 'react';
import { display } from '../../lib/display';
import { agoWords, distanceWords, flightName, operator, routeWords, type RecentFlight } from './model';

export function RecentFlights({ flights, now }: { flights: RecentFlight[]; now: number }) {
  return (
    // Nothing in it can be pressed, so this is what lets a keyboard scroll to it.
    <section aria-labelledby="flights-recent" tabIndex={0} className="grid min-w-0 content-start gap-2">
      <h2 id="flights-recent" className="text-lg font-semibold">Last flights over home</h2>
      {flights.length === 0 && <p className="text-ink-muted">None seen yet. Horizon keeps watching, and the next ones stay listed here.</p>}
      <ul className="flights-recent">
        {flights.map((flight) => (
          <li key={flight.id}>
            <Thumbnail key={flight.photo} src={flight.photo} />
            <div className="min-w-0 flex-1">
              <p><b>{flightName(flight)}</b> <span className="text-sm text-ink-muted">{operator(flight)}</span></p>
              <p className="text-sm">{routeWords(flight)}</p>
              {flight.model && <p className="text-sm text-ink-muted">{flight.model}</p>}
            </div>
            <p className="shrink-0 text-right text-sm">
              <span className="block">{agoWords(now / 1000 - flight.seenAt)}</span>
              <span className="block text-ink-muted">{distanceWords(flight.closestKm, display().units)} away</span>
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Thumbnail({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return null;
  return <img src={src} alt="" referrerPolicy="no-referrer" loading="lazy" onError={() => setFailed(true)} />;
}
