import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, memberTasksPath, type CalendarEvent, type DashboardPayload, type FamilyMember, type VikunjaTaskSimple } from '../api/client';
import { Art, Flurry, Icon, Music, Sky, Star, Twinkle } from '../components/christmas/magic';
import { christmasSource } from '../components/smart/christmas';
import { canControl, roomInventory, type Entity } from '../components/smart/model';
import { useSmartHome } from '../components/smart/useSmartHome';
import { useAuth } from '../contexts/AuthContext';
import { useChristmasClock } from '../hooks/useChristmasHome';
import { eventSpansDate } from '../lib/calendar';
import {
  chicagoClock,
  christmasAssetUrl,
  christmasDateLabel,
  formatChicagoClock,
  isLivingRoomName,
  remainingUntilChristmasMorning,
  resolveChristmasHome,
  type ChristmasMode,
} from '../lib/christmas';
import { useQuery } from '../lib/query';
import { formatTime } from '../lib/timezone';
import '@fontsource-variable/dm-sans';
import '@fontsource-variable/fraunces';
import '@fontsource/great-vibes';
import '../components/christmas/christmas.css';

const labels = ['Christmas Eve', 'Christmas Day'] as const;
const surprises = [
  ['The gift of time', 'Everyone gets ten minutes to teach the family something they love. A dance, a card trick, a drawing. Youngest goes first!'],
  ['Living room snowball fight', 'Roll clean socks into snowballs, build two pillow forts, and see who can land the most snowballs in a laundry basket.'],
  ['Christmas treasure hunt', 'Hide a shiny ornament somewhere in the living room. Give the family three clues and see who can spot it first.'],
  ['A very merry photo booth', 'Find the silliest hats in the house, strike a pose by the tree, and give your family photo a funny title.'],
] as const;
const fallbackPlans: Record<ChristmasMode, [string, string, string][]> = {
  eve: [
    ['4:30 PM', 'Cookies & cocoa', 'Decorate a cookie for Santa and one for yourself.'],
    ['6:00 PM', 'Christmas Eve dinner', 'Gather around the table and share a favorite Christmas memory.'],
    ['7:30 PM', 'Pajamas & a movie', 'Bring the blankets to the living room and pick a family favorite.'],
  ],
  day: [
    ['7:00 AM', 'Stockings & presents', 'Gather by the tree to open stockings together.'],
    ['9:30 AM', 'Christmas breakfast', 'Make cinnamon rolls and hot chocolate to share.'],
    ['3:00 PM', 'Family games', 'Let the youngest person choose the first game.'],
  ],
};
const fallbackLists: Record<ChristmasMode, [string, boolean][]> = {
  eve: [
    ['Hang the stockings', true],
    ['Set out milk & cookies', false],
    ['Leave carrots for the reindeer', false],
  ],
  day: [
    ['Take a family photo', false],
    ['Call the grandparents', false],
    ['Write a thank-you note', false],
  ],
};
const nav = [
  ['home', 'Home', 'house'],
  ['calendar', 'Calendar', 'calendar'],
  ['tasks', 'Checklist', 'list'],
  ['letter', 'North Pole', 'letter'],
  ['smart', 'Smart', 'smart'],
] as const;

type PlanItem = { time: string; title: string; detail?: string };
type ListItem = { id: string; title: string; done: boolean; fallback?: boolean };
type HolidaySwitch = { key: string; label: string; icon: string; entity?: Entity; on: boolean; disabled: boolean };

function Clock({ now }: { now: Date }) {
  const { clock, period } = formatChicagoClock(now);
  return (
    <div className="clock">
      {clock}
      <small>{period}</small>
    </div>
  );
}

function Countdown({ now }: { now: Date }) {
  const remaining = remainingUntilChristmasMorning(now);
  return (
    <div className="countdown">
      <div className="counter">
        {[Math.floor(remaining / 3600), Math.floor(remaining / 60) % 60, remaining % 60].map((value, i) => (
          <span key={i} style={{ display: 'contents' }}>
            {i > 0 && <span className="dots">:</span>}
            <span className="digit">
              {String(value).padStart(2, '0')}
              <small>{['Hours', 'Minutes', 'Seconds'][i]}</small>
            </span>
          </span>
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

function DateSwitch({ mode, select }: { mode: ChristmasMode; select: (mode: ChristmasMode) => void }) {
  return (
    <div className="date-switch" role="group" aria-label="Preview date">
      {labels.map((label, i) => {
        const value: ChristmasMode = i ? 'day' : 'eve';
        return (
          <button key={label} type="button" aria-pressed={mode === value} onClick={() => select(value)}>
            <Icon id={i ? 'sun' : 'moon'} size={17} />
            {label}
          </button>
        );
      })}
    </div>
  );
}

function Title({ title, onClick, art, sprites }: { title: string; onClick: () => void; art: string; sprites: boolean }) {
  return (
    <button type="button" className="card-title" onClick={onClick}>
      <Art name={art} sprites={sprites} />
      <h2>{title}</h2>
      <Icon id="arrow" size={17} />
    </button>
  );
}

function Timeline({ items, full = false }: { items: PlanItem[]; full?: boolean }) {
  if (!items.length) return <p className="empty-copy">Nothing on the calendar yet</p>;
  return (
    <div className="timeline">
      {items.map((item) => (
        <div className="event" key={item.time + item.title}>
          <time>{item.time}</time>
          <i />
          <div>
            {item.title}
            {full && item.detail && <p>{item.detail}</p>}
          </div>
        </div>
      ))}
    </div>
  );
}

function List({ items, toggle, full = false }: { items: ListItem[]; toggle: (item: ListItem) => void; full?: boolean }) {
  const shown = items.slice(0, full ? items.length : 3);
  if (!shown.length) return <p className="empty-copy">No tasks yet</p>;
  return (
    <div className="chores">
      {shown.map((item) => (
        <button key={item.id} type="button" className="chore" role="checkbox" aria-checked={item.done} onClick={() => toggle(item)}>
          <i>{item.done && <Icon id="check" size={16} />}</i>
          <span>{item.title}</span>
        </button>
      ))}
    </div>
  );
}

function Dialog({
  which,
  close,
  mode,
  familyName,
  plans,
  list,
  toggle,
  add,
  canAdd,
  surprise,
  next,
  sprites,
  agenda,
  setAgenda,
  agendaPlans,
}: {
  which: string;
  close: () => void;
  mode: ChristmasMode;
  familyName: string;
  plans: PlanItem[];
  list: ListItem[];
  toggle: (item: ListItem) => void;
  add: (title: string) => void;
  canAdd: boolean;
  surprise: number;
  next: () => void;
  sprites: boolean;
  agenda: ChristmasMode;
  setAgenda: (mode: ChristmasMode) => void;
  agendaPlans: PlanItem[];
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState('');
  useEffect(() => {
    const el = modal.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  const finished = list.length > 0 && list.every((item) => item.done);
  const letter = which === 'letter';
  const gift = which === 'surprise';
  const day = mode === 'day';
  return (
    <dialog
      className={'holiday-modal ' + which}
      ref={modal}
      aria-labelledby="modal-title"
      onCancel={close}
      onClick={(e) => {
        if (e.target === modal.current) close();
      }}
    >
      <div className="paper">
        <button type="button" className="close" onClick={close} aria-label="Close">
          <Icon id="close" />
        </button>
        {which === 'calendar' && (
          <>
            <Art name="globe" sprites={sprites} />
            <h2 id="modal-title">Family calendar</h2>
            <DateSwitch mode={agenda} select={setAgenda} />
            <h3>{christmasDateLabel(agenda)}</h3>
            <Timeline items={agenda === mode ? plans : agendaPlans} full />
          </>
        )}
        {which === 'tasks' && (
          <>
            <Art name="giftbox" sprites={sprites} />
            <h2 id="modal-title">{day ? 'Christmas list' : 'Santa’s checklist'}</h2>
            <h3>{finished ? (day ? 'All done. Merry Christmas!' : 'Ready for Santa!') : christmasDateLabel(mode)}</h3>
            <List items={list} toggle={toggle} full />
            {canAdd && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (value.trim()) {
                    add(value.trim());
                    setValue('');
                  }
                }}
              >
                <input value={value} maxLength={70} onChange={(e) => setValue(e.target.value)} placeholder="Add a family task" aria-label="Family task" />
                <button type="submit" aria-label="Add task">
                  <Icon id="plus" />
                </button>
              </form>
            )}
          </>
        )}
        {letter && (
          <>
            <Art name="hearth" sprites={sprites} />
            <p className="postmark">
              <Star />
              North Pole Post
              <Star />
            </p>
            <h2 id="modal-title">Dear {familyName} family,</h2>
            {day ? (
              <p>What a view from my sleigh last night! I could see your tree sparkling through the window. Rudolph and I have one last Christmas wish. Give everyone in your house a very big hug from us.</p>
            ) : (
              <p>We’re packing the sleigh for our big trip! Rudolph has been practicing his rooftop landings. If you hear a little thump tonight, it might be him. Leave a carrot by the cookies if you can.</p>
            )}
            <p className="signature">
              Merry Christmas,
              <br />
              Santa Claus
            </p>
          </>
        )}
        {gift && (
          <>
            <Art name="giftbox" sprites={sprites} />
            <p className="postmark">
              <Star />
              For the {familyName} family
              <Star />
            </p>
            <h2 id="modal-title">{surprises[surprise][0]}</h2>
            <p>{surprises[surprise][1]}</p>
            <button type="button" className="again" onClick={next}>
              <Icon id="replay" size={16} />
              Another surprise
            </button>
          </>
        )}
      </div>
    </dialog>
  );
}

function plansFromEvents(events: CalendarEvent[], dateKey: string, timezone: string): PlanItem[] {
  return events
    .filter((event) => eventSpansDate(event, dateKey, timezone))
    .sort((a, b) => a.startAt.localeCompare(b.startAt))
    .map((event) => ({
      time: event.allDay ? 'All day' : formatTime(event.startAt, timezone),
      title: event.title,
      detail: event.location || event.description,
    }));
}

export function ChristmasHome() {
  const now = useChristmasClock();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const season = resolveChristmasHome(now, params);
  const { user, hasPermission } = useAuth();
  const [preview, setPreview] = useState<ChristmasMode | null>(null);
  const lastCalendar = useRef(season.calendar);
  const [snow, setSnow] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [popup, setPopup] = useState('');
  const [surprise, setSurprise] = useState(0);
  const [agenda, setAgenda] = useState<ChristmasMode>(season.mode);
  const [fallback, setFallback] = useState(fallbackLists);
  const [decorations, setDecorations] = useState<Record<string, boolean>>({ outdoor: true, tree: true, fireplace: false });
  const [houseFailed, setHouseFailed] = useState(false);
  const smart = useSmartHome(false);

  useEffect(() => {
    if (lastCalendar.current !== season.calendar) {
      lastCalendar.current = season.calendar;
      setPreview(null);
      setPopup('');
    }
  }, [season.calendar]);

  const mode: ChristmasMode = season.preview ? season.mode : (preview ?? season.mode);
  const day = mode === 'day';
  const timezone = 'America/Chicago';
  const year = chicagoClock(now).year;
  const eveKey = `${year}-12-24`;
  const dayKey = `${year}-12-25`;
  const activeKey = day ? dayKey : eveKey;

  const { data: dashboard } = useQuery<DashboardPayload>('/api/dashboard', () => api.get<DashboardPayload>('/api/dashboard'), { staleTime: 10_000 });
  const { data: assets } = useQuery<{ sprites: boolean; eve: boolean; day: boolean }>('/api/christmas', () => api.get('/api/christmas'), { staleTime: 60_000 });
  const { data: family = [] } = useQuery<FamilyMember[]>('/api/family', () => api.get('/api/family'), { staleTime: 60_000, enabled: Boolean(user) });
  const adults = family.filter((member) => member.role === 'admin' || member.role === 'parent');
  const memberId = user?.role === 'kiosk' ? adults[0]?.id : user?.memberId;
  const tasksPath = hasPermission('tasks.view') && memberId ? memberTasksPath(memberId) : null;
  const { data: tasks = [], refetch: reloadTasks } = useQuery<VikunjaTaskSimple[]>(tasksPath, () => api.get(tasksPath!), {
    staleTime: 15_000,
    enabled: Boolean(tasksPath),
  });

  const familyName = dashboard?.settings?.family_name || 'Sanders';
  const sprites = !!assets?.sprites;
  const events = dashboard?.events ?? [];
  const livePlans = plansFromEvents(events, activeKey, timezone);
  const otherPlans = plansFromEvents(events, agenda === 'day' ? dayKey : eveKey, timezone);
  const plans = livePlans.length ? livePlans : fallbackPlans[mode].map(([time, title, detail]) => ({ time, title, detail }));
  const agendaPlans = (agenda === mode ? livePlans : otherPlans).length
    ? agenda === mode
      ? livePlans
      : otherPlans
    : fallbackPlans[agenda].map(([time, title, detail]) => ({ time, title, detail }));

  const liveList: ListItem[] = tasks.map((task) => ({ id: String(task.id), title: task.title, done: task.done }));
  const list = liveList.length ? liveList : fallback[mode].map(([title, done], i) => ({ id: 'fallback-' + i, title, done, fallback: true }));
  const done = list.filter((item) => item.done).length;

  const switches = useMemo<HolidaySwitch[]>(() => {
    const settings = smart.settings;
    const areas = smart.areas;
    const names = settings?.profile?.rooms ?? [];
    const matches = roomInventory(names, areas, settings?.bindings ?? {});
    const living = names.find(isLivingRoomName);
    const livingArea = living ? matches[names.indexOf(living)] : undefined;
    const outdoor = settings ? christmasSource(undefined, matches, names, settings.bindings, areas).entity : undefined;
    const tree =
      (settings && living ? christmasSource(living, matches, names, settings.bindings, areas).entity : undefined) ??
      areas.flatMap((area) => area.entities).find((entity) => /tree/i.test(entity.name) && /^(light|switch)\./.test(entity.id));
    const fireplace =
      livingArea?.entities.find((entity) => /fireplace|fire place/i.test(entity.name)) ??
      areas.flatMap((area) => area.entities).find((entity) => /fireplace|fire place/i.test(entity.name));
    const admin = user?.role === 'admin' && user.sessionType === 'user';
    const allowed = (entity?: Entity) => !!entity && !!settings && canControl(entity, admin, settings);
    const resolve = (key: string, label: string, icon: string, entity?: Entity): HolidaySwitch => ({
      key,
      label,
      icon,
      entity,
      on: entity ? entity.state === 'on' : !!decorations[key],
      disabled: !!entity && (!allowed(entity) || Object.hasOwn(smart.pending, entity.id)),
    });
    return [
      resolve('outdoor', 'Outdoor lights', 'lights', outdoor),
      resolve('tree', 'Christmas tree', 'tree', tree),
      resolve('fireplace', 'Fireplace', 'fire', fireplace),
    ];
  }, [smart.settings, smart.areas, smart.pending, decorations, user]);

  const outdoorOn = switches[0]?.on ?? true;
  const treeOn = switches[1]?.on ?? true;
  const houseSrc = christmasAssetUrl(day ? 'day' : 'eve');

  function selectMode(next: ChristmasMode) {
    if (season.calendar) setPreview(next);
    else {
      const nextParams = new URLSearchParams(params);
      nextParams.set('christmas', next);
      setParams(nextParams, { replace: true });
    }
    setAgenda(next);
  }

  function openClassic() {
    const nextParams = new URLSearchParams(params);
    nextParams.set('christmas', 'off');
    setParams(nextParams, { replace: true });
  }

  function smartQuery(extra: Record<string, string>) {
    const next = new URLSearchParams(extra);
    if (season.preview || preview) next.set('christmas', preview ?? season.mode);
    else if (season.calendar) next.set('christmas', mode);
    return '/smart?' + next.toString();
  }

  async function toggleItem(item: ListItem) {
    if (item.fallback) {
      setFallback((prev) => ({
        ...prev,
        [mode]: prev[mode].map((entry, i) => (item.id === 'fallback-' + i ? [entry[0], !entry[1]] : entry)),
      }));
      return;
    }
    await api.post(`/api/tasks/${item.id}/${item.done ? 'uncomplete' : 'complete'}`, {});
    reloadTasks();
  }

  async function addTask(title: string) {
    if (!memberId) return;
    await api.post('/api/tasks', { title, memberId });
    reloadTasks();
  }

  function flip(item: HolidaySwitch) {
    if (item.entity) {
      if (!item.disabled) void smart.toggle([item.entity], !item.on);
      return;
    }
    setDecorations((prev) => ({ ...prev, [item.key]: !prev[item.key] }));
  }

  function change(id: string) {
    if (id === 'home') {
      setPopup('');
      return;
    }
    if (id === 'calendar') {
      navigate('/calendar');
      return;
    }
    if (id === 'tasks') {
      navigate('/tasks');
      return;
    }
    if (id === 'smart') {
      navigate(smartQuery({}));
      return;
    }
    setPopup(id);
  }

  return (
    <div className={'holiday ' + (day ? 'day' : 'eve') + (snow ? '' : ' still')}>
      <header className="mast">
        <button type="button" className="identity" onClick={() => change('home')} aria-label="Horizon home">
          <Art name="wreath" sprites={sprites} />
          <span>
            Horizon
            <small>{familyName} family</small>
          </span>
        </button>
        <DateSwitch mode={mode} select={selectMode} />
        <div className="extras">
          <button type="button" className="classic-home" onClick={openClassic}>
            Classic
          </button>
          <Music />
          <button type="button" aria-label="Snowfall" title={snow ? 'Pause snowfall' : 'Let it snow'} aria-pressed={snow} onClick={() => setSnow(!snow)}>
            <Icon id="snow" />
          </button>
          <Clock now={now} />
        </div>
      </header>
      <main className="family">
        <section className="postcard" aria-label={day ? 'Christmas Day' : 'Christmas Eve'}>
          <Sky />
          <button
            type="button"
            className={'scene' + (!outdoorOn ? ' night-off' : '')}
            aria-label="Open floor plans"
            title="Open floor plans"
            onClick={() => navigate(smartQuery({ inside: '1' }))}
          >
            <div key={mode} className={'landscape' + (houseFailed || (day ? assets && !assets.day : assets && !assets.eve) ? ' fallback' : '')}>
              {!(houseFailed || (day ? assets && !assets.day : assets && !assets.eve)) && (
                <img
                  src={houseSrc}
                  alt="The family home dressed for Christmas in the snow"
                  onError={() => setHouseFailed(true)}
                />
              )}
              <Twinkle front={outdoorOn} tree={treeOn} />
            </div>
          </button>
          <div className="salutation" key={mode}>
            <p className="dateline">
              <Star />
              {christmasDateLabel(mode, now)}
              <Star />
            </p>
            <h1>{day ? 'Merry Christmas' : 'Christmas Eve'}</h1>
            {day ? (
              <div className="morning">
                <p>For the {familyName} family, with love</p>
                <button type="button" onClick={() => setPopup('surprise')}>
                  <Icon id="gift" />
                  Unwrap a surprise
                </button>
              </div>
            ) : (
              <Countdown now={now} />
            )}
          </div>
        </section>
        <section className="cards" aria-label="Family dashboard">
          <article className="agenda tile">
            <Title title={day ? 'Today’s plans' : 'Tonight’s plans'} onClick={() => setPopup('calendar')} art={day ? 'globe' : 'cocoa'} sprites={sprites} />
            <Timeline items={plans.slice(0, 3)} />
          </article>
          <article className="checklist tile">
            <Title title={day ? 'Christmas list' : 'Santa’s checklist'} onClick={() => setPopup('tasks')} art={day ? 'cocoa' : 'giftbox'} sprites={sprites} />
            <List items={list} toggle={(item) => void toggleItem(item)} />
            <button type="button" className="progress-line" aria-label="View full checklist" onClick={() => setPopup('tasks')}>
              <span>
                <i style={{ width: (list.length ? (done * 100) / list.length : 0) + '%' }} />
              </span>
              {list.length && done === list.length ? 'All done!' : done + ' of ' + list.length}
            </button>
          </article>
          <article className="devices tile">
            <Title title="Holiday home" onClick={() => navigate(smartQuery({ living: '1' }))} art={day ? 'hearth' : 'fir'} sprites={sprites} />
            <div className="switches">
              {switches.map((item) => (
                <button key={item.key} type="button" className="device" role="switch" aria-checked={item.on} disabled={item.disabled} onClick={() => flip(item)}>
                  <Icon id={item.icon} />
                  <span>{item.label}</span>
                  <i />
                </button>
              ))}
            </div>
          </article>
        </section>
      </main>
      <Flurry active={snow} />
      <footer className="foot">
        <nav className="holiday-nav" aria-label="Main">
          {nav.map(([id, title, icon]) => (
            <button key={id} type="button" aria-current={(popup || 'home') === id ? 'page' : undefined} onClick={() => change(id)}>
              <Icon id={icon} size={22} />
              {title}
            </button>
          ))}
        </nav>
      </footer>
      {popup && (
        <Dialog
          which={popup}
          close={() => setPopup('')}
          mode={mode}
          familyName={familyName}
          plans={plans}
          list={list}
          toggle={(item) => void toggleItem(item)}
          add={(title) => void addTask(title)}
          canAdd={hasPermission('tasks.manage')}
          surprise={surprise}
          next={() => setSurprise((surprise + 1) % surprises.length)}
          sprites={sprites}
          agenda={agenda}
          setAgenda={setAgenda}
          agendaPlans={agendaPlans}
        />
      )}
    </div>
  );
}
