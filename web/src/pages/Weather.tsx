import type { CSSProperties } from 'react';
import { useQuery } from '../lib/query';
import { LoadError } from '../components/ui/States';
import { Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { api, ApiError, type WeatherData } from '../api/client';
import { HorizonWeatherIcon } from '../components/dashboard/HorizonIcon';
import { formatDate, formatTime, fromDateKey, useTimezone } from '../lib/timezone';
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

  const curve = heights(hours.slice(0, 24).map((hour) => hour.temperature));
  const line = smoothLine(curve);
  const metric = weather.units === 'metric';
  const wind = metric ? weather.windSpeed / 1.609 : weather.windSpeed;
  return (
    <div className="weather-page flex min-h-full flex-col gap-3 p-[var(--page-gutter)]">
      <h1 className="text-2xl font-bold tracking-tight">Weather</h1>
      {age > WEATHER_OLD && <p role="status" className="text-sm text-ink-muted">The weather service is not answering. This forecast is from {formatDate(weather.fetchedAt, timezone, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}.</p>}
      <section aria-labelledby="weather-today" className="overflow-hidden rounded-card border border-border-subtle bg-panel">
        <div className="grid items-stretch md:grid-cols-2">
          <div className="weather-now flex min-w-0 items-center gap-4 px-4 py-3 sm:px-5">
            <span className="weather-current-icon grid size-14 shrink-0 place-items-center rounded-card text-warning sm:size-16">
              <HorizonWeatherIcon condition={weather.condition} />
            </span>
            <div>
              <h2 id="weather-today" className="text-sm font-semibold text-ink-muted">Today</h2>
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <strong className="weather-degrees tabular-nums text-ink">{Math.round(weather.temperature)}°</strong>
                <span className="text-xl font-light text-ink">{weather.condition}</span>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 text-sm tabular-nums">
                <span className="weather-forecast-high">H {Math.round(weather.high)}°</span>
                <span className="weather-forecast-low">L {Math.round(weather.low)}°</span>
                {Number.isFinite(weather.feelsLike) && Math.round(weather.feelsLike) !== Math.round(weather.temperature) && (
                  <span className="text-ink-muted">Feels {Math.round(weather.feelsLike)}°</span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-stretch divide-x divide-border-subtle border-t border-border-subtle bg-panel-raised/45 md:border-t-0 md:border-l">
            {weather.sunrise && <SunBlock label="Sunrise" time={formatTime(weather.sunrise, timezone)} icon={<SunriseIcon />} />}
            {weather.sunset && <SunBlock label="Sunset" time={formatTime(weather.sunset, timezone)} icon={<SunsetIcon />} />}
            {dusk && <SunBlock label="Dusk" time={formatTime(dusk, timezone)} icon={<DuskIcon />} />}
          </div>
        </div>

        {hours.length > 0 && (
          <div className="border-t border-border-subtle px-3 pt-2 sm:px-5">
            <h3 className="px-1 text-sm font-semibold text-ink">Hourly forecast</h3>
            <div className="weather-hourly py-2" tabIndex={0} role="region" aria-label="Hourly forecast">
              <svg aria-hidden="true" className="weather-curve" viewBox={`0 0 ${curve.length} 100`} preserveAspectRatio="none">
                <path d={`${line}V100H0.5Z`} data-fill="true" /><path d={line} vectorEffect="non-scaling-stroke" />
              </svg>
              {hours.slice(0, 24).map((hour, index) => (
                <div key={hour.time} className="weather-hour relative flex min-w-0 flex-col items-center gap-1 px-1">
                  <span className="weather-hour-degrees text-lg font-light tabular-nums text-ink" style={{ '--height': curve[index] } as CSSProperties}>{Math.round(hour.temperature)}°</span>
                  <time dateTime={hour.time} className="whitespace-nowrap text-xs text-ink-muted">{formatDate(hour.time, timezone, { hour: 'numeric' })}</time>
                  <span title={hour.condition} className="weather-forecast-icon">
                    <HorizonWeatherIcon condition={hour.condition} />
                    <span className="sr-only">{hour.condition}</span>
                  </span>
                  <span className="weather-forecast-precip min-h-4 text-xs tabular-nums">{hour.precipProb > 0 ? `${hour.precipProb}%` : ''}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <section aria-labelledby="weather-readings" className="min-w-0 space-y-2 rounded-card border border-border-subtle bg-panel p-3">
          <h2 id="weather-readings" className="text-sm font-semibold text-ink">Current conditions</h2>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-3">
            <ConditionTile label="Humidity" value={`${weather.humidity}%`} sub={weather.humidity > 70 ? 'Muggy' : weather.humidity < 30 ? 'Dry' : 'Comfortable'} />
            <ConditionTile label="Wind" value={`${Math.round(weather.windSpeed)}`} unit={metric ? 'km/h' : 'mph'} sub={wind > 20 ? 'Gusty' : wind > 10 ? 'Moderate' : 'Light'} />
            <ConditionTile
              label="UV index"
              value={`${Math.round(weather.uvIndex)}`}
              sub={weather.uvIndex >= 8 ? 'Very High' : weather.uvIndex >= 6 ? 'High' : weather.uvIndex >= 3 ? 'Moderate' : 'Low'}
              accent={weather.uvIndex >= 8 ? 'text-negative' : weather.uvIndex >= 6 ? 'text-accent-peach' : weather.uvIndex >= 3 ? 'text-warning' : undefined}
            />
            <ConditionTile label="Precipitation" value={`${weather.precipProb}%`} sub={weather.precipProb >= 60 ? 'Likely' : weather.precipProb >= 30 ? 'Possible' : 'Unlikely'} accent={weather.precipProb >= 60 ? 'text-info' : undefined} />
            <ConditionTile label="Dew point" value={`${Math.round(weather.dewPoint)}°`} sub="Moisture level" />
            <ConditionTile label="Pressure" value={`${Math.round(weather.pressure)}`} unit="hPa" sub="Barometric" />
            {aq ? (
              <>
                <ConditionTile label="Air quality" value={`${aq.aqi}`} sub={aq.level} accent={aqiColor(aq.aqi)} />
                <ConditionTile label="PM2.5" value={aq.pm25.toFixed(1)} sub="Fine particles" accent={aq.pm25 > 35 ? 'text-negative' : aq.pm25 > 12 ? 'text-warning' : undefined} />
                {aq.dust > 0 ? (
                  <ConditionTile label="Dust" value={aq.dust.toFixed(1)} sub="µg/m³" accent={aq.dust > 100 ? 'text-negative' : aq.dust > 50 ? 'text-warning' : undefined} />
                ) : (
                  <ConditionTile label="PM10" value={aq.pm10.toFixed(1)} sub="Coarse particles" accent={aq.pm10 > 150 ? 'text-negative' : aq.pm10 > 54 ? 'text-warning' : undefined} />
                )}
              </>
            ) : (
              <>
                {weather.visibility > 0 && <ConditionTile label="Visibility" value={`${weather.visibility.toFixed(1)}`} unit={metric ? 'km' : 'mi'} sub="Distance" />}
                <InsightTile insight={insight} />
              </>
            )}
          </div>
        </section>

        <section aria-labelledby="weather-week" className="weather-forecast min-w-0 rounded-card border border-border-subtle p-3">
          <h2 id="weather-week" className="mb-1 text-sm font-semibold text-ink">7-day forecast</h2>
          <div className="divide-y divide-border-subtle/55">
            {(weather.daily || []).map((d) => {
              const dayLabel = formatDate(fromDateKey(d.date, timezone), timezone, { weekday: 'short' });
              return (
                <div key={d.date} className="weather-forecast-row flex items-center gap-2 py-1 sm:gap-3">
                  <span className="w-9 shrink-0 text-sm font-medium text-ink">{dayLabel}</span>
                  <span className="weather-forecast-icon grid size-6 shrink-0 place-items-center" title={d.condition}>
                    <HorizonWeatherIcon condition={d.condition} />
                    <span className="sr-only">{d.condition}</span>
                  </span>
                  <span className="weather-forecast-low w-8 shrink-0 text-right text-sm font-medium tabular-nums"><span className="sr-only">Low </span>{Math.round(d.low)}°</span>
                  <div aria-hidden="true" className="weather-forecast-track mx-1 h-1.5 flex-1 overflow-hidden rounded-full">
                    <div
                      className="weather-forecast-range h-full rounded-full"
                      style={{ width: `${Math.min(100, Math.max(15, ((d.high - d.low) / (metric ? 22 : 40)) * 100))}%` }}
                    />
                  </div>
                  <span className="weather-forecast-high w-8 shrink-0 text-sm font-medium tabular-nums"><span className="sr-only">High </span>{Math.round(d.high)}°</span>
                  <span className="weather-forecast-precip w-9 shrink-0 text-right text-xs tabular-nums">
                    {d.precipProb > 0 && <><span className="sr-only">Chance of precipitation </span>{d.precipProb}%</>}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}

function ConditionTile({ label, value, unit, sub, accent }: { label: string; value: string; unit?: string; sub: string; accent?: string }) {
  return (
    <div className="weather-reading flex min-w-0 flex-col gap-1 rounded-control bg-ink/5 px-3 py-2">
      <p className="text-ink-muted text-xs font-medium">{label}</p>
      <div>
        <p className={`text-2xl font-light leading-tight ${accent || 'text-ink'}`}>
          {value}
          {unit && <span className="text-sm font-medium text-ink-muted ml-1">{unit}</span>}
        </p>
        <p className="text-ink-muted text-xs">{sub}</p>
      </div>
    </div>
  );
}

function InsightTile({ insight }: { insight: WeatherInsight | null }) {
  if (!insight?.summary) {
    return null;
  }
  return (
    <div className="rounded-control bg-ink/5 px-4 py-3 flex flex-col justify-between col-span-2">
      <p className="text-ink-muted text-xs font-medium">Insight</p>
      <p className="text-ink text-sm leading-relaxed line-clamp-3">{insight.summary}</p>
    </div>
  );
}

function SunBlock({ label, time, icon }: { label: string; time: string; icon: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-1 items-center justify-center gap-1.5 px-1.5 py-2.5 sm:gap-2 sm:px-3">
      <span className="shrink-0">{icon}</span>
      <span className="min-w-0">
        <span className="block text-xs text-ink-muted">{label}</span>
        <span className="block whitespace-nowrap text-xs font-semibold tabular-nums text-ink sm:text-sm">{time}</span>
      </span>
    </div>
  );
}

function SunriseIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 2v4M4.93 10.93l1.41 1.41M2 18h2M20 18h2M17.66 12.34l1.41-1.41" />
      <path d="M18 18a6 6 0 0 0-12 0" />
      <path d="M12 2l3 3M12 2l-3 3" strokeWidth="1.5" />
    </svg>
  );
}

function SunsetIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fb923c" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 10v-4M4.93 10.93l1.41 1.41M2 18h2M20 18h2M17.66 12.34l1.41-1.41" />
      <path d="M18 18a6 6 0 0 0-12 0" />
      <path d="M12 10l3-3M12 10l-3-3" strokeWidth="1.5" />
    </svg>
  );
}

function DuskIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z" />
      <path d="M2 18h20" strokeWidth="1.5" />
    </svg>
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
