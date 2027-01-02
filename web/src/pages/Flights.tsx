import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import { FlightCard } from '../components/flights/FlightCard';
import { Radar } from '../components/flights/Radar';
import { RecentFlights } from '../components/flights/RecentFlights';
import {
  ageAt, altitudeWords, distanceKm, distanceWords, flightName, height, moved, operator, routeWords, skyFacts, STALE_AFTER,
  type Sky,
} from '../components/flights/model';
import { Page } from '../components/layout/Page';
import { LoadError, LoadingRows } from '../components/ui/States';
import { useAuth } from '../contexts/AuthContext';
import { useNow } from '../hooks/useNow';
import { display } from '../lib/display';
import { useQuery } from '../lib/query';
import { useTimezone } from '../lib/timezone';
import '../styles/flights.css';

const HEIGHTS = { low: 'Low', middle: 'Middle', high: 'High' };

export function Flights() {
  const { data: sky, error, refetch } = useQuery<Sky>(
    '/api/smart/flights',
    async () => ({ ...await api.get<Omit<Sky, 'receivedAt'>>('/api/smart/flights'), receivedAt: Date.now() }),
    { refetchInterval: 10_000, staleTime: 8_000 },
  );
  const notConnected = error instanceof ApiError && error.status === 409;

  return (
    <Page className="flights-page">
      <h1 className="text-2xl font-bold tracking-tight">Flights</h1>
      {notConnected ? <SetUp connected={false} />
        : !sky ? error ? <LoadError what="flights" onRetry={refetch} /> : <LoadingRows label="Loading flights" />
        : sky.status === 'missing' ? <SetUp connected />
        : <>
          {error && <LoadError what="flights" onRetry={refetch} shown />}
          {sky.status === 'unavailable'
            ? <p role="status" className="hz-notice">FlightRadar24 is not answering in Home Assistant. Flights come back here by themselves when it does.</p>
            : <LiveSky sky={sky} />}
        </>}
    </Page>
  );
}

function SetUp({ connected }: { connected: boolean }) {
  const { user } = useAuth();
  if (user?.role !== 'admin') return <p className="text-ink-muted">A grown-up who runs Horizon can turn this page on.</p>;
  return connected ? (
    <div className="grid max-w-prose gap-2 text-ink-muted">
      <p>Flights come from the FlightRadar24 integration, which Home Assistant does not have yet.</p>
      <ol className="list-decimal space-y-1 pl-5">
        <li>In Home Assistant, install <a className="underline" href="https://github.com/AlexandrErohin/home-assistant-flightradar24" target="_blank" rel="noreferrer">FlightRadar24</a> from HACS or the Marketplace.</li>
        <li>Add it under Settings, Devices &amp; services, and choose how far around home to watch.</li>
      </ol>
      <p>This page finds it by itself.</p>
    </div>
  ) : <p className="text-ink-muted">Flights come from Home Assistant. <Link to="/integrations/home-assistant" className="underline">Connect Home Assistant</Link> first.</p>;
}

function LiveSky({ sky }: { sky: Sky }) {
  const now = useNow(1_000).getTime();
  const timezone = useTimezone();
  const [picked, setPicked] = useState<string | null>(null);
  const units = display().units;
  const age = ageAt(sky, now);
  const facts = useMemo(() => skyFacts(sky.flights, units), [sky.flights, units]);
  const flights = sky.flights.map((flight) => moved(flight, age));
  // The order comes from the last reading, so rows do not trade places every second.
  const nearest = flights.find((flight) => !flight.onGround) ?? flights[0] ?? null;
  const chosen = flights.find((flight) => flight.id === picked);
  const shown = chosen ?? nearest;

  return (
    <>
      <p className="text-ink-muted">
        {flights.length === 0 ? `Nothing is flying within about ${distanceWords(sky.rangeKm, units)} of home right now.` : `${flights.length} aircraft within about ${distanceWords(sky.rangeKm, units)} of home.`}
      </p>
      {flights.length > 0 && age > STALE_AFTER && <p role="status" className="hz-notice">No news from FlightRadar24 for {Math.round(age / 60)} minutes. These places may be wrong.</p>}
      <div className="flights-layout">
        <section aria-label="Sky map" className="flights-map">
          <Radar flights={flights} rangeKm={sky.rangeKm} selected={shown} onSelect={setPicked} />
          <ul aria-label="Colors by height" className="flights-key">
            {(['low', 'middle', 'high'] as const).map((name) => <li key={name} data-height={name}>{HEIGHTS[name]}</li>)}
          </ul>
        </section>
        <div className="grid min-w-0 content-start gap-[var(--card-gap)]">
          {!shown && <RecentFlights flights={sky.recent} now={now} />}
          {shown && <FlightCard flight={shown} now={now} timezone={timezone} following={!chosen} onFollow={() => setPicked(null)} />}
          {facts.length > 0 && flights.length > 1 && (
            <section aria-label="What stands out" className="flights-facts">
              {facts.map(({ label, value, flight }) => (
                <button key={label} type="button" onClick={() => setPicked(flight.id)}>
                  <span className="text-sm text-ink-muted">{label}</span>
                  <b>{value}</b>
                  <span className="text-sm text-ink-muted">{flightName(flight)}</span>
                </button>
              ))}
            </section>
          )}
        </div>
      </div>
      {flights.length > 0 && (
        <section aria-labelledby="flights-all" className="grid gap-2">
          <h2 id="flights-all" className="text-lg font-semibold">In the air around us</h2>
          <ul className="flights-list">
            {flights.map((flight) => (
              <li key={flight.id}>
                <button type="button" aria-pressed={flight.id === shown?.id} onClick={() => setPicked(flight.id)}>
                  <span className="flights-dot" data-height={height(flight)} aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <b>{flightName(flight)}</b> <span className="text-sm text-ink-muted">{operator(flight)}</span>
                    <span className="block text-sm">{routeWords(flight)}</span>
                  </span>
                  <span className="shrink-0 text-right text-sm tabular-nums">
                    <span className="block">{distanceWords(distanceKm(flight), units)}</span>
                    <span className="block text-ink-muted">{altitudeWords(flight, units)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {shown && sky.recent.length > 0 && <RecentFlights flights={sky.recent} now={now} />}
    </>
  );
}
