import type { CSSProperties } from 'react';
import { useQuery } from '../lib/query';
import { LoadError } from '../components/ui/States';
import { Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { api, ApiError, type WeatherData } from '../api/client';
import { HorizonWeatherIcon } from '../components/dashboard/HorizonIcon';
import { formatDate, formatTime, fromDateKey, getDateKey, useTimezone } from '../lib/timezone';
import { useNow } from '../hooks/useNow';
import { asOf, WEATHER_GONE, WEATHER_OLD } from '../lib/weatherAge';

/** Each temperature as a height from 0 (the coldest) to 1. */
function heights(degrees: number[]) {
  const low = Math.min(...degrees);
  const range = Math.max(...degrees) - low;
  return degrees.map((value) => (range ? (value - low) / range : 0.5));
}

/** A line through the middle of each hour's column. */
function smoothLine(points: number[]) {
  const y = (height: number) => 62 - height * 38;
  return points.map((height, index) => {
    const x = index + 0.5;
    return index ? `C${x - 0.5} ${y(points[index - 1])} ${x - 0.5} ${y(height)} ${x} ${y(height)}` : `M${x} ${y(height)}`;
  }).join('');
}

interface WeatherInsight { summary: string; alerts: string; suggestion: string }
interface WeatherWithInsight { weather: WeatherData; insight: WeatherInsight }

export function Weather() {
  const { data: latest, error, refetch } = useQuery<WeatherData>('/api/weather', () => api.get('/api/weather'), { refetchInterval: 600_000 });
  const { data: advice } = useQuery<WeatherWithInsight>('/api/ai/weather-insight', () => api.get('/api/ai/weather-insight'), { staleTime: 600_000 });
  const { hasPermission } = useAuth();
  const insight = advice?.insight ?? null;
  const timezone = useTimezone();
  const now = useNow(60_000);
  const { age, hours } = asOf(latest, now);
  const weather = age > WEATHER_GONE ? undefined : latest;

  if (!weather && error instanceof ApiError && error.status === 404) {
    return (
      <div className="space-y-3 p-[var(--page-gutter)]">
        <h1 className="text-2xl font-bold">Weather</h1>
        <p className="text-ink-muted">{hasPermission('settings.edit') ? <Link to="/integrations/weather" className="underline">Add your location in Settings</Link> : 'A grown-up can add your location in Settings.'}</p>
      </div>
    );
  }
  if (!weather && error) {
    return <div className="space-y-3 p-[var(--page-gutter)]"><h1 className="text-2xl font-bold">Weather</h1><LoadError what="the weather" onRetry={refetch} /></div>;
  }
  if (!weather) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="w-8 h-8 border-2 border-brand border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  const dusk = weather.dusk || estimateDusk(weather.sunset);
  const aq = weather.airQuality;
  const metric = weather.units === 'metric';
  const degrees = (value: number) => `${Math.round(value)}°`;
  const next = hours.slice(0, 24);
  const curve = heights(next.map((hour) => hour.temperature));
  const line = smoothLine(curve);
  const days = weather.daily ?? [];
  const coldest = Math.min(...days.map((day) => day.low));
  const spread = Math.max(...days.map((day) => day.high)) - coldest || 1;
  const readings: [label: string, value: string, note?: string, tone?: string][] = [
    ['Feels like', degrees(Number.isFinite(weather.feelsLike) ? weather.feelsLike : weather.temperature)],
    ['Wind', `${Math.round(weather.windSpeed)} ${metric ? 'km/h' : 'mph'}`],
    ['Rain', `${weather.precipProb}%`],
    ['Humidity', `${weather.humidity}%`],
    ['UV index', `${Math.round(weather.uvIndex)}`, weather.uvIndex >= 8 ? 'Very high' : weather.uvIndex >= 6 ? 'High' : weather.uvIndex >= 3 ? 'Moderate' : 'Low'],
    ...(aq ? [['Air quality', `${aq.aqi}`, aq.level, aqiColor(aq.aqi)], ['Fine particles', aq.pm25.toFixed(1), 'µg/m³']] as [string, string, string, string?][] : []),
    ...(!aq && weather.visibility > 0 ? [['Visibility', `${weather.visibility.toFixed(1)} ${metric ? 'km' : 'mi'}`]] as [string, string][] : []),
    ['Dew point', degrees(weather.dewPoint)],
    ['Pressure', `${Math.round(weather.pressure)} hPa`],
    ...([['Sunrise', weather.sunrise], ['Sunset', weather.sunset], ['Dusk', dusk]].filter(([, at]) => at).map(([label, at]) => [label, formatTime(at, timezone)]) as [string, string][]),
  ];

  return (
    <div className="weather-page">
      <header>
        <div>
          <h1>Weather</h1>
          <p className="weather-degrees">{degrees(weather.temperature)}</p>
        </div>
        <p className="weather-summary">{insight?.summary || `${weather.condition}. High ${degrees(weather.high)}, low ${degrees(weather.low)}.`}</p>
      </header>
      {age > WEATHER_OLD && <p role="status" className="text-sm text-ink-muted">The weather service is not answering. This forecast is from {formatDate(weather.fetchedAt, timezone, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}.</p>}

      {next.length > 0 && (
        <div className="weather-hourly" tabIndex={0} role="region" aria-label="Hourly forecast">
          <svg aria-hidden="true" viewBox={`0 0 ${next.length} 100`} preserveAspectRatio="none">
            <defs>
              <linearGradient id="weather-line" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="62" y2="24"><stop offset="0.1" stopColor="var(--cold)" /><stop offset="0.75" stopColor="var(--warm)" /></linearGradient>
              <linearGradient id="weather-fill" x2="0" y2="1"><stop stopColor="rgb(var(--wash))" stopOpacity="0.2" /><stop offset="1" stopColor="rgb(var(--wash))" stopOpacity="0" /></linearGradient>
            </defs>
            <path d={`${line}V100H0.5Z`} fill="url(#weather-fill)" />
            <path d={line} fill="none" stroke="url(#weather-line)" strokeWidth="3.5" vectorEffect="non-scaling-stroke" />
          </svg>
          <ol>
            {next.map((hour, index) => (
              <li key={hour.time} style={{ '--height': curve[index] } as CSSProperties}>
                <b>{degrees(hour.temperature)}</b>
                <span title={hour.condition} className="weather-forecast-icon"><HorizonWeatherIcon condition={hour.condition} /><span className="sr-only">{hour.condition}</span></span>
                <time dateTime={hour.time}>{index ? formatDate(hour.time, timezone, { hour: 'numeric' }) : 'Now'}</time>
                <small>{hour.precipProb > 0 && <><span className="sr-only">Chance of rain </span>{hour.precipProb}%</>}</small>
              </li>
            ))}
          </ol>
        </div>
      )}

      <div className="weather-panels">
        <section aria-labelledby="weather-week">
          <h2 id="weather-week" className="sr-only">Next 7 days</h2>
          <ol className="weather-days">
            {days.map((day) => (
              <li key={day.date}>
                <b>{day.date === getDateKey(now, timezone) ? 'Today' : formatDate(fromDateKey(day.date, timezone), timezone, { weekday: 'short' })}</b>
                <span className="weather-forecast-icon"><HorizonWeatherIcon condition={day.condition} /></span>
                <span className="weather-condition">{day.condition}</span>
                <span className="weather-rain">{day.precipProb > 0 && <><span className="sr-only">Chance of rain </span>{day.precipProb}%</>}</span>
                <span className="text-ink-muted"><span className="sr-only">Low </span>{degrees(day.low)}</span>
                <i aria-hidden="true"><i style={{ left: `${((day.low - coldest) / spread) * 100}%`, width: `${((day.high - day.low) / spread) * 100}%` }} /></i>
                <span><span className="sr-only">High </span>{degrees(day.high)}</span>
              </li>
            ))}
          </ol>
        </section>
        <section aria-labelledby="weather-readings">
          <h2 id="weather-readings" className="sr-only">Right now</h2>
          <dl className="weather-readings">
            {readings.map(([label, value, note, tone]) => <div key={label}><dt>{label}</dt><dd>{value}{note && <small className={tone}>{note}</small>}</dd></div>)}
          </dl>
        </section>
      </div>
    </div>
  );
}

function estimateDusk(sunset: string) {
  if (!sunset) return '';
  const d = new Date(sunset);
  if (Number.isNaN(d.getTime())) return '';
  d.setMinutes(d.getMinutes() + 30);
  return d.toISOString();
}

function aqiColor(aqi: number): string {
  if (aqi <= 50) return 'text-positive';
  if (aqi <= 100) return 'text-warning';
  if (aqi <= 150) return 'text-accent-peach';
  return 'text-negative';
}
