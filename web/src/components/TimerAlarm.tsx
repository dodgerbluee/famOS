import { useEffect, useState } from 'react';
import { api, type FamilyTimer } from '../api/client';
import { useAuth } from '../contexts/AuthContext';
import { invalidateQuery, useQuery } from '../lib/query';
import { justFinished } from '../lib/timers';
import { getTimers } from '../lib/timerQuery';
import { Dialog } from './ui/Dialog';

const RING_EVERY = 5_000;
const RING_FOR = 3 * 60_000;

function chime(audio: AudioContext) {
  [0, 0.25, 0.5, 1.2, 1.45, 1.7].forEach((at, index) => {
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    tone.frequency.value = [659, 784, 988][index % 3];
    volume.gain.setValueAtTime(0.0001, audio.currentTime + at);
    volume.gain.exponentialRampToValueAtTime(0.3, audio.currentTime + at + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + at + 0.4);
    tone.connect(volume).connect(audio.destination);
    tone.start(audio.currentTime + at);
    tone.stop(audio.currentTime + at + 0.45);
  });
}

/** Rings until stopped, for a few minutes at most. Returns whether the browser keeps it silent. */
function useRinging(ringing: string) {
  const [silent, setSilent] = useState(false);
  useEffect(() => {
    if (!ringing) return;
    let audio: AudioContext;
    try {
      audio = new AudioContext();
    } catch {
      return; // The message on screen still shows.
    }
    const ring = () => {
      // Browsers block sound on a page nobody has touched since it loaded.
      setSilent(audio.state !== 'running');
      if (audio.state === 'running') chime(audio);
      else void audio.resume().catch(() => { /* still blocked */ });
    };
    audio.onstatechange = () => { if (audio.state === 'running') ring(); };
    const first = setTimeout(ring, 50);
    const again = setInterval(ring, RING_EVERY);
    const enough = setTimeout(() => clearInterval(again), RING_FOR);
    return () => {
      audio.onstatechange = null;
      clearTimeout(first);
      clearInterval(again);
      clearTimeout(enough);
      void audio.close();
    };
  }, [ringing]);
  return silent;
}

/** Announces finished timers on every page, not only on Home. */
export function TimerAlarm() {
  const { hasPermission } = useAuth();
  const { data: timers } = useQuery<FamilyTimer[]>(hasPermission('countdowns.view') ? '/api/timers' : null, getTimers, { staleTime: 5_000 });
  const [now, setNow] = useState(() => Date.now());
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());

  // A new list is looked at once. Looking again after every look would never end,
  // and would keep a slow screen from ever finishing its page.
  useEffect(() => {
    const recheck = setTimeout(() => setNow(Date.now()), 0);
    return () => clearTimeout(recheck);
  }, [timers]);
  useEffect(() => {
    const waits = (timers ?? []).filter((timer) => timer.status !== 'paused').map((timer) => Date.parse(timer.endsAt) - Date.now());
    const next = Math.min(...waits.filter((wait) => wait > 0));
    if (!Number.isFinite(next)) return;
    const alarm = setTimeout(() => setNow(Date.now()), Math.min(next + 20, 2 ** 31 - 1));
    return () => clearTimeout(alarm);
  }, [timers, now]);

  const finished = justFinished(timers ?? [], now, 10 * 60_000).filter((timer) => !dismissed.has(timer.id));
  const ringing = finished.map((timer) => timer.id).join();
  const silent = useRinging(ringing);
  if (!finished.length) return null;

  const stop = () => {
    setDismissed((current) => new Set([...current, ...finished.map((timer) => timer.id)]));
    if (!hasPermission('countdowns.manage')) return;
    // Clearing it stops the message on every other screen too.
    void Promise.allSettled(finished.map((timer) => api.delete(`/api/timers/${timer.id}`))).then(() => invalidateQuery('/api/timers'));
  };
  return (
    <Dialog staysOnWall title="Time is up!" onClose={stop}>
      <p className="py-4 text-center text-2xl font-bold">{finished.map((timer) => `${timer.icon} ${timer.title}`).join(', ')}</p>
      {silent && <p role="status" className="pb-4 text-center text-sm text-ink-muted">This browser plays no sound until someone touches the page.</p>}
      <button type="button" autoFocus className="hz-button hz-button--primary w-full" onClick={stop}>Stop</button>
    </Dialog>
  );
}
