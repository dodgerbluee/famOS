import assert from 'node:assert/strict';
import test from 'node:test';
import { CameraTileStream, effectiveCandidates, STARTUP_DEADLINE_MS, RECONNECT_DELAY_MS } from '../src/components/cameras/cameraTileStream.ts';

const AVC='video/mp4; codecs="avc1.640029"';
const HEVC='video/mp4; codecs="hvc1.1.6.L153.B0"';
const AUDIO='video/mp4; codecs="mp4a.40.2"';
function fixture(sources=['cam','cam_sub','cam_other']) {
  let time=0, ordinal=0, decoded=false, paused=true, error=null;
  const timers=new Map(), sockets=[], media=[], revoked=[];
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
    now:()=>time,
    setTimeout(fn,delay) { const id=++ordinal; timers.set(id,{fn,at:time+delay}); return id; },
    clearTimeout(id) { timers.delete(id); },
    setInterval:()=>++ordinal,
    clearInterval() {},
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
    bufferedEnd:()=>0,currentTime:()=>0,seekTo(){},setPlaybackRate(){},
  };
  const player=new CameraTileStream({cameraName:'cam',candidates:sources,buildSocketUrl:(s,sel)=>sel?s:'primary',env,video});
  const advance=ms=>{ const end=time+ms; while(true) { const next=[...timers].sort((a,b)=>a[1].at-b[1].at)[0]; if (!next || next[1].at>end) break; timers.delete(next[0]); time=next[1].at; next[1].fn(); } time=end; };
  function negotiate(mime=AVC) { const m=media.at(-1); m.dispatchEvent(new Event('sourceopen')); const s=sockets.at(-1); s.onopen?.(); s.onmessage?.({data:JSON.stringify({type:'mse',value:mime})}); return s; }
  function play() { decoded=true; paused=false; v.dispatchEvent(new Event('playing')); }
  function decodeError() { error=3; v.dispatchEvent(new Event('error')); }
  return {player,sockets,media,revoked,timers,advance,negotiate,play,decodeError};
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

test('three successful reconnects do not replenish the pinned budget; Retry resets to main',()=>{
 const f=fixture(); f.player.activate(); f.negotiate(HEVC); f.negotiate(); f.play();
 for(let i=0;i<3;i++){ const socket=f.sockets.at(-1); const close=socket.onclose; socket.onerror(); close?.(); f.advance(RECONNECT_DELAY_MS); assert.equal(f.negotiate().url,'cam_sub'); f.play(); }
 f.sockets.at(-1).onclose(); assert.equal(f.player.snapshot().phase,'failed'); assert.equal(f.player.snapshot().reconnectsSpent,3);
 assert.deepEqual(f.sockets.map(s=>s.url),['primary','cam_sub','cam_sub','cam_sub','cam_sub']);
 f.player.retry(); assert.equal(f.negotiate().url,'primary'); f.player.destroy();
});

test('decode failure after successful playback is terminal, with no cross-source attempt',()=>{
 const f=fixture(); f.player.activate(); f.negotiate(); f.play(); f.decodeError();
 assert.equal(f.player.snapshot().phase,'failed'); assert.equal(f.sockets.length,1); assert.equal(f.timers.size,0); f.player.destroy();
});
