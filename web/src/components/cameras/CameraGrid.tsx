import { useEffect, useState, useCallback, useRef, type CSSProperties } from 'react';
import { api, type Camera } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useQuery, setQueryData } from '../../lib/query';
import { toastError } from '../../lib/toast';
import { CameraOverlayControls } from './CameraOverlayControls';
import { CameraTileStream, effectiveCandidates, hasSubstream, idleSnapshot, orderForQuality } from './cameraTileStream';
import type { MediaSourceLike, SocketLike, StreamQuality } from './cameraTileStream';

export type CameraLayout = 'focus' | 'even';

interface CameraGridProps {
  onSelect?: (camera: Camera) => void;
  selectedCameraName?: string;
  liveCameraName?: string;
  streamGrid?: boolean;
  /** One camera large with the rest around it, or all the same size. */
  layout: CameraLayout;
  large: string | null;
  onEnlarge: (camera: string) => void;
  onClose?: () => void;
  screensaverLocked?: boolean;
  onToggleScreensaverLock?: () => void;
}

type Settings = Record<string, string>;

const SNAPSHOT_REFRESH_MS = 10_000;
const QUALITY_KEY = 'camera-quality';

export function CameraGrid({ onSelect, selectedCameraName, liveCameraName, streamGrid = false, layout, large, onEnlarge, onClose, screensaverLocked = false, onToggleScreensaverLock }: CameraGridProps) {
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [configured, setConfigured] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [snapshotVersion, setSnapshotVersion] = useState(() => Date.now());
  const dragItem = useRef<number | null>(null);
  const dragOverItem = useRef<number | null>(null);
  const isMobile = useIsMobile();
  // Remembered per device. Kiosks are often a Raspberry Pi, which cannot decode
  // a full-resolution camera stream in hardware, so they start on SD.
  const { user } = useAuth();
  const [savedQuality, setSavedQuality] = useState(() => localStorage.getItem(QUALITY_KEY));
  const quality: StreamQuality = savedQuality === 'sd' || savedQuality === 'hd'
    ? savedQuality
    : user?.role === 'kiosk' ? 'sd' : 'hd';
  const toggleQuality = () => {
    const next = quality === 'sd' ? 'hd' : 'sd';
    localStorage.setItem(QUALITY_KEY, next);
    setSavedQuality(next);
  };
  const { data: settings } = useQuery<Settings>(
    '/api/settings',
    () => api.get<Settings>('/api/settings'),
    { staleTime: 30_000 },
  );
  const cameraOrder = parseCameraOrder(settings?.camera_order);
  const cameraFitModes = parseCameraFitModes(settings?.camera_fit_modes || '');

  const load = useCallback(() => {
    api.get<{ available: boolean; configured: boolean }>('/api/cameras/status')
      .then((status) => {
        setConfigured(status.configured);
        setAvailable(status.available);
        if (status.available) {
          return api.get<Camera[]>('/api/cameras').then(setCameras);
        }
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const retry = () => {
    setError(null);
    load();
  };

  useEffect(() => {
    if (selectedCameraName) return;
    const timer = window.setInterval(() => { if (!document.hidden) setSnapshotVersion(Date.now()); }, SNAPSHOT_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [selectedCameraName]);

  const sortedCameras = sortCameras(cameras, cameraOrder);

  const saveOrder = (order: string[]) => {
    if (settings) {
      setQueryData('/api/settings', { ...settings, camera_order: JSON.stringify(order) });
    }
    api.put('/api/settings', { camera_order: JSON.stringify(order) }).catch((error) => toastError(error, 'Could not save the order of the cameras.'));
  };

  const handleDragStart = (index: number) => {
    dragItem.current = index;
  };

  const handleDragEnter = (index: number) => {
    dragOverItem.current = index;
  };

  const handleDragEnd = () => {
    if (dragItem.current === null || dragOverItem.current === null) return;
    if (dragItem.current === dragOverItem.current) {
      dragItem.current = null;
      dragOverItem.current = null;
      return;
    }

    const reordered = [...sortedCameras];
    const [removed] = reordered.splice(dragItem.current, 1);
    reordered.splice(dragOverItem.current, 0, removed);

    const newOrder = reordered.map((c) => c.name);
    saveOrder(newOrder);

    dragItem.current = null;
    dragOverItem.current = null;
  };

  if (error) {
    return (
      <div className="text-center py-12">
        <p className="text-negative text-lg mb-2">Could not load the cameras</p>
        <p className="text-ink-muted text-sm">{error}</p>
        <button onClick={retry} type="button" className="hz-button mt-4">
          Retry
        </button>
      </div>
    );
  }

  if (!configured) {
    return (
      <div className="py-12 text-center">
        <p className="mb-2 text-2xl text-ink-muted">Cameras are not set up</p>
        <p className="text-sm text-ink-muted">An admin can add a Frigate server in Settings › Integrations.</p>
      </div>
    );
  }

  if (available === false) {
    return (
      <div className="text-center py-12">
        <p className="text-ink-muted text-2xl mb-2">Cameras are offline</p>
        <p className="text-ink-muted text-sm">The camera server is not answering. An admin can check it in Settings.</p>
        <button onClick={retry} type="button" className="hz-button mt-4">
          Retry
        </button>
      </div>
    );
  }

  if (available === null) {
    return (
      <div className="text-center py-12">
        <p className="text-ink-muted">Checking cameras...</p>
      </div>
    );
  }

  if (sortedCameras.length === 0) {
    return (
      <div className="text-center py-12">
        <p className="text-ink-muted">No cameras found</p>
      </div>
    );
  }

  const focus = layout === 'focus' && sortedCameras.length > 2;
  const largeName = sortedCameras.some((camera) => camera.name === large) ? large : sortedCameras[0].name;
  const [columns, rows] = wallShape(sortedCameras.length, focus);

  return (
    <div className="camera-wall" data-layout={focus ? 'focus' : 'even'} style={{ '--columns': columns, '--rows': rows } as CSSProperties}>
      {sortedCameras.map((cam, index) => (
        <CameraTile
          key={cam.name}
          camera={cam}
          index={index}
          large={focus && cam.name === largeName}
          onSelect={focus && !isMobile && cam.name !== largeName ? () => onEnlarge(cam.name) : onSelect}
          enlarges={focus && !isMobile && cam.name !== largeName}
          onDragStart={handleDragStart}
          onDragEnter={handleDragEnter}
          onDragEnd={handleDragEnd}
          fitMode={cameraFitModes[cam.name] || 'cover'}
          disableDrag={isMobile}
          selected={selectedCameraName === cam.name}
          shouldStream={streamGrid || liveCameraName === cam.name}
          snapshotVersion={snapshotVersion}
          // Small tiles never need the full stream; decoding several is what heats a Pi.
          quality={selectedCameraName === cam.name || (focus && cam.name === largeName) ? quality : 'sd'}
          onToggleQuality={toggleQuality}
          onClose={onClose}
          screensaverLocked={screensaverLocked}
          onToggleScreensaverLock={onToggleScreensaverLock}
        />
      ))}
    </div>
  );
}

/** Columns and rows that hold every camera. The large one takes two of each. */
function wallShape(count: number, focus: boolean): [number, number] {
  if (!focus) {
    const columns = Math.ceil(Math.sqrt(count));
    return [columns, Math.ceil(count / columns)];
  }
  if (count <= 3) return [3, 2];
  const columns = count <= 6 ? 3 : count <= 13 ? 4 : 5;
  return [columns, Math.max(3, Math.ceil((count + 3) / columns))];
}

interface CameraTileProps {
  camera: Camera;
  index: number;
  large: boolean;
  /** Pressing it makes it the large one instead of filling the screen. */
  enlarges: boolean;
  onSelect?: (camera: Camera) => void;
  onDragStart: (index: number) => void;
  onDragEnter: (index: number) => void;
  onDragEnd: () => void;
  fitMode: 'cover' | 'contain';
  disableDrag?: boolean;
  selected?: boolean;
  shouldStream?: boolean;
  snapshotVersion: number;
  quality: StreamQuality;
  onToggleQuality: () => void;
  onClose?: () => void;
  screensaverLocked?: boolean;
  onToggleScreensaverLock?: () => void;
}

function CameraTile({ camera, index, large, enlarges, onSelect, onDragStart, onDragEnter, onDragEnd, fitMode, disableDrag, selected = false, shouldStream = false, snapshotVersion, quality, onToggleQuality, onClose, screensaverLocked = false, onToggleScreensaverLock }: CameraTileProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const controller = useRef<CameraTileStream | null>(null);
  const [stream, setStream] = useState(idleSnapshot);
  const { live: liveReady, connecting, failureMessage: streamError } = stream;
  const fit = fitMode === 'contain' ? 'object-contain' : 'object-cover';
  const candidates = effectiveCandidates(camera.name, camera.streamSources);
  const candidatesKey = JSON.stringify(orderForQuality(candidates, quality));
  const { name, streamUrl } = camera;
  const startDelay = selected ? 0 : index * 300;

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const player = new CameraTileStream({
      cameraName: name,
      candidates: JSON.parse(candidatesKey),
      buildSocketUrl(source, useSelector) {
        const url = new URL(streamUrl || `/api/cameras/${encodeURIComponent(name)}/stream`, location.origin);
        if (url.origin !== location.origin) throw new Error('Unexpected stream origin');
        url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
        url.searchParams.delete('src');
        if (useSelector) url.searchParams.set('src', source);
        return url.toString();
      },
      env: {
        now: Date.now,
        isHidden: () => document.hidden,
        setTimeout: (fn, ms) => window.setTimeout(fn, ms),
        clearTimeout: id => window.clearTimeout(id as number),
        setInterval: (fn, ms) => window.setInterval(fn, ms),
        clearInterval: id => window.clearInterval(id as number),
        openSocket: url => { const socket = new WebSocket(url); socket.binaryType = 'arraybuffer'; return socket as unknown as SocketLike; },
        createMediaSource: () => typeof MediaSource !== 'undefined' ? new MediaSource() as unknown as MediaSourceLike : null,
        createObjectURL: target => URL.createObjectURL(target as unknown as MediaSource),
        revokeObjectURL: url => URL.revokeObjectURL(url),
        isTypeSupported: mime => typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(mime),
      },
      video: {
        attach: url => { video.src = url; },
        detach: () => { video.removeAttribute('src'); video.load(); },
        play: () => { void video.play().catch(() => {}); },
        addEventListener: (type, fn) => video.addEventListener(type, fn),
        removeEventListener: (type, fn) => video.removeEventListener(type, fn),
        hasDecodedFrame: () => video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0,
        isPaused: () => video.paused,
        errorCode: () => video.error?.code ?? null,
        bufferedEnd: () => video.buffered.length ? video.buffered.end(video.buffered.length - 1) : 0,
        currentTime: () => video.currentTime,
        seekTo: time => { video.currentTime = time; },
        setPlaybackRate: rate => { video.playbackRate = rate; },
      },
    });
    controller.current = player;
    const unsubscribe = player.subscribe(() => setStream(player.snapshot()));
    setStream(player.snapshot());
    return () => { unsubscribe(); player.destroy(); controller.current = null; };
  }, [name, streamUrl, candidatesKey]);

  useEffect(() => {
    if (!shouldStream) {
      controller.current?.deactivate();
      return;
    }
    // A wall of cameras starts one after another instead of all at once.
    const timer = window.setTimeout(() => controller.current?.activate(), startDelay);
    return () => window.clearTimeout(timer);
  }, [name, streamUrl, candidatesKey, shouldStream, startDelay]);

  return (
    <div
      draggable={!disableDrag && !selected}
      data-camera-fullscreen={selected || undefined}
      data-large={large || undefined}
      onDragStart={disableDrag || selected ? undefined : () => onDragStart(index)}
      onDragEnter={disableDrag || selected ? undefined : () => onDragEnter(index)}
      onDragEnd={disableDrag || selected ? undefined : onDragEnd}
      onDragOver={disableDrag || selected ? undefined : (e) => e.preventDefault()}
      className={selected ? 'fixed inset-0 z-[60] cursor-default bg-black' : 'camera-tile relative cursor-pointer rounded-card border border-border-subtle bg-panel-raised transition-transform active:scale-[0.98]'}
      style={{ overflow: 'clip' }}
      onClick={selected ? undefined : () => onSelect?.(camera)}
      role={selected ? undefined : 'button'}
      tabIndex={selected ? undefined : 0}
      aria-label={selected ? undefined : `${enlarges ? 'Enlarge' : 'Open'} ${camera.name.replace(/_/g, ' ')}`}
      onKeyDown={selected ? undefined : (event) => {
        if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        onSelect?.(camera);
      }}
    >
      <div className={selected ? 'relative h-full w-full bg-black' : 'camera-picture relative w-full bg-black'}>
        {(!shouldStream || !liveReady) && (
          <img
            src={`${camera.snapshotUrl}?h=${selected ? 1080 : large ? 720 : 360}&t=${snapshotVersion}`}
            alt={camera.name}
            className={`absolute inset-0 h-full w-full ${selected ? 'object-contain' : fit}`}
          />
        )}
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`absolute inset-0 h-full w-full ${selected ? 'object-contain' : fit} ${shouldStream && liveReady ? 'opacity-100' : 'opacity-0'}`}
        />
      </div>

      {selected && onClose && onToggleScreensaverLock && <CameraOverlayControls cameraName={camera.name} quality={hasSubstream(candidates) ? quality : undefined} onToggleQuality={onToggleQuality} screensaverLocked={screensaverLocked} onToggleScreensaverLock={onToggleScreensaverLock} onClose={onClose} />}

      {connecting && shouldStream && selected && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
          <div className="flex items-center gap-2 rounded-full bg-black/65 px-4 py-2 text-sm text-white/85">
            <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 0 1 8-8V0C5.373 0 0 5.373 0 12h4Z" /></svg>
            {stream.reconnecting ? 'Reconnecting live view…' : 'Connecting live view…'}
          </div>
        </div>
      )}

      {streamError && shouldStream && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-3">
          <div className="max-w-lg rounded-card border border-amber-400/30 bg-black/80 px-5 py-4 text-center text-sm text-amber-100 shadow-xl">
            {streamError}
            <button type="button" className="pointer-events-auto ml-2 underline" onClick={e => { e.stopPropagation(); controller.current?.retry(); }}>Retry</button>
          </div>
        </div>
      )}

      {connecting && shouldStream && !selected && (
        <div className="absolute top-2 right-2 bg-black/50 rounded-full p-1.5">
          <svg
            className="animate-spin w-4 h-4 text-white"
            viewBox="0 0 24 24"
            fill="none"
          >
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
        </div>
      )}

      {liveReady && shouldStream && !selected && (
        <div className="absolute top-2 right-2 bg-negative/90 rounded-full px-2 py-0.5 flex items-center gap-1">
          <div className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
          <span className="text-white text-2xs font-bold uppercase">Live</span>
        </div>
      )}

	  {!shouldStream && !selected && (
		<div className="absolute right-2 top-2 rounded-full bg-black/55 px-2 py-0.5 text-2xs font-semibold uppercase text-white/70">Snapshot</div>
	  )}

      {!selected && <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/75 to-transparent p-2">
        <p className={`font-semibold capitalize text-white ${large ? 'px-1.5 pb-1 text-xl' : 'px-1 text-sm'}`}>
          {camera.name.replace(/_/g, ' ')}
        </p>
      </div>}
    </div>
  );
}

function parseCameraOrder(raw?: string): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function parseCameraFitModes(raw: string): Record<string, 'cover' | 'contain'> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(parsed).filter(([, value]) => value === 'cover' || value === 'contain') as Array<[string, 'cover' | 'contain']>
    );
  } catch {
    return {};
  }
}

function sortCameras(cameras: Camera[], order: string[]): Camera[] {
  if (order.length === 0) {
    return [...cameras].sort((a, b) => a.name.localeCompare(b.name));
  }

  const orderMap = new Map(order.map((name, i) => [name, i]));
  return [...cameras].sort((a, b) => {
    const aIdx = orderMap.get(a.name);
    const bIdx = orderMap.get(b.name);
    if (aIdx !== undefined && bIdx !== undefined) return aIdx - bIdx;
    if (aIdx !== undefined) return -1;
    if (bIdx !== undefined) return 1;
    return a.name.localeCompare(b.name);
  });
}