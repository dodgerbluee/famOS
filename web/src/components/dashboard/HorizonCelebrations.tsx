import { useSyncExternalStore, type ComponentProps, type CSSProperties } from 'react';
import { Link, useLocation } from 'react-router-dom';
import type { Countdown } from '../../api/client';
import { useIdle } from '../../contexts/IdleContext';
import { CountdownAvatars } from './CountdownAvatars';
import { HorizonIcon } from './HorizonIcon';

type IconName = ComponentProps<typeof HorizonIcon>['name'];

const holidays: Record<string, { theme: string; icon: IconName }> = {
  'holiday:new-year': { theme: 'new-year', icon: 'newYear' },
  'holiday:july-fourth': { theme: 'july-fourth', icon: 'fireworks' },
  'holiday:mlk-day': { theme: 'mlk-day', icon: 'milestone' },
  'holiday:presidents-day': { theme: 'presidents-day', icon: 'calendar' },
  'holiday:memorial-day': { theme: 'memorial-day', icon: 'harvest' },
  'holiday:juneteenth': { theme: 'juneteenth', icon: 'sun' },
  'holiday:labor-day': { theme: 'labor-day', icon: 'timer' },
  'holiday:columbus-day': { theme: 'columbus-day', icon: 'partlyCloudy' },
  'holiday:veterans-day': { theme: 'veterans-day', icon: 'milestone' },
  'holiday:halloween': { theme: 'halloween', icon: 'pumpkin' },
  'holiday:thanksgiving': { theme: 'thanksgiving', icon: 'harvest' },
  'holiday:christmas': { theme: 'christmas', icon: 'tree' },
};

function subscribeToVisibility(listener: () => void) {
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
}

const isScreenVisible = () => document.visibilityState === 'visible';

function BirthdayConfetti() {
  return (
    <span className="horizon-confetti" aria-hidden="true">
      {Array.from({ length: 24 }, (_, index) => {
        const side = index % 2 === 0 ? -1 : 1;
        const angle = (index * 31 % 160) - 80;
        return <i key={index} style={{
          '--confetti-x': `${side === -1 ? 10 + (index * 7 % 24) : 66 + (index * 7 % 24)}%`,
          '--confetti-drift': `${side * (26 + index * 13 % 92)}px`,
          '--confetti-turn': `${angle + side * 180}deg`,
          '--confetti-delay': `${index * 27 % 260}ms`,
        } as CSSProperties} />;
      })}
    </span>
  );
}

export function HorizonCelebrations({ items }: { items: Countdown[] }) {
  const idle = useIdle();
  const { pathname } = useLocation();
  const visible = useSyncExternalStore(subscribeToVisibility, isScreenVisible);
  const awake = !idle && visible && pathname === '/';

  return (
    <section className="horizon-celebrations" aria-label="Happening today">
      {items.map((item) => {
        const holiday = item.category === 'holiday' ? holidays[item.id] : undefined;
        const theme = holiday?.theme ?? item.category;
        const icon = holiday?.icon ?? (item.category === 'birthday' || item.category === 'anniversary' ? item.category : 'calendar');
        const label = item.category === 'birthday' ? 'Birthday today'
          : item.category === 'anniversary' ? 'Happy anniversary!'
          : item.category === 'holiday' ? 'Holiday today' : 'Happening today';
        return (
          <Link key={item.id} to="/countdowns" className="horizon-celebration" data-theme={theme}>
            {item.category !== 'holiday' && item.avatars?.length
              ? <CountdownAvatars avatars={item.avatars} />
              : <span className="horizon-celebration-symbol"><HorizonIcon name={icon} /></span>}
            <span className="horizon-celebration-copy">
              <small>{label}</small>
              <strong>{item.title}</strong>
            </span>
            <span className="horizon-celebration-art"><HorizonIcon name={icon} /></span>
            {item.category === 'birthday' && awake && <BirthdayConfetti />}
          </Link>
        );
      })}
    </section>
  );
}
