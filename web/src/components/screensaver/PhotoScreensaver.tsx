import { useEffect, useState, useRef } from 'react';
import { api, immichAssetUrl } from '../../api/client';
import { useIdleScreen } from '../../hooks/useIdleScreen';
import { useIdleReporter } from '../../contexts/IdleContext';
import { shuffleAvoidingRepeat, type ImmichAsset } from '../../lib/photoOrder';
import {
  photoReportsPath,
  photoReportBusy,
  photoReportFor,
  photoReportFailed,
  photoReportMessage,
  photoReportSending,
  photoReportSent,
  freshPhotoReportState,
  type PhotoReportState,
} from '../../lib/photoReports';
import { formatDate, formatTime, useTimezone } from '../../lib/timezone';

const DISPLAY_INTERVAL = 20000;
const ALBUM_REFRESH_MS = 60 * 60 * 1000;
const ALBUM_RETRY_MS = 60 * 1000;

export function PhotoScreensaver({ timeout }: { timeout: number }) {
  const { active, resetIdle } = useIdleScreen(timeout);
  const setIdle = useIdleReporter();
  const [photos, setPhotos] = useState<ImmichAsset[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const timezone = useTimezone();
  const [now, setNow] = useState(() => new Date());
  const [motionEnabled, setMotionEnabled] = useState(false);
  const [motionReady, setMotionReady] = useState(false);
  const [motionError, setMotionError] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [reportState, setReportState] = useState<PhotoReportState | null>(null);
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
  const idleSession = useRef<AbortSignal | null>(null);
  const photoURL = front === 'a' ? srcA : srcB;
  const visible = active && Boolean(photoURL);
  const currentPhoto = photos[currentIndex];
  const motionURL = currentPhoto?.hasMotion
    ? `/api/immich/assets/${encodeURIComponent(currentPhoto.id)}/motion?source=${encodeURIComponent(currentPhoto.sourceId)}`
    : null;
  const playing = visible && motionEnabled && Boolean(motionURL) && !motionError;

  useEffect(() => {
    setIdle(visible);
    return () => setIdle(false);
  }, [visible, setIdle]);

  useEffect(() => {
    currentIndexRef.current = currentIndex;
  }, [currentIndex]);

  useEffect(() => {
    if (!active) return;
    return () => {
      setChromeVisible(false);
      setShowInfo(false);
      setMotionReady(false);
      setMotionError(false);
      setReportState(null);
    };
  }, [active]);

  useEffect(() => {
    if (!active) {
      if (rotateRef.current) clearTimeout(rotateRef.current);
      inflightRef.current = false;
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
          if (session.aborted) return;
          photosRef.current = shuffled;
          setPhotos(shuffled);
          currentIndexRef.current = index;
          setCurrentIndex(index);
          lastShownRef.current = asset.id;
          albumFetchedAt.current = Date.now();
          setSrcA(url);
          setFront('a');
          setMotionReady(false);
          setMotionError(false);
          setReportState(null);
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
    rotateRef.current = setTimeout(() => {
      void goNextRef.current();
    }, DISPLAY_INTERVAL);
  };

  useEffect(() => {
    if (!active || photos.length === 0) return;

    scheduleNext();

    return () => {
      if (rotateRef.current) clearTimeout(rotateRef.current);
    };
  }, [active, photos.length]);

  useEffect(() => {
    if (!playing || motionReady) return;
    const timeout = setTimeout(() => setMotionError(true), 15_000);
    return () => clearTimeout(timeout);
  }, [playing, motionReady, motionURL]);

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
    setMotionReady(false);
    setMotionError(false);
    // A report belongs to one photo; the button starts fresh when the photo changes.
    setReportState(null);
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
      if (photosRef.current !== album) break;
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

  if (!visible) return null;

  const photoDate = currentPhoto?.createdAt ? new Date(currentPhoto.createdAt) : null;
  const [time, period] = formatTime(now, timezone).split(/\s/);
  const reportMessage = photoReportMessage(photoReportFor(reportState, currentPhoto?.id));

  const toggleMotion = () => {
    setMotionReady(false);
    setMotionError(false);
    setMotionEnabled(!motionEnabled);
    if (!motionEnabled && motionURL) scheduleNext();
  };

  const handleReport = async () => {
    const photo = currentPhoto;
    if (!photo || photoReportBusy(reportState, photo.id)) return;
    setReportState((state) => photoReportSending(state, photo.id));
    try {
      await api.post(photoReportsPath, { assetId: photo.id, sourceId: photo.sourceId });
      setReportState((state) => photoReportSent(state ?? freshPhotoReportState(photo.id), photo.id));
    } catch {
      setReportState((state) => photoReportFailed(state ?? freshPhotoReportState(photo.id), photo.id));
    }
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

      {playing && motionURL && (
        <video
          className={`pointer-events-none absolute inset-0 size-full object-contain ${motionReady ? 'bg-canvas' : 'opacity-0'}`}
          key={motionURL}
          src={motionURL}
          poster={photoURL}
          autoPlay
          loop
          muted
          playsInline
          aria-hidden="true"
          onPlaying={() => setMotionReady(true)}
          onError={() => setMotionError(true)}
        />
      )}

      {chromeVisible && photos.length > 1 && (
        <>
          <PhotoArrow direction="previous" onClick={() => { void changePhoto(-1); }} />
          <PhotoArrow direction="next" onClick={() => { void changePhoto(1); }} />
        </>
      )}

      <div className="screensaver-dock">
        <div className="screensaver-clock">
          <time className="screensaver-time" dateTime={now.toISOString()}>
            {time}
            {period && <span>{period}</span>}
          </time>
          <div className="screensaver-date">
            {formatDate(now, timezone, { weekday: 'long', month: 'long', day: 'numeric' })}
          </div>
        </div>

        <div className="screensaver-actions">
          {showInfo && currentPhoto && (
            <div id="screensaver-photo-info" className="screensaver-info">
              <div className="break-words font-semibold text-ink">{currentPhoto.sourceName || 'Immich Album'}</div>
              {photoDate && !Number.isNaN(photoDate.getTime()) && (
                <div className="mt-1 text-sm text-ink-muted">
                  {formatDate(photoDate, timezone, { year: 'numeric', month: 'long', day: 'numeric' })} · {formatTime(photoDate, timezone)}
                </div>
              )}
            </div>
          )}
          {motionError && !showInfo && <p className="screensaver-info text-sm text-ink" role="status">Live Photo unavailable</p>}
          {reportMessage && !showInfo && <p className="screensaver-info text-sm text-ink" role="status">{reportMessage}</p>}
          {(chromeVisible || motionURL || motionEnabled || showInfo) && (
            <div className="screensaver-toolbar" role="group" aria-label="Photo controls">
              {(motionURL || motionEnabled) && (
                <button
                  type="button"
                  className="screensaver-live"
                  aria-label="Live Photo playback"
                  aria-pressed={motionEnabled}
                  title={motionEnabled ? 'Turn off Live Photo playback' : 'Turn on Live Photo playback'}
                  onClick={toggleMotion}
                >
                  <PhotoControlIcon name="live" />
                </button>
              )}
              <button type="button" aria-label="Photo information" title="Photo information" aria-expanded={showInfo} aria-controls={showInfo ? 'screensaver-photo-info' : undefined} onClick={() => setShowInfo((value) => !value)}>
                <PhotoControlIcon name="info" />
              </button>
              {currentPhoto && (
                <button
                  type="button"
                  aria-label="Report photo"
                  title="Report photo"
                  disabled={photoReportBusy(reportState, currentPhoto.id)}
                  onClick={() => { void handleReport(); }}
                >
                  <PhotoControlIcon name="report" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function PhotoArrow({ direction, onClick }: { direction: 'previous' | 'next'; onClick: () => void }) {
  return (
    <div
      className="screensaver-arrow-zone"
      data-direction={direction}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
    >
      <button type="button" aria-label={direction === 'previous' ? 'Previous photo' : 'Next photo'} onClick={onClick}>
        <span aria-hidden="true">{direction === 'previous' ? '‹' : '›'}</span>
      </button>
    </div>
  );
}

function PhotoControlIcon({ name }: { name: 'live' | 'info' | 'report' }) {
  const paths = {
    live: <><circle cx="12" cy="12" r="10" strokeDasharray="2 2.5" /><path d="m10 7.5 7 4.5-7 4.5z" fill="currentColor" stroke="none" /></>,
    info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5m0-8h.01" /></>,
    report: <><path d="M6 21V4" /><path d="M6 4h11l-2.5 4 2.5 4H6" /></>,
  };
  return (
    <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {paths[name]}
    </svg>
  );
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
