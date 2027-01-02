import type { Countdown } from '../../api/client';
import { countdownDays, formatCountdownDate } from '../../lib/countdowns';
import { Dialog } from '../ui/Dialog';
import { CountdownCalendars } from './CountdownCalendars';
import { CountdownEventImage } from './CountdownEventImage';

/** One countdown, and where it comes from. */
export function CountdownDetail({ countdown, onClose }: { countdown: Countdown; onClose: () => void }) {
  return (
    <Dialog title={countdown.title} onClose={onClose}>
      <div className="countdown-detail">
        <CountdownEventImage countdown={countdown} variant="avatar" />
        <p><b>{countdownDays(countdown.daysAway).spoken}</b>{formatCountdownDate(countdown.eventDate)}</p>
      </div>
      <CountdownCalendars countdown={countdown} />
    </Dialog>
  );
}
