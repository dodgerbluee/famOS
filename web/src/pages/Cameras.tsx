import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { Camera, CameraEvent } from '../api/client';
import { CameraCode } from '../components/cameras/CameraCode';
import { CameraGrid } from '../components/cameras/CameraGrid';
import { EventTimeline } from '../components/cameras/EventTimeline';
import { EventViewer } from '../components/cameras/EventViewer';
import { Dialog } from '../components/ui/Dialog';
import { Segmented } from '../components/ui/Segmented';
import { useOpenedCamera } from '../hooks/useCameraCodes';
import { useIsMobile } from '../hooks/useIsMobile';
import { useIdle, useScreensaverBlock } from '../contexts/IdleContext';

export function Cameras() {
  const [selectedCamera, setSelectedCamera] = useState<Camera | null>(null);
  const [view, setView] = useState<'grid' | 'timeline'>('grid');
  const narrow = useIsMobile();
  const [event, setEvent] = useState<CameraEvent | null>(null);
  const [screensaverLocked, setScreensaverLocked] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const isIdle = useIdle();
  useScreensaverBlock(Boolean(selectedCamera) && screensaverLocked);

  const closeCamera = useCallback(() => {
    setSelectedCamera(null);
    setScreensaverLocked(false);
  }, []);
  const { codes, asks, ready, open } = useOpenedCamera(selectedCamera?.name, closeCamera);
  const shown = ready ? selectedCamera?.name : undefined;
  // The screensaver covers the camera, so it asks again after that.
  if (isIdle && selectedCamera && codes?.includes(selectedCamera.name)) closeCamera();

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
      setSelectedCamera(cameraNamed(requested));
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
    <div className="cameras-page">
      <header className="horizon-page-header flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-ink">Cameras</h1>
        <div className="flex flex-wrap items-center gap-2">
          <a href="/api/cameras/frigate/open" target="_blank" rel="noreferrer" className="hz-button">Open Frigate</a>
          {narrow && <Segmented<'grid' | 'timeline'> label="What to show" name="camera-view" options={[['grid', 'Live'], ['timeline', 'Events']]} value={view} onChange={setView} />}
        </div>
      </header>

      <div className="cameras-body">
        {(!narrow || view === 'grid') && (
          <CameraGrid
            onSelect={selectCamera}
            codes={codes}
            selectedCameraName={shown}
            liveCameraName={isIdle ? undefined : shown}
            streamGrid={!isIdle && !shown}
            onClose={closeCamera}
            screensaverLocked={screensaverLocked}
            onToggleScreensaverLock={() => setScreensaverLocked((locked) => !locked)}
          />
        )}
        {(!narrow || view === 'timeline') && (
          <section aria-labelledby="camera-events" className="camera-events-panel">
            <h2 id="camera-events" className="text-lg font-semibold text-ink">Recent events</h2>
            <EventTimeline limit={30} onSelect={setEvent} />
          </section>
        )}
      </div>
      {asks && selectedCamera && (
        <Dialog title={selectedCamera.name.replace(/_/g, ' ')} description="Enter the code to watch live." size="small" className="camera-code-dialog" onClose={closeCamera}>
          <CameraCode key={selectedCamera.name} camera={selectedCamera.name} onOpen={open} />
        </Dialog>
      )}
      {event && <EventViewer key={event.id} event={event} onClose={() => setEvent(null)} onLive={() => { setView('grid'); setSelectedCamera(cameraNamed(event.camera)); setEvent(null); }} />}
    </div>
  );
}

function cameraNamed(name: string): Camera {
  const path = `/api/cameras/${encodeURIComponent(name)}`;
  return { name, snapshotUrl: `${path}/snapshot`, streamUrl: `${path}/stream` };
}
