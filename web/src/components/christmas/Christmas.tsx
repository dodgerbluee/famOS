import { Fragment, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { api, type DashboardPayload } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useWebSocket } from '../../hooks/useWebSocket';
import { discardQueries, invalidateQueriesWithPrefix, useQuery } from '../../lib/query';
import { formatDate, formatTime, fromDateKey, useTimezone } from '../../lib/timezone';
import { reloadLatestApp } from '../../lib/appVersion';
import { navItems } from '../layout/navItems';
import { useSmartHome } from '../smart/useSmartHome';
import { useSmartAccess } from '../smart/useSmartAccess';
import { canControl } from '../smart/model';
import { Art, Icon, Star, Sky, Twinkle, Flurry, Music } from './Magic';
import { useChecklist } from './useChecklist';
import { usePlans } from './usePlans';
import { Checklist, Timeline } from './Plans';
import { holidayDevices } from './devices';
import { timeRemaining } from './dates';
import { artURL, ChristmasContext, type ChristmasArt, type Holiday } from './season';
import './christmas.css';

const labels = { eve: 'Christmas Eve', day: 'Christmas Day' };
type Popup = 'tasks' | 'letter' | 'calendar' | 'surprise' | 'pages' | 'painting';
const links = [
  ['home', 'Home', 'house'],
  ['calendar', 'Calendar', 'calendar'],
  ['tasks', 'Checklist', 'list'],
  ['letter', 'North Pole', 'letter'],
  ['smart', 'Smart', 'smart'],
  ['pages', 'Pages', 'pages'],
] as const;
const surprises = [
  [
    'The gift of time',
    'Everyone gets ten minutes to teach the family something they love. A dance, a card trick, a drawing. Youngest goes first!',
  ],
  [
    'Living room snowball fight',
    'Roll clean socks into snowballs, build two pillow forts, and see who can land the most snowballs in a laundry basket.',
  ],
  [
    'Christmas treasure hunt',
    'Hide a shiny ornament somewhere in the living room. Give the family three clues and see who can spot it first.',
  ],
  [
    'A very merry photo booth',
    'Find the silliest hats in the house, strike a pose by the tree, and give your family photo a funny title.',
  ],
];
function useClock() {
  const [now, update] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => update(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function Clock() {
  const [hour, period] = formatTime(useClock(), useTimezone()).split(' ');
  return (
    <div className="clock">
      {hour}
      <small>{period}</small>
    </div>
  );
}

function Countdown({ midnight }: { midnight: number }) {
  const now = useClock();
  if (now >= midnight) return <p className="until">Santa has visited!</p>;
  return (
    <div className="countdown">
      <div className="counter">
        {timeRemaining(midnight, now).map((v, i) => (
          <Fragment key={i}>
            {i > 0 && <span className="dots">:</span>}
            <span className="digit">
              {String(v).padStart(2, '0')}
              <small>{['Hours', 'Minutes', 'Seconds'][i]}</small>
            </span>
          </Fragment>
        ))}
      </div>
      <div className="until">
        <i />
        Until Christmas
        <i />
      </div>
    </div>
  );
}

function DateSwitch({ mode, select }: { mode: Holiday; select: (d: Holiday) => void }) {
  return (
    <div className="date-switch" role="group" aria-label="Christmas date">
      {(['eve', 'day'] as const).map((d) => (
        <button key={d} aria-pressed={mode === d} onClick={() => select(d)}>
          <Icon id={d === 'day' ? 'sun' : 'moon'} size={17} />
          {labels[d]}
        </button>
      ))}
    </div>
  );
}

function Title({ title, onClick, art }: { title: string; onClick: () => void; art: string }) {
  return (
    <button className="card-title" onClick={onClick}>
      <Art name={art} />
      <h2>{title}</h2>
      <Icon id="arrow" size={17} />
    </button>
  );
}

function PopupFrame({
  label,
  which,
  close,
  children,
}: {
  label: string;
  which: Popup;
  close: () => void;
  children: ReactNode;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = modal.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      className={'holiday-modal ' + which}
      ref={modal}
      aria-label={label}
      onCancel={close}
      onClick={(e) => {
        if (e.target === modal.current) close();
      }}
    >
      <div className="paper">
        <button className="close" onClick={close} aria-label="Close">
          <Icon id="close" />
        </button>
        {children}
      </div>
    </dialog>
  );
}

function Agenda({ initial, year, close }: { initial: Holiday; year: string; close: () => void }) {
  const [selected, select] = useState(initial);
  const zone = useTimezone();
  const date = year + (selected === 'day' ? '-12-25' : '-12-24');
  const plans = usePlans(date);
  const { hasPermission } = useAuth();
  return (
    <>
      <Art name="globe" />
      <h2>Family calendar</h2>
      <DateSwitch mode={selected} select={select} />
      <h3>{formatDate(fromDateKey(date, zone), zone, { month: 'long', weekday: 'long', day: 'numeric' })}</h3>
      {plans.ideas && <p>Family ideas</p>}
      <Timeline plans={plans} full />
      {hasPermission('calendar.view') && (
        <Link to="/calendar" onClick={close} className="again">
          Open full calendar
        </Link>
      )}
    </>
  );
}

function Pages({ allowed, close }: { allowed: boolean; close: () => void }) {
  const { user, hasPermission, logout } = useAuth();
  return (
    <>
      <Art name="wreath" />
      <h2>Pages</h2>
      <div className="page-links" onClick={close}>
        {navItems
          .filter((item) => (item.permission === 'smart.view' ? allowed : hasPermission(item.permission)))
          .map((item) => (
            <Link key={item.to} to={item.to}>
              {item.icon(false)}
              {item.label}
            </Link>
          ))}
        <Link to="/?classic=1">Regular dashboard</Link>
        {hasPermission('settings.view') && (
          <>
            <Link to="/settings">Settings</Link>
            <Link to="/batch">Batch</Link>
          </>
        )}
        {user?.role === 'kiosk' ? (
          <button onClick={reloadLatestApp}>Reload</button>
        ) : (
          <button onClick={() => void logout()}>Log out</button>
        )}
      </div>
    </>
  );
}

interface FamilyProps {
  family: string;
  date: string;
  dateLabel: string;
  tasks: ReturnType<typeof useChecklist>;
  open: (v: Popup) => void;
  home?: ReturnType<typeof useSmartHome>;
}
function ConnectedFamily(props: FamilyProps) {
  const home = useSmartHome(false);
  return <Family {...props} home={home} />;
}
function Family({ family, date, dateLabel, tasks, open, home }: FamilyProps) {
  const zone = useTimezone();
  const plans = usePlans(date);
  const navigate = useNavigate();
  const { art, mode, room, decorations, setDecoration } = useContext(ChristmasContext)!;
  const day = mode === 'day';
  const { sources, canEnter, room: index } = holidayDevices(home?.settings, home?.areas ?? [], room);
  const status = sources.map(({ device, source, visible }) => {
    if (!visible) return !home?.settings?.profile;
    if (device) return device.state === 'on';
    return source && !source.id ? (decorations[source.key] ?? true) : false;
  });
  const [front, tree] = status;
  const image = art?.[mode];
  function living() {
    if (index !== undefined) navigate('/smart', { state: { room: index } });
    else if (art) open('painting');
    else if (home) navigate('/smart');
    else open('letter');
  }
  const enter = () => (canEnter ? navigate('/smart', { state: { plans: true } }) : living());
  const total = tasks.list.length;
  const available = sources.some((s) => s.visible);
  return (
    <main className="family">
      <section className="postcard" aria-label={labels[mode]}>
        <Sky />
        <button
          className={'scene' + (!front ? ' night-off' : '') + (!image ? ' snowy-globe' : '')}
          aria-label={
            canEnter
              ? 'Open floor plans'
              : art
                ? 'See Christmas inside'
                : home
                  ? 'Open Smart'
                  : 'Read Santa’s letter'
          }
          onClick={enter}
        >
          {image ? (
            <div key={mode} className="landscape">
              <img src={image} alt="The family home dressed for Christmas in the snow" />
              <Twinkle front={front} tree={tree} />
            </div>
          ) : (
            <Art name="globe" />
          )}
        </button>
        <div className="salutation" key={mode}>
          <p className="dateline">
            <Star />
            {dateLabel}
            <Star />
          </p>
          <h1>{day ? 'Merry Christmas' : 'Christmas Eve'}</h1>
          {day ? (
            <div className="morning">
              <p>For {family}, with love</p>
              <button onClick={() => open('surprise')}>
                <Icon id="gift" />
                Unwrap a surprise
              </button>
            </div>
          ) : (
            <Countdown midnight={fromDateKey(date.slice(0, 4) + '-12-25', zone, 0).getTime()} />
          )}
        </div>
      </section>
      <section className="cards" aria-label="Family dashboard">
        <article className="agenda tile">
          <Title title={plans.title} onClick={() => open('calendar')} art={day ? 'globe' : 'cocoa'} />
          <Timeline plans={plans} />
        </article>
        <article className="checklist tile">
          <Title
            title={day ? 'Christmas list' : 'Santa’s checklist'}
            onClick={() => open('tasks')}
            art={day ? 'cocoa' : 'giftbox'}
          />
          <Checklist tasks={tasks} />
          {total > 0 && (
            <button className="progress-line" aria-label="View full checklist" onClick={() => open('tasks')}>
              <span>
                <i style={{ width: (tasks.done * 100) / total + '%' }} />
              </span>
              {tasks.done === total ? 'All done!' : tasks.done + ' of ' + total}
            </button>
          )}
        </article>
        <article className="devices tile">
          <Title title="Holiday home" onClick={living} art={day ? 'hearth' : 'fir'} />
          {home?.settings && available ? (
            <div className="switches">
              {sources.map(({ source, device, label, icon, visible }, i) => {
                if (!visible) return null;
                const visual = source && !source.id;
                const permitted = device
                  ? home.live &&
                    canControl(device, home.admin, home.settings!) &&
                    !Object.hasOwn(home.pending, device.id)
                  : visual && (home.admin || home.settings?.mode === 'control');
                const hint = visual
                  ? 'Picture only'
                  : !device
                    ? 'Unlinked'
                    : !home.live || !['on', 'off'].includes(device.state)
                      ? 'Unavailable'
                      : !permitted && !Object.hasOwn(home.pending, device.id)
                        ? 'View only'
                        : '';
                return (
                  <button
                    className="device"
                    key={label}
                    role="switch"
                    aria-label={label}
                    aria-checked={status[i]}
                    disabled={!permitted}
                    onClick={() =>
                      device
                        ? void home.toggle([device], !status[i])
                        : source && setDecoration(source.key, !status[i])
                    }
                  >
                    <Icon id={icon} />
                    <span>{label}</span>
                    {hint && <small>{hint}</small>}
                    <i />
                  </button>
                );
              })}
              {home.commandError && <p role="alert">Couldn’t update that switch.</p>}
            </div>
          ) : (
            <div className="switches">
              {art && (
                <button className="device" onClick={living}>
                  <Icon id="tree" />
                  Look inside
                </button>
              )}
              {home ? (
                <button className="device" onClick={() => navigate('/smart')}>
                  <Icon id="smart" />
                  {home.error ? 'Retry Smart' : 'Open Smart'}
                </button>
              ) : (
                <button className="device" onClick={() => open('letter')}>
                  <Icon id="letter" />
                  Read Santa’s letter
                </button>
              )}
              <button className="device" onClick={() => open('surprise')}>
                <Icon id="gift" />
                Family activity
              </button>
            </div>
          )}
        </article>
      </section>
    </main>
  );
}

export default function Christmas({ today, initial }: { today: string; initial: Holiday }) {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const smart = pathname === '/smart';
  const navigate = useNavigate();
  const zone = useTimezone();
  const { allowed, revision } = useSmartAccess(true);
  const [mode, setMode] = useState(initial);
  const [snow, setSnow] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [popup, open] = useState<Popup | null>(null);
  const [surprise, setSurprise] = useState(0);
  const [visual, setVisual] = useState<Record<string, boolean>>({});
  const { data: art } = useQuery<ChristmasArt | null>(artURL, () => api.get(artURL), { staleTime: 300000 });
  const { data: dashboard } = useQuery<DashboardPayload>('/api/dashboard', () => api.get('/api/dashboard'));
  const name = dashboard?.settings?.family_name?.trim();
  const family = name ? 'the ' + name + (/family$/i.test(name) ? '' : ' family') : 'our family';
  const day = mode === 'day';
  const date = today.slice(0, 4) + (day ? '-12-25' : '-12-24');
  const dateLabel = formatDate(fromDateKey(date, zone), zone, {
    month: 'long',
    weekday: 'long',
    day: 'numeric',
  });
  const tasks = useChecklist(date);
  const room = art?.room ?? 'Living room';
  const decorations = { 'christmas:front': true, ['christmas:room:' + room]: true, ...visual };
  const close = () => open(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    body.current?.scrollTo(0, 0);
  }, [pathname, mode]);
  useWebSocket(({ type }) => {
    if (type === 'christmas_tasks_updated') invalidateQueriesWithPrefix('/api/christmas/tasks');
    if (type === 'christmas_art_updated') discardQueries((key) => key === artURL);
  });
  const props = { date, dateLabel, tasks, family, open };
  return (
    <ChristmasContext.Provider
      value={{
        mode,
        art,
        room,
        decorations,
        setDecoration: (key, on) => setVisual((prev) => ({ ...prev, [key]: on })),
        renderFront: (front, tree) => (
          <div className={'front-effects' + (!front ? ' dim' : '')}>
            <Twinkle front={front} tree={tree} />
            <Flurry active={snow} />
          </div>
        ),
      }}
    >
      <div className="xmas-root" ref={body}>
        <div className={'holiday ' + mode + (smart ? ' inside' : '') + (snow ? '' : ' still')}>
          <header className="mast">
            <button className="identity" onClick={() => navigate('/')} aria-label="Horizon home">
              <Art name="wreath" />
              <span>
                Horizon<small>{family.replace(/^the /, '')}</small>
              </span>
            </button>
            <DateSwitch mode={mode} select={setMode} />
            <div className="extras">
              <Music />
              <button
                aria-label="Snowfall"
                title={snow ? 'Pause snowfall' : 'Let it snow'}
                aria-pressed={snow}
                onClick={() => setSnow(!snow)}
              >
                <Icon id="snow" />
              </button>
              <Clock />
            </div>
          </header>
          {smart ? (
            <main className="rooms">
              <Outlet />
            </main>
          ) : allowed ? (
            <ConnectedFamily {...props} key={revision} />
          ) : (
            <Family {...props} />
          )}
          <Flurry active={snow && !smart} />
          <footer className="foot">
            <nav className="holiday-nav" aria-label="Primary">
              {links.map(([id, title, icon]) =>
                id === 'smart' && !allowed ? null : (
                  <button
                    key={id}
                    aria-current={(popup || (smart ? 'smart' : 'home')) === id ? 'page' : undefined}
                    onClick={() =>
                      id === 'home' ? navigate('/') : id === 'smart' ? navigate('/smart') : open(id)
                    }
                  >
                    <Icon id={icon} size={22} />
                    {title}
                  </button>
                ),
              )}
            </nav>
          </footer>
          {popup && (
            <PopupFrame
              label={
                links.find(([id]) => id === popup)?.[1] ??
                (popup === 'painting' ? 'Christmas at home' : 'Family surprise')
              }
              which={popup}
              close={close}
            >
              {popup === 'calendar' && <Agenda initial={mode} year={today.slice(0, 4)} close={close} />}
              {popup === 'tasks' && (
                <>
                  <Art name="giftbox" />
                  <h2>{day ? 'Christmas list' : 'Santa’s checklist'}</h2>
                  <h3>
                    {tasks.done && tasks.done === tasks.list.length
                      ? day
                        ? 'All done. Merry Christmas!'
                        : 'Ready for Santa!'
                      : dateLabel}
                  </h3>
                  <Checklist tasks={tasks} full />
                </>
              )}
              {popup === 'letter' && (
                <>
                  <Art name="hearth" />
                  <p className="postmark">
                    <Star />
                    North Pole Post
                    <Star />
                  </p>
                  <h2>Dear {name ? family.replace(/^the /, '') : 'friends'},</h2>
                  {day ? (
                    <p>
                      What a view from my sleigh last night! I could see your tree sparkling through the
                      window. Rudolph and I have one last Christmas wish. Give everyone in your house a very
                      big hug from us.
                    </p>
                  ) : (
                    <p>
                      We’re packing the sleigh for our big trip! Rudolph has been practicing his rooftop
                      landings. If you hear a little thump tonight, it might be him. Leave a carrot by the
                      cookies if you can.
                    </p>
                  )}
                  <p className="signature">
                    Merry Christmas,
                    <br />
                    Santa Claus
                  </p>
                </>
              )}
              {popup === 'surprise' && (
                <>
                  <Art name="giftbox" />
                  <p className="postmark">
                    <Star />
                    For {family}
                    <Star />
                  </p>
                  <h2>{surprises[surprise][0]}</h2>
                  <p>{surprises[surprise][1]}</p>
                  <button className="again" onClick={() => setSurprise((surprise + 1) % surprises.length)}>
                    <Icon id="replay" size={16} />
                    Another surprise
                  </button>
                </>
              )}
              {popup === 'painting' && art && (
                <img src={day ? art.roomDay : art.roomEve} alt={room + ' on ' + labels[mode]} />
              )}
              {popup === 'pages' && (
                <>
                  <Pages allowed={allowed} close={close} />
                  <small>{user?.name}</small>
                </>
              )}
            </PopupFrame>
          )}
        </div>
      </div>
    </ChristmasContext.Provider>
  );
}
