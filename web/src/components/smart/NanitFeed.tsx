import { useEffect, useRef, useState } from 'react';
import { feedAddress } from './feed';

const SNAPSHOT_MS = 2_000;
const RETRY_MS = 8_000;
const GIVE_UP_MS = 30_000;

/** Its video takes a while to start, so pictures show what is going on until it plays. */
export function NanitFeed({ id, title }: { id: string; title: string }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [picture, setPicture] = useState('');
  const [gone, setGone] = useState(false);
  const [visible, setVisible] = useState(() => !document.hidden);

  useEffect(() => {
    const change = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', change);
    return () => document.removeEventListener('visibilitychange', change);
  }, []);

  useEffect(() => {
    if (playing || !visible) return;
    let timer = 0;
    let stopped = false;
    const next = () => {
      const image = new Image();
      const again = (ok: boolean) => {
        if (stopped) return;
        setGone(!ok);
        if (ok) setPicture(image.src);
        timer = window.setTimeout(next, SNAPSHOT_MS);
      };
      image.onload = () => again(true);
      image.onerror = () => again(false);
      image.src = feedAddress(id) + '&stream=0&t=' + Date.now();
    };
    next();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [id, playing, visible]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !visible) return;
    let hls: import('hls.js').default | undefined;
    let timer = 0;
    let stopped = false;
    const source = feedAddress(id) + '&hls=playlist.m3u8';
    const close = () => {
      window.clearTimeout(timer);
      hls?.destroy();
      hls = undefined;
      if (video.hasAttribute('src')) {
        video.removeAttribute('src');
        video.load();
      }
    };
    const retry = () => {
      if (stopped) return;
      close();
      setPlaying(false);
      timer = window.setTimeout(start, RETRY_MS);
    };
    const started = () => {
      window.clearTimeout(timer);
      setPlaying(true);
    };
    function start() {
      timer = window.setTimeout(retry, GIVE_UP_MS);
      if (video!.canPlayType('application/vnd.apple.mpegurl')) {
        video!.src = source;
        return;
      }
      import('hls.js')
        .then(({ default: Hls }) => {
          if (stopped || !Hls.isSupported()) return;
          const policy = Hls.DefaultConfig.manifestLoadPolicy.default;
          hls = new Hls({ manifestLoadPolicy: { default: { ...policy, maxTimeToFirstByteMs: 22_000, maxLoadTimeMs: 24_000 } } });
          hls.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) retry(); });
          hls.loadSource(source);
          hls.attachMedia(video!);
        })
        .catch(retry);
    }
    video.addEventListener('playing', started);
    video.addEventListener('error', retry);
    start();
    return () => {
      stopped = true;
      video.removeEventListener('playing', started);
      video.removeEventListener('error', retry);
      close();
      setPlaying(false);
    };
  }, [id, visible]);

  return (
    <div className="smart-feed">
      <div className="nanit-screen">
        <video ref={videoRef} aria-label={title} autoPlay muted playsInline controls={playing} />
        {!playing && picture && <img src={picture} alt={title} />}
      </div>
      <footer>
        <span role="status">{playing ? 'Live video' : gone ? 'The camera is not answering. Trying again…' : picture ? 'Live pictures. The video is starting…' : 'Connecting…'}</span>
      </footer>
    </div>
  );
}
