import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { Camera } from '../api/client';
import { CameraGrid, type CameraLayout } from '../components/cameras/CameraGrid';
import { EventTimeline } from '../components/cameras/EventTimeline';
import { Segmented } from '../components/ui/Segmented';
import { useIsMobile } from '../hooks/useIsMobile';
import { useIdle, useScreensaverBlock } from '../contexts/IdleContext';

const LAYOUT_KEY = 'horizon.cameras.layout';

export function Cameras() {
  const [selectedCamera, setSelectedCamera] = useState<Camera | null>(null);
  const [view, setView] = useState<'grid' | 'timeline'>('grid');
  const narrow = useIsMobile();
  const [layout, setLayout] = useState<CameraLayout>(() => (localStorage.getItem(LAYOUT_KEY) === 'even' ? 'even' : 'focus'));
  const [large, setLarge] = useState<string | null>(null);
  const [screensaverLocked, setScreensaverLocked] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const isIdle = useIdle();
  useScreensaverBlock(Boolean(selectedCamera) && screensaverLocked);

  const changeLayout = (next: CameraLayout) => {
    setLayout(next);
    localStorage.setItem(LAYOUT_KEY, next);
  };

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

  const showEvent = (camera: string) => {
    if (layout === 'focus' && !narrow) setLarge(camera);
    else setSelectedCamera(cameraNamed(camera));
  };

  return (
    <div className="cameras-page">
      <header className="horizon-page-header flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-ink">Cameras</h1>
        <div className="flex flex-wrap items-center gap-2">
          <a href="/api/cameras/frigate/open" target="_blank" rel="noreferrer" className="hz-button">Open Frigate</a>
          {!narrow && <Segmented<CameraLayout> label="Size of the cameras" name="camera-layout" options={[['focus', 'One big'], ['even', 'All equal']]} value={layout} onChange={changeLayout} />}
          {narrow && <Segmented<'grid' | 'timeline'> label="What to show" name="camera-view" options={[['grid', 'Live'], ['timeline', 'Events']]} value={view} onChange={setView} />}
        </div>
      </header>

      <div className="cameras-body">
        {(!narrow || view === 'grid') && (
          <CameraGrid
            onSelect={selectCamera}
            selectedCameraName={selectedCamera?.name}
            liveCameraName={isIdle ? undefined : selectedCamera?.name}
            streamGrid={!isIdle && !selectedCamera}
            layout={layout}
            large={large}
            onEnlarge={setLarge}
            onClose={closeCamera}
            screensaverLocked={screensaverLocked}
            onToggleScreensaverLock={() => setScreensaverLocked((locked) => !locked)}
          />
        )}
        {(!narrow || view === 'timeline') && (
          <section aria-labelledby="camera-events" className="camera-events-panel">
            <h2 id="camera-events" className="text-lg font-semibold text-ink">Recent events</h2>
            <EventTimeline limit={30} onSelect={(camera) => { setView('grid'); showEvent(camera); }} />
          </section>
        )}
      </div>
    </div>
  );
}

function cameraNamed(name: string): Camera {
  const path = `/api/cameras/${encodeURIComponent(name)}`;
  return { name, snapshotUrl: `${path}/snapshot`, streamUrl: `${path}/stream` };
}
