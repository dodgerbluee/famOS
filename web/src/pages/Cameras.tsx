import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { Camera } from '../api/client';
import { CameraGrid } from '../components/cameras/CameraGrid';
import { EventTimeline } from '../components/cameras/EventTimeline';
import { useIdle, useScreensaverBlock } from '../contexts/IdleContext';

export function Cameras() {
  const [selectedCamera, setSelectedCamera] = useState<Camera | null>(null);
  const [view, setView] = useState<'grid' | 'timeline'>('grid');
  const [screensaverLocked, setScreensaverLocked] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const isIdle = useIdle();
  useScreensaverBlock(Boolean(selectedCamera) && screensaverLocked);

  const closeCamera = () => {
    setSelectedCamera(null);
    setScreensaverLocked(false);
  };

  const selectCamera = (camera: Camera) => {
    setSelectedCamera(camera);
  };

  // An alert opens one camera through the address, which then goes back to normal.
  const requested = searchParams.get('camera');
  const [opened, setOpened] = useState<string | null>(null);
  if (requested !== opened) {
    setOpened(requested);
    if (requested) {
      setView('grid');
      setSelectedCamera({
        name: requested,
        snapshotUrl: `/api/cameras/${requested}/snapshot`,
        streamUrl: `/api/cameras/${requested}/stream`,
      });
    }
  }
  useEffect(() => {
    if (!requested) return;
    setSearchParams((params) => {
      const next = new URLSearchParams(params);
      next.delete('camera');
      return next;
    }, { replace: true });
  }, [requested, setSearchParams]);

  return (
    <div className="space-y-4 p-[var(--page-gutter)]">
      <div className="horizon-page-header flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-2xl font-bold text-ink">Cameras</h1>
        <div className="flex items-center gap-3">
          <a
            href="/api/cameras/frigate/open"
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-[44px] items-center rounded-xl bg-panel-raised px-4 py-2 text-sm font-medium text-ink"
          >
            Open Frigate
          </a>
          <div className="flex bg-panel-raised rounded-xl overflow-hidden">
            <button
              onClick={() => setView('grid')}
              className={`px-4 py-2 text-sm font-medium min-h-[44px] transition-colors ${
                view === 'grid' ? 'bg-brand-strong text-white' : 'text-ink-muted'
              }`}
            >
              Live
            </button>
            <button
              onClick={() => setView('timeline')}
              className={`px-4 py-2 text-sm font-medium min-h-[44px] transition-colors ${
                view === 'timeline' ? 'bg-brand-strong text-white' : 'text-ink-muted'
              }`}
            >
              Events
            </button>
          </div>
        </div>
      </div>

      {view === 'grid' ? (
          <CameraGrid
            onSelect={selectCamera}
            selectedCameraName={selectedCamera?.name}
            liveCameraName={isIdle ? undefined : selectedCamera?.name}
            streamGrid={!isIdle && !selectedCamera}
            onClose={closeCamera}
            screensaverLocked={screensaverLocked}
            onToggleScreensaverLock={() => setScreensaverLocked((locked) => !locked)}
          />
        ) : (
          <div className="bg-panel rounded-2xl p-4">
            <h2 className="text-lg font-semibold text-ink mb-3">Recent Events</h2>
            <EventTimeline limit={30} />
          </div>
        )}
    </div>
  );
}
