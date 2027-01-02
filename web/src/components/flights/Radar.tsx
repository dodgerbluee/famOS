import { useContainerWidth } from '../../hooks/useContainerWidth';
import { display } from '../../lib/display';
import { flightName, height, labelsThatFit, rings, type Flight } from './model';

const AIRPLANE = 'M0-13c1.300 0 2 1.700 2 3.600v5L13 3v2.700L2 2.300v5.900l3.600 2.700V13L0 11.500-5.600 13v-2.100L-2 8.200V2.300L-13 5.700V3L-2-4.400v-5C-2-11.300-1.300-13 0-13Z';
const HELICOPTER = 'M0-9a4 4 0 0 1 4 4v4a4 4 0 0 1-2.800 3.800V10H4v2h-8v-2h2.800V2.800A4 4 0 0 1-4-1v-4a4 4 0 0 1 4-4ZM-12-4.500l24 2v1.600l-24-2z';

/**
 * The sky around home, north up. Everything in it is also in the list next to it,
 * which is what a keyboard or a screen reader uses.
 */
export function Radar({ flights, rangeKm, selected, onSelect }: {
  flights: Flight[]; rangeKm: number; selected: Flight | null; onSelect: (id: string) => void;
}) {
  const { ref, width } = useContainerWidth();
  const middle = width / 2;
  // Drawn in real pixels, so the words keep the size of the rest of the page.
  const scale = (middle - 14) / rangeKm;
  const at = (x: number, y: number): [number, number] => [middle + x * scale, middle - y * scale];
  const inside = flights.filter((flight) => Math.max(Math.abs(flight.x), Math.abs(flight.y)) * scale < middle - 6);
  const airports = new Map(flights.flatMap(({ from, to }) => [from, to]).flatMap((place) => place?.code && place.x !== null && place.y !== null ? [[place.code, at(place.x, place.y)] as const] : []));
  const ordered = [...inside].sort((a, b) => Number(b.id === selected?.id) - Number(a.id === selected?.id));
  const labels = labelsThatFit(ordered.map((flight) => {
    const [x, y] = at(flight.x, flight.y);
    const name = flightName(flight);
    const size = name.length * 11 + 6;
    const gap = flight.id === selected?.id ? 28 : 18;
    const flipped = x + gap + size > width;
    return { flight, name, x: flipped ? x - gap - size : x + gap, y: y - 12, width: size, height: 24, flipped };
  }));
  const path = (flight: Flight) => [...flight.trail, [flight.x, flight.y]].map(([x, y]) => at(x, y).map((part) => part.toFixed(1)).join(' ')).join('L');

  return (
    <div ref={ref} className="flights-radar">
      {width > 0 && (
        <svg width={width} height={width} viewBox={`0 0 ${width} ${width}`} role="img" aria-label={`Map of the sky around home with ${inside.length} aircraft`}>
          <circle cx={middle} cy={middle} r={rangeKm * scale} className="flights-sky" />
          <path d={`M${middle} 14V${width - 14}M14 ${middle}H${width - 14}`} className="flights-line" />
          {rings(rangeKm, display().units).map(({ km, label }) => (
            <g key={km}>
              <circle cx={middle} cy={middle} r={km * scale} className="flights-line" />
              <text x={middle + 5} y={middle + km * scale - 6} className="flights-note">{label}</text>
            </g>
          ))}
          <text x={middle} y={30} textAnchor="middle" className="flights-compass">N</text>
          <text x={width - 24} y={middle + 5} textAnchor="middle" className="flights-compass">E</text>
          <text x={24} y={middle + 5} textAnchor="middle" className="flights-compass">W</text>
          {[...airports].map(([code, [x, y]]) => (
            <g key={code}>
              <rect x={x - 4} y={y - 4} width="8" height="8" transform={`rotate(45 ${x} ${y})`} className="flights-airport" />
              <text x={x} y={y + 22} textAnchor="middle" className="flights-note">{code}</text>
            </g>
          ))}
          <g transform={`translate(${middle} ${middle})`} className="flights-home">
            <circle r="15" />
            <path d="M-7 0 0-7 7 0M-5-2v8H5v-8" />
          </g>
          {inside.map((flight) => <path key={flight.id} d={`M${path(flight)}`} data-height={height(flight)} data-selected={flight.id === selected?.id} className="flights-trail" />)}
          {[...ordered].reverse().map((flight) => {
            const [x, y] = at(flight.x, flight.y);
            return (
              <g key={flight.id} transform={`translate(${x.toFixed(1)} ${y.toFixed(1)})`} data-height={height(flight)} data-selected={flight.id === selected?.id} className="flights-plane" onClick={() => onSelect(flight.id)}>
                <circle r="22" className="flights-touch" />
                <path d={flight.helicopter ? HELICOPTER : AIRPLANE} transform={`rotate(${flight.heading ?? 0})`} />
              </g>
            );
          })}
          {labels.map(({ flight, name, x, y, width: size, flipped }) => (
            <text key={flight.id} x={flipped ? x + size : x} y={y + 17} textAnchor={flipped ? 'end' : 'start'} data-selected={flight.id === selected?.id} className="flights-label">{name}</text>
          ))}
        </svg>
      )}
    </div>
  );
}
