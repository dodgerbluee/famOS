import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { getQueryData, setQueryData } from '../../lib/query';
import { validProfile, type Settings, type Area, type Entity } from './model';

type Snapshot = { settings: Settings; areas: Area[]; at: number };

function prepare(settings: Settings) {
  const profile = settings.profile;
  if (profile && !validProfile(profile, 'server')) settings.profile = null;
  return settings;
}

export function useSmartHome(editing: boolean) {
  const { user } = useAuth();
  const admin = user?.role === 'admin' && user.sessionType === 'user';
  const key = 'smart:' + user?.sessionId;
  // Kiosks recheck permissions and never reuse a private snapshot across visits.
  const cached = admin ? getQueryData<Snapshot>(key) : undefined;
  const loadedAt = useRef(cached?.at ?? 0);
  const [settings, setSettings] = useState(cached?.settings);
  const [areas, setAreas] = useState<Area[]>(cached?.areas ?? []);
  const [synced, setSynced] = useState(false);
  const [error, setError] = useState('');
  const [commandError, setCommandError] = useState('');
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const inFlight = useRef(new Set<string>());
  const version = useRef(0);
  const timer = useRef<number>(undefined);
  const refresh = useCallback(async () => {
    const id = ++version.current;
    try {
      const result = await api.get<Area[]>('/api/smart/areas');
      if (id !== version.current) return;
      setAreas(result);
      setSynced(true);
      setError('');
    } catch (e) {
      if (id === version.current) setError((e as Error).message);
    }
  }, []);
  const load = useCallback(async () => {
    // Both at once: the devices take as long as the rooms.
    const devices = refresh();
    const next = prepare(await api.get<Settings>(admin ? '/api/smart/settings' : '/api/smart/dashboard'));
    loadedAt.current = Date.now();
    setSettings(next);
    setCommandError('');
    if (next.connected) return devices;
    await devices;
    ++version.current;
    setAreas([]);
    setError('');
  }, [admin, refresh]);

  useEffect(() => {
    if (admin && settings) setQueryData(key, { settings, areas, at: loadedAt.current });
  }, [settings, areas, admin, key]);

  useEffect(() => {
    const snapshot = admin ? getQueryData<Snapshot>(key) : undefined;
    const start = window.setTimeout(() => {
      if (snapshot && Date.now() - snapshot.at < 30000) {
        if (snapshot.settings.connected) void refresh();
      } else void load().catch((e) => setError(e.message));
    }, 0);
    return () => {
      window.clearTimeout(start);
      window.clearTimeout(timer.current);
    };
  }, [admin, key, load, refresh]);

  useEffect(() => {
    if (!settings?.connected || editing) return;
    const poll = () => {
      if (!document.hidden && !inFlight.current.size) void refresh();
    };
    const interval = window.setInterval(poll, 10000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [settings?.connected, editing, refresh]);

  async function saveMarker(key: string, value: string | null) {
    const bindings = await api.put<Settings['bindings']>('/api/smart/marker', { key, value });
    setSettings((prev) => prev && { ...prev, bindings });
  }

  async function toggle(items: Entity[], on: boolean) {
    const targets = items.filter((d) => !inFlight.current.has(d.id));
    if (!targets.length) return;
    setCommandError('');
    window.clearTimeout(timer.current);
    ++version.current;
    for (const d of targets) inFlight.current.add(d.id);
    setPending((prev) => ({ ...prev, ...Object.fromEntries(targets.map((d) => [d.id, on])) }));
    await Promise.all(
      targets.map(async (d) => {
        try {
          await api.post('/api/smart/control', { id: d.id, on });
          ++version.current;
          setAreas((prev) =>
            prev.map((a) => ({
              ...a,
              entities: a.entities.map((e) => (e.id === d.id ? { ...e, state: on ? 'on' : 'off' } : e)),
            })),
          );
        } catch (e) {
          setCommandError(d.name + ' · ' + (e as Error).message);
        } finally {
          inFlight.current.delete(d.id);
          setPending((prev) => {
            const next = { ...prev };
            delete next[d.id];
            return next;
          });
          if (!inFlight.current.size) timer.current = window.setTimeout(() => void refresh(), 600);
        }
      }),
    );
  }
  const displayed = Object.keys(pending).length
    ? areas.map((a) => ({
        ...a,
        entities: a.entities.map((e) =>
          Object.hasOwn(pending, e.id) ? { ...e, state: pending[e.id] ? 'on' : 'off' } : e,
        ),
      }))
    : areas;
  return {
    settings,
    live: synced && !error && settings?.connected,
    areas: displayed,
    admin,
    load,
    refresh,
    saveMarker,
    toggle,
    pending,
    error,
    commandError,
    setCommandError,
  };
}
