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

  useEffect(() => {
    const cameraName = searchParams.get('camera');
    if (!cameraName) {
      return;
    }

    setView('grid');
    setSelectedCamera({
      name: cameraName,
      snapshotUrl: `/api/cameras/${cameraName}/snapshot`,
      streamUrl: `/api/cameras/${cameraName}/stream`,
    });
    setSearchParams((params) => {
      const next = new URLSearchParams(params);
      next.delete('camera');
      return next;
    }, { replace: true });
  }, [searchParams, setSearchParams]);

  return (
    <div className="space-y-4 p-[var(--page-gutter)]">
      <div className="horizon-page-header flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-2xl font-bold text-text-bright">Cameras</h1>
        <div className="flex items-center gap-3">
          <a
            href="/api/cameras/frigate/open"
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-[44px] items-center rounded-xl bg-surface-light px-4 py-2 text-sm font-medium text-text-bright"
          >
            Open Frigate
          </a>
          <div className="flex bg-surface-light rounded-xl overflow-hidden">
            <button
              onClick={() => setView('grid')}
              className={`px-4 py-2 text-sm font-medium min-h-[44px] transition-colors ${
                view === 'grid' ? 'bg-primary text-white' : 'text-text-dim'
              }`}
            >
              Live
            </button>
            <button
              onClick={() => setView('timeline')}
              className={`px-4 py-2 text-sm font-medium min-h-[44px] transition-colors ${
                view === 'timeline' ? 'bg-primary text-white' : 'text-text-dim'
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
          <div className="bg-surface rounded-2xl p-4">
            <h2 className="text-lg font-semibold text-text-bright mb-3">Recent Events</h2>
            <EventTimeline limit={30} />
          </div>
        )}
    </div>
  );
}
