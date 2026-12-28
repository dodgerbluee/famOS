import assert from 'node:assert/strict';
import test from 'node:test';
import { CameraTileStream, effectiveCandidates, hasSubstream, orderForQuality, STARTUP_DEADLINE_MS, RECONNECT_DELAY_MS, MAX_RECONNECT_DELAY_MS, STABLE_PLAYBACK_MS, FROZEN_PICTURE_MS } from '../src/components/cameras/cameraTileStream.ts';

const AVC='video/mp4; codecs="avc1.640029"';
const HEVC='video/mp4; codecs="hvc1.1.6.L153.B0"';
const AUDIO='video/mp4; codecs="mp4a.40.2"';
function fixture(sources=['cam','cam_sub','cam_other']) {
  let time=0, ordinal=0, decoded=false, paused=true, error=null, position=0, hidden=false;
  const intervals=new Map(), timers=new Map(), sockets=[], media=[], revoked=[];
  class Buffer extends EventTarget {
    updating=false;
    buffered={length:0,start:()=>0,end:()=>0};
    mode='';
    appendBuffer() {}
    abort() {}
    remove() {}
  }
  class Source extends EventTarget {
    readyState='open';
    addSourceBuffer() { return new Buffer(); }
    endOfStream() { this.readyState='ended'; }
  }
  const v=new EventTarget();
  const env={
    now:()=>time, isHidden:()=>hidden,
    setTimeout(fn,delay) { const id=++ordinal; timers.set(id,{fn,at:time+delay}); return id; },
    clearTimeout(id) { timers.delete(id); },
    setInterval(fn) { const id=++ordinal; intervals.set(id,fn); return id; },
    clearInterval(id) { intervals.delete(id); },
    openSocket(url) { const s={url,closed:false,send(){},close(){this.closed=true;}}; sockets.push(s); return s; },
    createMediaSource() {const m=new Source(); media.push(m); return m;},
    createObjectURL:()=>`object:${media.length}`,
    revokeObjectURL:u=>revoked.push(u),
    isTypeSupported:m=>!m.includes('hvc1'),
  };
  const video={
    attach(){decoded=false;paused=true;error=null;}, detach(){decoded=false;paused=true;error=null;}, play(){},
    addEventListener:(...args)=>v.addEventListener(...args),removeEventListener:(...args)=>v.removeEventListener(...args),
    hasDecodedFrame:()=>decoded, isPaused:()=>paused,errorCode:()=>error,
    bufferedEnd:()=>0,currentTime:()=>position,seekTo(){},setPlaybackRate(){},
  };
  const player=new CameraTileStream({cameraName:'cam',candidates:sources,buildSocketUrl:(s,sel)=>sel?s:'primary',env,video});
  const advance=ms=>{ const end=time+ms; while(true) { const next=[...timers].sort((a,b)=>a[1].at-b[1].at)[0]; if (!next || next[1].at>end) break; timers.delete(next[0]); time=next[1].at; next[1].fn(); } time=end; };
  function negotiate(mime=AVC) { const m=media.at(-1); m.dispatchEvent(new Event('sourceopen')); const s=sockets.at(-1); s.onopen?.(); s.onmessage?.({data:JSON.stringify({type:'mse',value:mime})}); return s; }
  function play() { decoded=true; paused=false; v.dispatchEvent(new Event('playing')); }
  function decodeError() { error=3; v.dispatchEvent(new Event('error')); }
  function watch(ms,{moving=true}={}) { for(let t=0;t<ms;t+=500) { advance(500); if(moving) position+=0.5; for(const fn of [...intervals.values()]) fn(); } }
  return {watch,setHidden(v){hidden=v;},player,sockets,media,revoked,timers,advance,negotiate,play,decodeError};
}

test('compatible main does not switch; another tile falls back from HEVC independently',()=>{
 const a=fixture(), b=fixture(); a.player.activate(); b.player.activate();
 a.negotiate(); a.play(); b.negotiate(HEVC); b.negotiate(); b.play();
 assert.equal(a.player.snapshot().activeSource,'cam'); assert.equal(a.player.snapshot().phase,'live');
 assert.deepEqual(a.sockets.map(s=>s.url),['primary']);
 assert.equal(b.player.snapshot().activeSource,'cam_sub'); assert.equal(b.player.snapshot().phase,'live');
 assert.deepEqual(b.sockets.map(s=>s.url),['primary','cam_sub']); assert.equal(b.sockets[0].closed,true);
 a.player.destroy(); b.player.destroy(); assert.equal(b.sockets[1].closed,true); assert.equal(b.timers.size,0); assert.equal(b.revoked.length,2);
});

test('startup without sourceopen times out; decode failure advances; resuming played source remains pinned',()=>{
 const f=fixture(); f.player.activate(); f.advance(STARTUP_DEADLINE_MS);
 f.negotiate(); f.decodeError(); f.negotiate(); f.play();
 assert.equal(f.player.snapshot().activeSource,'cam_other'); f.player.deactivate(); f.player.activate();
 assert.equal(f.negotiate().url,'cam_other'); f.play(); assert.equal(f.player.snapshot().reconnectsSpent,0); f.player.destroy();
});

test('missing alternates never fabricate a substream and audio-only errors are accurate',()=>{
 assert.deepEqual(effectiveCandidates('cam',undefined),['cam']);
 const f=fixture(['cam']); f.player.activate(); f.negotiate(AUDIO); assert.equal(f.player.snapshot().phase,'failed');
 assert.match(f.player.snapshot().failureMessage,/no playable video/); assert.doesNotMatch(f.player.snapshot().failureMessage,/HEVC/i);
 assert.equal(f.sockets.length,1); assert.equal(f.timers.size,0); f.player.destroy();
});

test('reconnects keep the played source and never run out, backing off to a cap',()=>{
 const f=fixture(); f.player.activate(); f.negotiate(HEVC); f.negotiate(); f.play();
 for(let i=0;i<8;i++){
  const count=f.sockets.length, delay=Math.min(RECONNECT_DELAY_MS*2**i,MAX_RECONNECT_DELAY_MS);
  const socket=f.sockets.at(-1), close=socket.onclose; socket.onerror(); close?.();
  assert.equal(f.player.snapshot().reconnecting,true);
  f.advance(delay-1); assert.equal(f.media.length,count); f.advance(1); assert.equal(f.media.length,count+1);
  assert.equal(f.negotiate().url,'cam_sub'); f.play(); assert.equal(f.player.snapshot().phase,'live');
 }
 f.player.retry(); assert.equal(f.negotiate().url,'primary'); assert.equal(f.player.snapshot().reconnectsSpent,0); f.player.destroy(); assert.equal(f.timers.size,0);
});

test('stable playback resets the reconnect delay',()=>{
 const f=fixture(['cam']); f.player.activate(); f.negotiate(); f.play();
 f.sockets.at(-1).onclose(); f.advance(RECONNECT_DELAY_MS); f.negotiate(); f.play();
 f.watch(STABLE_PLAYBACK_MS-1000); assert.equal(f.player.snapshot().reconnectsSpent,1);
 f.watch(1500); assert.equal(f.player.snapshot().reconnectsSpent,0); f.player.destroy();
});

test('decode failure after successful playback reconnects to the same source',()=>{
 const f=fixture(); f.player.activate(); f.negotiate(); f.play(); f.decodeError();
 assert.equal(f.player.snapshot().phase,'connecting'); f.advance(RECONNECT_DELAY_MS);
 assert.equal(f.negotiate().url,'primary'); f.play(); assert.equal(f.player.snapshot().phase,'live'); f.player.destroy();
});

test('a frozen picture restarts the stream, but a hidden page does not',()=>{
 const f=fixture(['cam']); f.player.activate(); f.negotiate(); f.play();
 f.setHidden(true); f.watch(FROZEN_PICTURE_MS*3,{moving:false}); assert.equal(f.player.snapshot().phase,'live');
 f.setHidden(false); f.watch(FROZEN_PICTURE_MS-500,{moving:false}); assert.equal(f.player.snapshot().phase,'live');
 f.watch(1000,{moving:false}); assert.equal(f.player.snapshot().phase,'connecting'); assert.equal(f.sockets[0].closed,true); f.player.destroy();
});

test('startup timeouts on every source start the list again instead of asking for Retry',()=>{
 const f=fixture(['cam','cam_sub']); f.player.activate(); f.advance(STARTUP_DEADLINE_MS*2);
 assert.equal(f.player.snapshot().phase,'connecting'); f.advance(RECONNECT_DELAY_MS);
 assert.equal(f.negotiate().url,'primary'); f.play(); assert.equal(f.player.snapshot().activeSource,'cam'); f.player.destroy();
});

test('SD asks for the substream first and still falls back to main',()=>{
 const sources=['cam','cam_other','cam_sub'];
 assert.deepEqual(orderForQuality(sources,'hd'),sources); assert.equal(hasSubstream(['cam']),false);
 const f=fixture(orderForQuality(sources,'sd')); f.player.activate();
 assert.equal(f.negotiate(HEVC).url,'cam_sub'); assert.equal(f.negotiate().url,'primary'); f.play();
 assert.equal(f.player.snapshot().activeSource,'cam'); f.player.destroy();
});
