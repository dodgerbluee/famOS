import type { ReactNode } from 'react';

const sun = <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" /></>;
const cloud = <path d="M7 16a4 4 0 1 1 0-8 5 5 0 0 1 9.5 1H18a3.5 3.5 0 0 1 0 7Z" />;

const icons = {
  sun,
  partlyCloudy: <><path d="M4 10a4 4 0 0 1 6-5m-5-3 .5 1.5M2 6l1.5.5M10 2l-.5 1.5" />{cloud}</>,
  fog: <>{cloud}<path d="M5 19h14m-11 3h8" /></>,
  rain: <>{cloud}<path d="m8 19-1 2m6-2-1 2m6-2-1 2" /></>,
  snow: <>{cloud}<path d="M7 20h.01m5 2h.01m5-2h.01" /></>,
  storm: <>{cloud}<path d="m12 16-3 4h4l-2 3" /></>,
  birthday: <><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M4 16c2 2 4 2 6 0 1 2 3 2 4 0 2 2 4 2 6 0M8 11V8m4 3V8m4 3V8M8 5h.01M12 4h.01M16 5h.01" /></>,
  anniversary: <><circle cx="12" cy="15" r="6" /><path d="m7 5 2-3h6l2 3-5 4Z" /></>,
  newYear: <><path d="M6 6h12l-1.5 5.5a4.7 4.7 0 0 1-9 0L6 6ZM12 15v5m-3 1h6M5 3v2M3 4h4m13-1v4m-2-2h4" /></>,
  fireworks: <><path d="M12 2v5m0 10v5M2 12h5m10 0h5M5 5l3 3m8 8 3 3M5 19l3-3m8-8 3-3" /><circle cx="12" cy="12" r="2" /></>,
  pumpkin: <><path d="M12 7c-4-4-9-1-9 5s5 9 9 7c4 2 9-1 9-7s-5-9-9-5Zm0 0c0-2 1-3 3-4M8 13l1-1m6 0 1 1m-7 3h6" /></>,
  harvest: <path d="M5 21 19 3m-2 3c-4-1-6 0-6 4 4 1 6 0 6-4Zm-4 6c-5-1-7 1-6 5 4 0 6-1 6-5Zm2 1c1-4 3-5 6-5-1 4-3 6-6 5Zm-4 5c1-4 4-5 7-4-2 4-4 5-7 4Z" />,
  tree: <path d="m12 2-5 7h3l-5 5h3l-5 5h18l-5-5h3l-5-5h3l-5-7Zm0 17v3" />,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M7 3v4m10-4v4M3 10h18" /></>,
  milestone: <path d="M12 2l2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5Z" />,
  timer: <><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2 2M9 2h6" /></>,
  play: <path d="m9 5 11 7-11 7Z" />,
  pause: <path d="M9 5v14m6-14v14" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  previous: <path d="m14 5-7 7 7 7" />,
  next: <path d="m10 5 7 7-7 7" />,
} satisfies Record<string, ReactNode>;

export function HorizonIcon({ name }: { name: keyof typeof icons }) {
  return (
    <svg aria-hidden="true" className="horizon-icon" data-icon={name} width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {icons[name]}
    </svg>
  );
}

export function HorizonWeatherIcon({ condition }: { condition: string }) {
  const weather = condition.toLowerCase();
  const name = weather.includes('thunder') ? 'storm'
    : /snow|freezing/.test(weather) ? 'snow'
    : /rain|drizzle|showers/.test(weather) ? 'rain'
    : weather.includes('fog') ? 'fog'
    : weather === 'clear' ? 'sun' : 'partlyCloudy';
  return <HorizonIcon name={name} />;
}
