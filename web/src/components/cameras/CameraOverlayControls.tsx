import { useEffect, useState } from 'react';
import { useCameraIntercom } from '../../hooks/useCameraIntercom';
import type { StreamQuality } from './cameraTileStream';

const HIDE_CONTROLS_MS = 4_000;

interface CameraOverlayControlsProps {
  cameraName: string;
  screensaverLocked: boolean;
  /** Omitted when the camera has no lighter stream to switch to. */
  quality?: StreamQuality;
  onToggleQuality: () => void;
  onToggleScreensaverLock: () => void;
  onClose: () => void;
}

function LockIcon({ locked }: { locked: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-6 w-6">
      {locked ? <rect x="5" y="10" width="14" height="11" rx="2" /> : <path d="M7 10V7a5 5 0 0 1 9.5-2" />}
      {!locked && <rect x="5" y="10" width="14" height="11" rx="2" />}
      {locked && <path d="M8 10V7a4 4 0 0 1 8 0v3" />}
      <path d="M12 14v3" />
    </svg>
  );
}

function ListenIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-6 w-6"><path d="M11 5 6 9H3v6h3l5 4V5Z" strokeLinecap="round" strokeLinejoin="round" /><path d="M16 8a5 5 0 0 1 0 8M19 5a9 9 0 0 1 0 14" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function TalkIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-6 w-6"><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v4M8 22h8" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

export function CameraOverlayControls({ cameraName, screensaverLocked, quality, onToggleQuality, onToggleScreensaverLock, onClose }: CameraOverlayControlsProps) {
  const { listening, toggleListening, talking, startTalking, stopTalking, error } = useCameraIntercom(cameraName);
  const [visible, setVisible] = useState(true);
  const keepVisible = talking || Boolean(error);

  // Anything drawn over the video is recomposited with every frame, so the
  // controls leave the screen entirely while nobody is using them.
  useEffect(() => {
    let timer: number | undefined;
    const show = () => {
      setVisible(true);
      window.clearTimeout(timer);
      if (!keepVisible) timer = window.setTimeout(() => setVisible(false), HIDE_CONTROLS_MS);
    };
    // Touch reveals on click, the last event of a tap, so the tap that brings
    // the controls back cannot also press one of them.
    const onMove = (event: PointerEvent) => { if (event.pointerType === 'mouse') show(); };
    show();
    window.addEventListener('click', show);
    window.addEventListener('keydown', show);
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('click', show);
      window.removeEventListener('keydown', show);
      window.removeEventListener('pointermove', onMove);
    };
  }, [keepVisible]);

  return (
    <>
    {screensaverLocked && !visible && (
      <div role="img" aria-label="Camera locked on screen" className="pointer-events-none absolute right-4 top-4 z-20 flex size-12 items-center justify-center rounded-full bg-amber-400 text-black">
        <LockIcon locked />
      </div>
    )}
    <div className={`pointer-events-none absolute inset-x-0 top-0 z-20 bg-gradient-to-b from-black/85 via-black/45 to-transparent p-4 pb-12 transition-[opacity,visibility] duration-300 ${visible ? 'visible opacity-100' : 'invisible opacity-0'}`}>
      <div className="pointer-events-auto flex items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold capitalize text-white">{cameraName.replace(/_/g, ' ')}</h2>
          {screensaverLocked && <p className="mt-0.5 text-xs font-medium text-amber-300">Screensaver locked</p>}
        </div>
        <div className="flex items-center gap-1.5">
          {quality && <button onClick={onToggleQuality} aria-label={quality === 'sd' ? 'Switch to HD video' : 'Switch to SD video'} title={quality === 'sd' ? 'SD: lighter on this device' : 'HD: full resolution'} className="flex min-h-12 min-w-12 items-center justify-center rounded-full bg-black/40 text-sm font-bold text-white/75 hover:bg-white/15 hover:text-white">{quality.toUpperCase()}</button>}
          <button onClick={onToggleScreensaverLock} aria-pressed={screensaverLocked} aria-label={screensaverLocked ? 'Allow screensaver' : 'Lock camera on screen'} title={screensaverLocked ? 'Allow screensaver' : 'Keep camera on screen'} className={`flex min-h-12 min-w-12 items-center justify-center rounded-full transition-colors ${screensaverLocked ? 'bg-amber-400 text-black' : 'bg-black/40 text-white/75 hover:bg-white/15 hover:text-white'}`}>
            <LockIcon locked={screensaverLocked} />
          </button>
          <button onClick={toggleListening} aria-pressed={listening} aria-label="Listen" className={`flex min-h-12 min-w-12 items-center justify-center rounded-full transition-colors ${listening ? 'bg-blue-500 text-white' : 'bg-black/40 text-white/75 hover:bg-white/15'}`}><ListenIcon /></button>
          <button onMouseDown={startTalking} onMouseUp={stopTalking} onMouseLeave={stopTalking} onTouchStart={(event) => { event.preventDefault(); startTalking(); }} onTouchEnd={(event) => { event.preventDefault(); stopTalking(); }} aria-pressed={talking} aria-label="Talk" className={`flex min-h-12 min-w-12 touch-none select-none items-center justify-center rounded-full transition-colors ${talking ? 'bg-red-500 text-white' : 'bg-black/40 text-white/75 hover:bg-white/15'}`}><TalkIcon /></button>
          <button onClick={onClose} aria-label="Close camera" className="flex min-h-12 min-w-12 items-center justify-center rounded-full bg-black/40 text-3xl text-white/75 hover:bg-white/15 hover:text-white">&times;</button>
        </div>
      </div>
      {error && <p className="pointer-events-auto mt-2 text-right text-sm text-red-400">{error}</p>}
    </div>
    </>
  );
}
