import { formatMoney } from '../../lib/money';

/** Weekly earnings, oldest first; the last bar is the current seven days. */
export function EarningsBars({ weeks, large = false }: { weeks: number[]; large?: boolean }) {
  const most = Math.max(...weeks, 1);
  const when = (index: number) => {
    const ago = weeks.length - 1 - index;
    return ago === 0 ? 'Last 7 days' : ago === 1 ? 'The week before' : `${ago} weeks ago`;
  };
  return (
    <ol className="hz-bars" data-large={large} aria-label="Earned each week">
      {weeks.map((amount, index) => (
        <li key={index} title={`${when(index)}: ${formatMoney(amount)}`}>
          <span className="sr-only">{when(index)}: {formatMoney(amount)}</span>
          {large && amount > 0 && <small aria-hidden="true">{formatMoney(amount)}</small>}
          <i aria-hidden="true" data-empty={amount === 0} style={{ height: `${Math.max(4, (amount / most) * 100)}%` }} />
        </li>
      ))}
    </ol>
  );
}
