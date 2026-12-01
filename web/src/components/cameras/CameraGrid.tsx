import { useEffect, useState, useCallback, useRef } from 'react';
import { api, type Camera } from '../../api/client';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useQuery, setQueryData, subscribeQueryRefresh } from '../../lib/query';
import { CameraOverlayControls } from './CameraOverlayControls';

interface CameraGridProps {
  onSelect?: (camera: Camera) => void;
  selectedCameraName?: string;
  liveCameraName?: string;
  streamGrid?: boolean;
  onClose?: () => void;
  screensaverLocked?: boolean;
  onToggleScreensaverLock?: () => void;
}

type Settings = Record<string, string>;

const SNAPSHOT_REFRESH_MS = 10_000;
const MAX_PENDING_STREAM_BYTES = 8 * 1024 * 1024;
const STREAM_START_TIMEOUT_MS = 12_000;
const STREAM_RECONNECT_MS = 5_000;
const MSE_CODEC_CANDIDATES = [
  'avc1.640029',
  'avc1.64002A',
  'avc1.640033',
  'hvc1.1.6.L153.B0',
  'mp4a.40.2',
  'mp4a.40.5',
  'opus',
];

function supportedMSECodecs() {
  return MSE_CODEC_CANDIDATES
    .filter((codec) => MediaSource.isTypeSupported(`video/mp4; codecs="${codec}"`))
    .join(',');
}

export function CameraGrid({ onSelect, selectedCameraName, liveCameraName, streamGrid = false, onClose, screensaverLocked = false, onToggleScreensaverLock }: CameraGridProps) {
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [snapshotVersion, setSnapshotVersion] = useState(() => Date.now());
  const dragItem = useRef<number | null>(null);
  const dragOverItem = useRef<number | null>(null);
  const isMobile = useIsMobile();
  const { data: settings } = useQuery<Settings>(
    '/api/settings',
    () => api.get<Settings>('/api/settings'),
    { staleTime: 30_000 },
  );
  const cameraOrder = parseCameraOrder(settings?.camera_order);
  const cameraFitModes = parseCameraFitModes(settings?.camera_fit_modes || '');

  const load = useCallback(() => {
    api.get<{ available: boolean }>('/api/cameras/status')
      .then((status) => {
        setAvailable(status.available);
        if (status.available) {
          return api.get<Camera[]>('/api/cameras').then(setCameras);
        }
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(() => {
    load();
    return subscribeQueryRefresh(load);
  }, [load]);

  useEffect(() => {
    if (selectedCameraName) return;
    const timer = window.setInterval(() => setSnapshotVersion(Date.now()), SNAPSHOT_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [selectedCameraName]);

  const sortedCameras = sortCameras(cameras, cameraOrder);

  const saveOrder = (order: string[]) => {
    if (settings) {
      setQueryData('/api/settings', { ...settings, camera_order: JSON.stringify(order) });
    }
    api.put('/api/settings', { camera_order: JSON.stringify(order) }).catch(() => {});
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
        <p className="text-accent-red text-lg mb-2">Camera Error</p>
        <p className="text-text-dim text-sm">{error}</p>
        <button onClick={load} className="mt-4 text-primary-light text-sm font-medium">
          Retry
        </button>
      </div>
    );
  }

  if (available === false) {
    return (
      <div className="text-center py-12">
        <p className="text-text-dim text-2xl mb-2">Frigate not reachable</p>
        <p className="text-text-dim text-sm">Check URL and credentials in Settings</p>
        <button onClick={load} className="mt-4 text-primary-light text-sm font-medium">
          Retry
        </button>
      </div>
    );
  }

  if (available === null) {
    return (
      <div className="text-center py-12">
        <p className="text-text-dim">Checking cameras...</p>
      </div>
    );
  }

  if (sortedCameras.length === 0) {
    return (
      <div className="text-center py-12">
        <p className="text-text-dim">No cameras found in Frigate</p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))] gap-[var(--card-gap)] min-[1600px]:grid-cols-[repeat(auto-fit,minmax(min(100%,360px),1fr))]">
      {sortedCameras.map((cam, index) => (
        <CameraTile
          key={cam.name}
          camera={cam}
          index={index}
          onSelect={onSelect}
          onDragStart={handleDragStart}
          onDragEnter={handleDragEnter}
          onDragEnd={handleDragEnd}
          fitMode={cameraFitModes[cam.name] || 'cover'}
          disableDrag={isMobile}
          selected={selectedCameraName === cam.name}
          shouldStream={streamGrid || liveCameraName === cam.name}
          snapshotVersion={snapshotVersion}
          onClose={onClose}
          screensaverLocked={screensaverLocked}
          onToggleScreensaverLock={onToggleScreensaverLock}
        />
      ))}
    </div>
  );
}

interface CameraTileProps {
  camera: Camera;
  index: number;
  onSelect?: (camera: Camera) => void;
  onDragStart: (index: number) => void;
  onDragEnter: (index: number) => void;
  onDragEnd: () => void;
  fitMode: 'cover' | 'contain';
  disableDrag?: boolean;
  selected?: boolean;
  shouldStream?: boolean;
  snapshotVersion: number;
  onClose?: () => void;
  screensaverLocked?: boolean;
  onToggleScreensaverLock?: () => void;
}

function CameraTile({ camera, index, onSelect, onDragStart, onDragEnter, onDragEnd, fitMode, disableDrag, selected = false, shouldStream = false, snapshotVersion, onClose, screensaverLocked = false, onToggleScreensaverLock }: CameraTileProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [liveReady, setLiveReady] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [streamAttempt, setStreamAttempt] = useState(0);
  const [streamError, setStreamError] = useState<string | null>(null);
  const fit = fitMode === 'contain' ? 'object-contain' : 'object-cover';

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    if (!shouldStream) {
      video.removeAttribute('src');
      video.load();
      return;
    }

    setLiveReady(false);
    setConnecting(true);
    setStreamError(null);

    const ms = new MediaSource();
    const objectURL = URL.createObjectURL(ms);
    video.src = objectURL;

    let ws: WebSocket | null = null;
    let sb: SourceBuffer | null = null;
    const queue: ArrayBuffer[] = [];
    let queuedBytes = 0;
    let cancelled = false;
    let playInterval: ReturnType<typeof setInterval> | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let startupTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectScheduled = false;

    function reconnect(message?: string, retry = true) {
      if (cancelled || reconnectScheduled) return;
      reconnectScheduled = true;
      setLiveReady(false);
      setConnecting(retry);
      setStreamError(message ?? null);
      if (playInterval) { clearInterval(playInterval); playInterval = null; }
      if (startupTimer) { clearTimeout(startupTimer); startupTimer = null; }
      ws?.close();
      ws = null;
      if (ms.readyState === 'open') {
        try { ms.endOfStream(); } catch { /* ignore */ }
      }
      if (retry) {
        reconnectTimer = setTimeout(() => setStreamAttempt((attempt) => attempt + 1), STREAM_RECONNECT_MS);
      }
    }

    function flushQueue() {
      if (!sb || sb.updating) return;
      try {
        const buffered = sb.buffered;
        if (buffered.length > 0) {
          const start = buffered.start(0);
          const end = buffered.end(buffered.length - 1);
          if (end - start > 12) {
            sb.remove(start, Math.max(start, end - 6));
            return;
          }
        }
      } catch { /* continue appending */ }
      if (queue.length === 0) return;
      const chunk = queue.shift()!;
      queuedBytes -= chunk.byteLength;
      try {
        sb.appendBuffer(chunk);
      } catch {
        reconnect('Live stream buffer failed. Reconnecting…');
      }
    }

    function onSourceOpen() {
      if (cancelled) return;

      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${location.host}/api/cameras/${camera.name}/stream`);
      ws.binaryType = 'arraybuffer';
      startupTimer = setTimeout(() => reconnect('Camera took too long to start. Reconnecting…'), STREAM_START_TIMEOUT_MS);

      ws.onopen = () => {
        ws!.send(JSON.stringify({ type: 'mse', value: supportedMSECodecs() }));
      };

      ws.onmessage = (ev) => {
        if (typeof ev.data === 'string') {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'mse' && msg.value && !sb) {
            const hasVideo = /codecs="[^"]*(?:avc1|hvc1)/i.test(msg.value);
            if (!hasVideo || !MediaSource.isTypeSupported(msg.value)) {
              reconnect('This camera is HEVC-only. Configure an H.264 stream in Frigate for live view on this display.', false);
              return;
            }
            try {
              sb = ms.addSourceBuffer(msg.value);
              sb.mode = 'segments';
              sb.addEventListener('updateend', flushQueue);
              sb.addEventListener('error', () => reconnect('Video decoder error. Reconnecting…'));
            } catch {
              reconnect('This camera codec is not supported by Chromium on this display.', false);
            }
          }
        } else if (ev.data instanceof ArrayBuffer && sb) {
          if (startupTimer) { clearTimeout(startupTimer); startupTimer = null; }
          if (queuedBytes + ev.data.byteLength > MAX_PENDING_STREAM_BYTES) {
            reconnect('Camera data fell behind. Reconnecting…');
            return;
          }
          queue.push(ev.data);
          queuedBytes += ev.data.byteLength;
          flushQueue();
        }
      };

      ws.onerror = () => reconnect();
      ws.onclose = () => reconnect();

      playInterval = setInterval(() => {
        if (!video) return;
        if (video.paused && video.readyState >= 2) {
          video.play().catch(() => {});
        }
        if (video.readyState >= 2) {
          setLiveReady(true);
          setConnecting(false);
        }
        if (video.buffered.length > 0) {
          const end = video.buffered.end(video.buffered.length - 1);
          const lag = end - video.currentTime;
          if (lag > 3) video.currentTime = end - 0.5;
          video.playbackRate = lag > 1.5 ? 1.05 : 1;
        }
      }, 500);
    }

    ms.addEventListener('sourceopen', onSourceOpen);

    return () => {
      cancelled = true;
      ms.removeEventListener('sourceopen', onSourceOpen);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (startupTimer) clearTimeout(startupTimer);
      if (playInterval) clearInterval(playInterval);
      ws?.close();
      if (ms.readyState === 'open') {
        try { ms.endOfStream(); } catch { /* ignore */ }
      }
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(objectURL);
    };
  }, [camera.name, shouldStream, streamAttempt]);

  return (
    <div
      draggable={!disableDrag && !selected}
      onDragStart={disableDrag || selected ? undefined : () => onDragStart(index)}
      onDragEnter={disableDrag || selected ? undefined : () => onDragEnter(index)}
      onDragEnd={disableDrag || selected ? undefined : onDragEnd}
      onDragOver={disableDrag || selected ? undefined : (e) => e.preventDefault()}
      className={selected ? 'fixed inset-0 z-[60] cursor-default bg-black' : 'relative cursor-pointer rounded-card border border-border-subtle bg-panel-raised transition-transform active:scale-[0.98]'}
      style={{ overflow: 'clip' }}
      onClick={selected ? undefined : () => onSelect?.(camera)}
    >
      <div className={selected ? 'relative h-full w-full bg-black' : 'relative aspect-video w-full bg-black'}>
        {(!shouldStream || !liveReady) && (
          <img
            src={`${camera.snapshotUrl}?h=${selected ? 1080 : 360}&t=${snapshotVersion}`}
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

      {selected && onClose && onToggleScreensaverLock && <CameraOverlayControls cameraName={camera.name} screensaverLocked={screensaverLocked} onToggleScreensaverLock={onToggleScreensaverLock} onClose={onClose} />}

      {connecting && shouldStream && selected && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
          <div className="flex items-center gap-2 rounded-full bg-black/65 px-4 py-2 text-sm text-white/85 backdrop-blur-sm">
            <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 0 1 8-8V0C5.373 0 0 5.373 0 12h4Z" /></svg>
            Connecting live view…
          </div>
        </div>
      )}

      {streamError && selected && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-6">
          <div className="max-w-lg rounded-card border border-amber-400/30 bg-black/80 px-5 py-4 text-center text-sm text-amber-100 shadow-xl backdrop-blur-sm">
            {streamError}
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
        <div className="absolute top-2 right-2 bg-accent-red/90 rounded-full px-2 py-0.5 flex items-center gap-1">
          <div className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
          <span className="text-white text-[10px] font-bold uppercase">Live</span>
        </div>
      )}

	  {!shouldStream && !selected && (
		<div className="absolute right-2 top-2 rounded-full bg-black/55 px-2 py-0.5 text-[10px] font-semibold uppercase text-white/70">Snapshot</div>
	  )}

      {!selected && <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/75 to-transparent p-2">
        <p className="text-white font-medium text-xs capitalize">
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
