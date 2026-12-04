import { useEffect, useState, useRef } from 'react';
import { api, immichAssetUrl } from '../api/client';
import { useIdleTimeout } from '../hooks/useIdleTimeout';
import { useIdleReporter, useScreensaverBlocked } from '../contexts/IdleContext';
import { useQuery } from '../lib/query';

interface ImmichAsset {
  id: string;
  createdAt?: string;
  sourceId: string;
  sourceName?: string;
  hasMotion?: boolean;
}

const DISPLAY_INTERVAL = 20000;
const ALBUM_REFRESH_MS = 60 * 60 * 1000;
const ALBUM_RETRY_MS = 60 * 1000;

export function Screensaver() {
  const { data: settings } = useQuery<Record<string, string>>(
    '/api/settings',
    () => api.get<Record<string, string>>('/api/settings'),
    { staleTime: 60_000 },
  );
  const timeoutSec = parseTimeout(settings?.screensaver_timeout);
  const { isIdle, resetIdle } = useIdleTimeout(timeoutSec);
  const setIdle = useIdleReporter();
  const screensaverBlocked = useScreensaverBlocked();
  const [photos, setPhotos] = useState<ImmichAsset[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [now, setNow] = useState(() => new Date());
  const [motion, setMotion] = useState(false);
  const [motionReady, setMotionReady] = useState(false);
  const [motionError, setMotionError] = useState(false);
  const motionRef = useRef(false);
  const [showInfo, setShowInfo] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(false);
  const [front, setFront] = useState<'a' | 'b'>('a');
  const [srcA, setSrcA] = useState('');
  const [srcB, setSrcB] = useState('');
  const rotateRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastShownRef = useRef<string | null>(null);
  const photosRef = useRef<ImmichAsset[]>([]);
  const currentIndexRef = useRef(0);
  const inflightRef = useRef(false);
  const goNextRef = useRef<() => Promise<void>>(async () => {});
  const gestureStartRef = useRef<{ x: number; y: number } | null>(null);
  const albumFetchedAt = useRef(0);
  const wasScreensaverBlocked = useRef(false);
  const idleSession = useRef<AbortSignal | null>(null);
  const active = isIdle && timeoutSec > 0 && !screensaverBlocked;
  const visible = active && Boolean(front === 'a' ? srcA : srcB);

  useEffect(() => {
    setIdle(visible);
    return () => setIdle(false);
  }, [visible, setIdle]);

  useEffect(() => {
    if (screensaverBlocked || wasScreensaverBlocked.current) resetIdle();
    wasScreensaverBlocked.current = screensaverBlocked;
  }, [screensaverBlocked, resetIdle]);

  useEffect(() => {
    currentIndexRef.current = currentIndex;
  }, [currentIndex]);

  useEffect(() => {
    if (!active) {
      if (rotateRef.current) clearTimeout(rotateRef.current);
      inflightRef.current = false;
      setChromeVisible(false);
      setShowInfo(false);
      motionRef.current = false;
      setMotion(false);
      setMotionReady(false);
      setMotionError(false);
      return;
    }

    const controller = new AbortController();
    const session = controller.signal;
    idleSession.current = session;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const loadAlbum = async () => {
      if (photosRef.current.length && Date.now() - albumFetchedAt.current < ALBUM_REFRESH_MS) return;
      try {
        const assets = await api.get<ImmichAsset[]>('/api/immich/album');
        if (session.aborted) return;
        const shuffled = shuffleAvoidingRepeat(assets, lastShownRef.current);
        for (const [index, asset] of shuffled.slice(0, 8).entries()) {
          const url = immichAssetUrl(asset.id, asset.sourceId, 'preview');
          try {
            await preloadImage(url);
          } catch {
            if (session.aborted) return;
            continue;
          }
          if (session.aborted || motionRef.current) return;
          photosRef.current = shuffled;
          setPhotos(shuffled);
          currentIndexRef.current = index;
          setCurrentIndex(index);
          lastShownRef.current = asset.id;
          albumFetchedAt.current = Date.now();
          setSrcA(url);
          setFront('a');
          return;
        }
      } catch {
        // Keep the last working photo or dashboard on screen during an outage.
      }
      if (!session.aborted) retry = setTimeout(() => { void loadAlbum(); }, ALBUM_RETRY_MS);
    };
    void loadAlbum();

    const updateClock = () => setNow(new Date());
    updateClock();
    const clockInterval = setInterval(updateClock, 10000);
    return () => {
      controller.abort();
      if (retry) clearTimeout(retry);
      clearInterval(clockInterval);
    };
  }, [active]);

  const scheduleNext = () => {
    if (rotateRef.current) clearTimeout(rotateRef.current);
    if (motionRef.current) return;
    rotateRef.current = setTimeout(() => {
      void goNextRef.current();
    }, DISPLAY_INTERVAL);
  };

  useEffect(() => {
    if (!active || motion || photos.length === 0) return;

    scheduleNext();

    return () => {
      if (rotateRef.current) clearTimeout(rotateRef.current);
    };
  }, [active, motion, photos.length]);

  useEffect(() => {
    if (!motion) return;
    const timeout = setTimeout(() => {
      motionRef.current = false;
      setMotion(false);
      setMotionReady(false);
      setMotionError(true);
    }, 30_000);
    return () => clearTimeout(timeout);
  }, [motion]);

  const showPhoto = (asset: ImmichAsset, index: number) => {
    const url = immichAssetUrl(asset.id, asset.sourceId, 'preview');
    if (front === 'a') {
      setSrcB(url);
      setFront('b');
    } else {
      setSrcA(url);
      setFront('a');
    }
    currentIndexRef.current = index;
    setCurrentIndex(index);
    lastShownRef.current = asset.id;
    setMotionError(false);
  };

  const changePhoto = async (direction: 1 | -1) => {
    if (!active || inflightRef.current) return;
    const album = photosRef.current;
    if (album.length === 0) return;
    const session = idleSession.current;
    if (!session || session.aborted) return;
    const startingIndex = currentIndexRef.current;
    const nextAlbum = direction === 1 && startingIndex === album.length - 1
      ? shuffleAvoidingRepeat(album, album[startingIndex]?.id ?? null)
      : album;
    const nextStart = nextAlbum === album ? startingIndex : -1;
    inflightRef.current = true;

    for (let offset = 1; offset <= nextAlbum.length; offset++) {
      const index = (nextStart + direction * offset + nextAlbum.length) % nextAlbum.length;
      const asset = nextAlbum[index];
      if (asset.id === album[startingIndex]?.id && visible) continue;
      try {
        await preloadImage(immichAssetUrl(asset.id, asset.sourceId, 'preview'));
      } catch {
        if (session.aborted) return;
        continue;
      }
      if (session.aborted) return;
      if (photosRef.current !== album || motionRef.current) break;
      if (nextAlbum !== album) {
        photosRef.current = nextAlbum;
        setPhotos(nextAlbum);
      }
      showPhoto(asset, index);
      break;
    }

    inflightRef.current = false;
    scheduleNext();
  };
  useEffect(() => {
    goNextRef.current = () => changePhoto(1);
  });

  const stopMotion = (failed = false) => {
    motionRef.current = false;
    setMotion(false);
    setMotionReady(false);
    setMotionError(failed);
  };

  if (!visible) return null;

  const currentPhoto = photos[currentIndex];
  const photoURL = front === 'a' ? srcA : srcB;
  const photoDate = currentPhoto?.createdAt ? new Date(currentPhoto.createdAt) : null;
  const clock = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' }).formatToParts(now);
  const period = clock.find(({ type }) => type === 'dayPeriod')?.value;
  const time = clock.filter(({ type }) => type !== 'dayPeriod').map(({ value }) => value).join('').trim();

  const toggleMotion = () => {
    if (motion) {
      stopMotion();
      return;
    }
    if (!currentPhoto?.hasMotion) return;
    motionRef.current = true;
    if (rotateRef.current) clearTimeout(rotateRef.current);
    setMotionError(false);
    setMotion(true);
  };

  const navigate = (direction: 1 | -1) => {
    stopMotion();
    void changePhoto(direction);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    gestureStartRef.current = { x: e.clientX, y: e.clientY };
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = gestureStartRef.current;
    gestureStartRef.current = null;
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (Math.abs(dy) > Math.abs(dx) && dy < -80) {
      resetIdle();
    }
  };

  const handlePhotoTap = () => {
    if (!chromeVisible) {
      setChromeVisible(true);
      return;
    }
    resetIdle();
  };

  return (
    <div
      className="screensaver fixed inset-0 z-[9999] isolate overflow-hidden bg-canvas"
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onKeyDown={(e) => { if (e.key === 'Escape') resetIdle(); }}
    >
      <button
        type="button"
        onClick={handlePhotoTap}
        className="absolute inset-0 block h-full w-full cursor-default focus-visible:outline focus-visible:-outline-offset-4 focus-visible:outline-brand"
        aria-label={chromeVisible ? 'Wake dashboard' : 'Show photo controls'}
      >
        <img
          src={srcA || undefined}
          onError={() => { if (front === 'a') setSrcA(''); }}
          className={`absolute inset-0 size-full object-contain transition-opacity duration-500 motion-reduce:transition-none ${front === 'a' ? 'opacity-100' : 'opacity-0'}`}
          alt=""
        />
        <img
          src={srcB || undefined}
          onError={() => { if (front === 'b') setSrcB(''); }}
          className={`absolute inset-0 size-full object-contain transition-opacity duration-500 motion-reduce:transition-none ${front === 'b' ? 'opacity-100' : 'opacity-0'}`}
          alt=""
        />
      </button>

      {motion && currentPhoto && (
        <video
          className={`pointer-events-none absolute inset-0 size-full object-contain ${motionReady ? 'bg-canvas' : 'opacity-0'}`}
          src={`/api/immich/assets/${encodeURIComponent(currentPhoto.id)}/motion?source=${encodeURIComponent(currentPhoto.sourceId)}`}
          poster={photoURL}
          autoPlay
          muted
          playsInline
          aria-hidden="true"
          onPlaying={() => setMotionReady(true)}
          onEnded={() => stopMotion()}
          onError={() => stopMotion(true)}
        />
      )}

      <div className="screensaver-dock">
        <div className="screensaver-clock">
          <time className="screensaver-time" dateTime={now.toISOString()}>
            {time}
            {period && <span>{period}</span>}
          </time>
          <div className="screensaver-date">
            {now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}
          </div>
        </div>

        <div className="screensaver-actions">
          {showInfo && chromeVisible && currentPhoto && !motionError && (
            <div id="screensaver-photo-info" className="screensaver-info">
              <div className="break-words font-semibold text-ink">{currentPhoto.sourceName || 'Immich Album'}</div>
              {photoDate && !Number.isNaN(photoDate.getTime()) && (
                <div className="mt-1 text-sm text-ink-muted">
                  {photoDate.toLocaleDateString([], { dateStyle: 'long' })} · {photoDate.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                </div>
              )}
            </div>
          )}
          {motionError && <p className="screensaver-info text-sm text-ink" role="status">Live Photo unavailable</p>}
          {(chromeVisible || currentPhoto?.hasMotion) && (
            <div className="screensaver-toolbar" role="group" aria-label="Photo controls">
              {chromeVisible && photos.length > 1 && (
                <>
                  <button type="button" aria-label="Previous photo" title="Previous photo" onClick={() => navigate(-1)}>
                    <PhotoControlIcon name="previous" />
                  </button>
                  <button type="button" aria-label="Next photo" title="Next photo" onClick={() => navigate(1)}>
                    <PhotoControlIcon name="next" />
                  </button>
                </>
              )}
              {currentPhoto?.hasMotion && (
                <button type="button" className="screensaver-live" aria-label={motion ? 'Stop Live Photo' : 'Play Live Photo'} onClick={toggleMotion}>
                  <PhotoControlIcon name={motion ? 'stop' : 'live'} />
                  <span>{motion ? (motionReady ? 'Stop' : 'Loading…') : 'Live Photo'}</span>
                </button>
              )}
              {chromeVisible && (
                <>
                  <button type="button" aria-label="Photo information" title="Photo information" aria-expanded={showInfo} aria-controls={showInfo ? 'screensaver-photo-info' : undefined} onClick={() => { setMotionError(false); setShowInfo((value) => !value); }}>
                    <PhotoControlIcon name="info" />
                  </button>
                  <button type="button" aria-label="Return to dashboard" title="Return to dashboard" onClick={resetIdle}>
                    <PhotoControlIcon name="dashboard" />
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function PhotoControlIcon({ name }: { name: 'previous' | 'next' | 'live' | 'stop' | 'info' | 'dashboard' }) {
  const paths = {
    previous: <path d="m15 18-6-6 6-6" />,
    next: <path d="m9 6 6 6-6 6" />,
    live: <><circle cx="12" cy="12" r="9" strokeDasharray="2 3" /><path d="m10 8 6 4-6 4z" fill="currentColor" stroke="none" /></>,
    stop: <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none" />,
    info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5m0-8h.01" /></>,
    dashboard: <><path d="m3 10 9-7 9 7v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><path d="M9 21v-7h6v7" /></>,
  };
  return (
    <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {paths[name]}
    </svg>
  );
}

function parseTimeout(raw?: string) {
  const parsed = raw ? parseInt(raw, 10) : 0;
  return parsed > 0 ? parsed : 0;
}

function shuffleAvoidingRepeat(arr: ImmichAsset[], lastShownId: string | null) {
  const unique = dedupeAssets(arr);
  const shuffled = interleaveTimeBuckets(unique);

  if (lastShownId && shuffled.length > 1 && shuffled[0]?.id === lastShownId) {
    [shuffled[0], shuffled[1]] = [shuffled[1], shuffled[0]];
  }

  return shuffled;
}

async function preloadImage(src: string) {
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('image load timed out')), 5000);
    img.onload = () => { clearTimeout(timeout); resolve(); };
    img.onerror = () => { clearTimeout(timeout); reject(new Error('image load failed')); };
    img.src = src;
  });
  await img.decode?.();
}

function dedupeAssets(arr: ImmichAsset[]) {
  const seen = new Set<string>();
  return arr.filter((asset) => {
    if (seen.has(asset.id)) return false;
    seen.add(asset.id);
    return true;
  });
}

function interleaveTimeBuckets(arr: ImmichAsset[]) {
  const buckets = new Map<string, ImmichAsset[]>();
  for (const asset of arr) {
    const key = bucketKey(asset.createdAt);
    const items = buckets.get(key) || [];
    items.push(asset);
    buckets.set(key, items);
  }

  const shuffledGroups = shuffleArray(Array.from(buckets.values()).map(shuffleArray));
  const result: ImmichAsset[] = [];
  let added = true;
  while (added) {
    added = false;
    for (const group of shuffledGroups) {
      const next = group.shift();
      if (next) {
        result.push(next);
        added = true;
      }
    }
  }
  return result;
}

function bucketKey(createdAt?: string) {
  if (!createdAt) return 'unknown';
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return 'unknown';
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function shuffleArray<T>(arr: T[]) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}
