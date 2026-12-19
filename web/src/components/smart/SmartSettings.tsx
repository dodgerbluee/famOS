import { useState, type FormEvent } from 'react';
import { Dialog } from '../ui/Dialog';
import { api } from '../../api/client';
import { controls, matchArea, matchFixture, validProfile, type Area, type Settings } from './model';

export function SmartSettings({
  settings,
  areas,
  close,
  reload,
}: {
  settings: Settings;
  areas: Area[];
  close: () => void;
  reload: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [bindings, setBindings] = useState(settings.bindings);
  const [url, setUrl] = useState(settings.url);
  const [token, setToken] = useState('');
  async function run(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    setFeedback('');
    try {
      await action();
      setToken('');
      await reload();
      setFeedback(success);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'Could not save Smart settings');
    } finally {
      setBusy(false);
    }
  }
  function connect(event: FormEvent) {
    event.preventDefault();
    void run(() => api.put('/api/smart/connection', { url, token }), 'Home Assistant connected.');
  }
  const profile = settings.profile;
  return (
    <Dialog title="Smart settings" onClose={close} className="smart-dialog">
      <fieldset disabled={busy} className="smart-form">
        <p role="status">{busy ? 'Checking and saving…' : feedback}</p>
        <h3>Home Assistant</h3>
        <p>
          Use a URL reachable from the famOS server. Create a long-lived access token in your Home Assistant
          profile under Security.
        </p>
        <form onSubmit={connect}>
          <label>
            Server URL
            <input
              type="url"
              required
              placeholder="https://home.example.org"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>
          <label>
            Access token
            <input
              type="password"
              autoComplete="new-password"
              required
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </label>
          <button type="submit">Test and connect</button>
          {settings.url && (
            <button
              type="button"
              onClick={() =>
                void run(async () => {
                  await api.delete('/api/smart/connection');
                  setUrl('');
                }, 'Disconnected.')
              }
            >
              Disconnect
            </button>
          )}
        </form>
        <h3>Private floor plan</h3>
        <p>
          {profile
            ? 'Replacing your plan also resets area and device mappings.'
            : 'Import your Smart home JSON file to enable the floor views and room photos.'}
        </p>
        <input
          type="file"
          aria-label="Import private floor plan"
          accept=".json"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file || (profile && !window.confirm('Replace the floor plan and reset all mappings?')))
              return;
            void run(async () => {
              if (file.size > 10 * 1024 * 1024) throw new Error('The floor plan must be under 10 MB.');
              const parsed = JSON.parse(await file.text());
              if (!validProfile(parsed)) throw new Error('Invalid Smart home file.');
              await api.put('/api/smart/profile', parsed);
            }, 'Floor plan saved.');
          }}
        />
        {profile && !!areas.length && (
          <>
            <h3>Room matching</h3>
            <p>
              Matching names connect automatically. Choose a different area or assign individual controls for
              room photos below.
            </p>
            {profile.rooms.map((room, i) => {
              const area = matchArea(room, areas, bindings);
              const photo = profile.photos.find((p) => p.room === i);
              const key = 'area:' + room;
              return (
                <div key={room}>
                  <label>
                    {room}
                    <select
                      value={bindings[key] ?? 'auto'}
                      onChange={(e) => {
                        const next = { ...bindings };
                        if (e.target.value === 'auto') delete next[key];
                        else next[key] = e.target.value;
                        for (const device of photo?.devices ?? []) delete next[room + '/' + device.name];
                        setBindings(next);
                      }}
                    >
                      <option value="auto">Auto · {matchArea(room, areas, {})?.name ?? 'No match'}</option>
                      <option value="">Unassigned</option>
                      {areas.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {area &&
                    photo?.devices?.map((f) => {
                      const k = room + '/' + f.name;
                      return (
                        <label key={k}>
                          ↳ {f.name}
                          <select
                            value={bindings[k] ?? 'auto'}
                            onChange={(e) => {
                              const next = { ...bindings };
                              if (e.target.value === 'auto') delete next[k];
                              else next[k] = e.target.value;
                              setBindings(next);
                            }}
                          >
                            <option value="auto">
                              Auto · {matchFixture(f, room, area, {})?.name ?? 'No match'}
                            </option>
                            <option value="">Unassigned</option>
                            {controls(area).map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      );
                    })}
                </div>
              );
            })}
            <button
              onClick={() => void run(() => api.put('/api/smart/bindings', bindings), 'Mappings saved.')}
            >
              Save mappings
            </button>
          </>
        )}
      </fieldset>
    </Dialog>
  );
}
