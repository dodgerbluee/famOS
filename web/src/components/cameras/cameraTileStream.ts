// Tile-owned live stream playback controller for the camera grid.
//
// Pure TypeScript with injected timers, sockets, MediaSource and video
// bindings so behaviour is deterministic under node:test. The React layer
// (CameraGrid) is a thin adapter over this controller.
//
// Session rules (approved plan sol-plan-v2, which overrides sol-plan.md):
// - Candidates are tried in server order starting at the primary. Before the
//   first confirmed playback, a startup failure (unsupported format, missing
//   video, decode/buffer failure, transport loss or startup timeout) advances
//   once to the next unused candidate. When every candidate has failed and any
//   failure was transient (transport, timeout, stall), the whole list is tried
//   again after a delay; if none was transient the result is terminal.
// - The first confirmed playback pins that source for the viewing session.
//   After that there is no cross-source fallback: every failure, including a
//   decode error or a frozen picture, reconnects to the same source.
// - Reconnects never run out. Each consecutive one doubles the delay up to
//   MAX_RECONNECT_DELAY_MS; STABLE_PLAYBACK_MS of live video resets it.
// - Explicit retry() resets to primary and to the shortest delay.
// - deactivate() suspends without spending a retry and retains the pin,
//   delay and terminal result.
// - Success requires an actual decoded frame while playing; first bytes, an
//   init segment or SourceBuffer `updateend` alone are not success.

export const STARTUP_DEADLINE_MS = 12_000;
export const RECONNECT_DELAY_MS = 2_000;
export const MAX_RECONNECT_DELAY_MS = 60_000;
export const STABLE_PLAYBACK_MS = 60_000;
export const FROZEN_PICTURE_MS = 10_000;
export const MAX_PENDING_STREAM_BYTES = 8 * 1024 * 1024;

const LAG_POLL_MS = 500;
// A longer gap between polls means the page was throttled or asleep.
const POLL_GAP_MS = 3_000;
const BUFFER_TRIM_THRESHOLD_S = 12;
const BUFFER_KEEP_BEHIND_S = 6;
const LIVE_LAG_LIMIT_S = 3;
const LIVE_LAG_TARGET_S = 0.5;
const PLAYBACK_SPEEDUP_LAG_S = 1.5;
const MAX_MSE_VALUE_LENGTH = 512;

const MSE_CODEC_CANDIDATES = [
  'avc1.640029',
  'avc1.64002A',
  'avc1.640033',
  'hvc1.1.6.L153.B0',
  'mp4a.40.2',
  'mp4a.40.5',
  'opus',
];

const VIDEO_CODEC_PREFIXES = ['avc1', 'avc3', 'hvc1', 'hev1', 'av01', 'vp09', 'vp8', 'theora'];
const AUDIO_CODEC_PREFIXES = ['mp4a', 'aac', 'opus', 'vorbis', 'ac-3', 'ec-3', 'flac', 'alac'];

export type FailureCategory =
  | 'unsupported'
  | 'no-video'
  | 'decode'
  | 'timeout'
  | 'transport'
  | 'stalled'
  | 'browser-mse';

const CATEGORY_TEXT: Record<FailureCategory, string> = {
  unsupported: 'the stream format is not supported by this display',
  'no-video': 'the stream has no playable video',
  decode: 'video buffering or decoding failed',
  timeout: 'the stream took too long to start',
  transport: 'the stream connection dropped',
  stalled: 'the stream stopped keeping up',
  'browser-mse': 'this browser cannot play live streams',
};

export interface TimeRangesLike {
  length: number;
  start(index: number): number;
  end(index: number): number;
}

export interface SourceBufferLike {
  updating: boolean;
  buffered: TimeRangesLike;
  mode: string;
  appendBuffer(data: ArrayBuffer): void;
  remove(start: number, end: number): void;
  abort(): void;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface MediaSourceLike {
  readyState: 'closed' | 'open' | 'ended';
  addSourceBuffer(type: string): SourceBufferLike;
  endOfStream(): void;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface SocketLike {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: (() => void) | null;
}

export interface VideoBinding {
  attach(objectUrl: string): void;
  detach(): void;
  play(): void;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
  hasDecodedFrame(): boolean;
  isPaused(): boolean;
  errorCode(): number | null;
  bufferedEnd(): number;
  currentTime(): number;
  seekTo(time: number): void;
  setPlaybackRate(rate: number): void;
}

export interface StreamEnv {
  now(): number;
  isHidden(): boolean;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  openSocket(url: string): SocketLike;
  createMediaSource(): MediaSourceLike | null;
  createObjectURL(target: MediaSourceLike): string;
  revokeObjectURL(url: string): void;
  isTypeSupported(mime: string): boolean;
}

export interface TileStreamConfig {
  cameraName: string;
  candidates: string[];
  buildSocketUrl(source: string, useSelector: boolean): string;
  env: StreamEnv;
  video: VideoBinding;
}

export type TileStreamPhase = 'idle' | 'connecting' | 'live' | 'failed';

export interface TileStreamSnapshot {
  phase: TileStreamPhase;
  connecting: boolean;
  reconnecting: boolean;
  live: boolean;
  failureMessage: string | null;
  activeSource: string | null;
  reconnectsSpent: number;
}

export function idleSnapshot(): TileStreamSnapshot {
  return {
    phase: 'idle',
    connecting: false,
    reconnecting: false,
    live: false,
    failureMessage: null,
    activeSource: null,
    reconnectsSpent: 0,
  };
}

// Build the effective ordered candidate list from server metadata. Missing or
// invalid metadata means primary-only; the browser never guesses a fallback.
export function effectiveCandidates(cameraName: string, streamSources: unknown): string[] {
  const list: string[] = [];
  const seen = new Set<string>();
  const raw = Array.isArray(streamSources) ? streamSources : [];
  for (const value of raw) {
    if (typeof value === 'string' && value.length > 0 && !seen.has(value)) {
      seen.add(value);
      list.push(value);
    }
  }
  return list.length > 0 ? list : [cameraName];
}

export type StreamQuality = 'sd' | 'hd';

const isSubstream = (source: string) => source.endsWith('_sub');

export function hasSubstream(candidates: string[]): boolean {
  return candidates.some(isSubstream);
}

// SD plays the camera's substream first and keeps the others as fallbacks.
export function orderForQuality(candidates: string[], quality: StreamQuality): string[] {
  if (quality === 'hd') return candidates;
  return [...candidates.filter(isSubstream), ...candidates.filter((source) => !isSubstream(source))];
}

// Classify an MSE negotiation reply from go2rtc. Distinguishes an explicit
// audio-only reply from an unknown codec/container and validates the full
// MIME combination against actual browser support.
export function evaluateMseValue(
  value: string,
  isTypeSupported: (mime: string) => boolean,
): { ok: true } | { ok: false; category: 'no-video' | 'unsupported' } {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_MSE_VALUE_LENGTH) {
    return { ok: false, category: 'unsupported' };
  }
  const match = /codecs\s*=\s*"([^"]*)"/i.exec(value);
  const tokens = (match ? match[1].split(',') : [])
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token.length > 0);
  const hasVideo = tokens.some((token) => VIDEO_CODEC_PREFIXES.some((prefix) => token.startsWith(prefix)));
  const hasAudio = tokens.some((token) => AUDIO_CODEC_PREFIXES.some((prefix) => token.startsWith(prefix)));
  if (!hasVideo) return { ok: false, category: hasAudio ? 'no-video' : 'unsupported' };
  if (!isTypeSupported(value)) return { ok: false, category: 'unsupported' };
  return { ok: true };
}

function supportedCodecList(env: StreamEnv): string {
  return MSE_CODEC_CANDIDATES
    .filter((codec) => env.isTypeSupported(`video/mp4; codecs="${codec}"`))
    .join(',');
}

interface Attempt {
  index: number;
  ms: MediaSourceLike | null;
  sourceOpenListener: (() => void) | null;
  objectUrl: string | null;
  socket: SocketLike | null;
  sb: SourceBufferLike | null;
  sbListeners: Array<[string, () => void]>;
  videoListeners: Array<[string, () => void]>;
  queue: ArrayBuffer[];
  queuedBytes: number;
  deadline: unknown;
  lagTimer: unknown;
  liveSince: number;
  lastPollAt: number;
  lastProgressAt: number;
  lastPosition: number;
  gotBytes: boolean;
  sawPlaying: boolean;
  confirmed: boolean;
  settled: boolean;
  dead: boolean;
  socketFailureSeen: boolean;
}

export class CameraTileStream {
  private readonly config: TileStreamConfig;
  private readonly candidates: string[];
  private readonly listeners = new Set<() => void>();

  private attempt: Attempt | null = null;
  private phase: TileStreamPhase = 'idle';
  private active = false;
  private destroyed = false;

  private tried = new Set<number>();
  private outcomes: FailureCategory[] = [];
  private everPlayed = false;
  private pinnedIndex: number | null = null;
  private reconnectsSpent = 0;
  private terminalMessage: string | null = null;
  private pendingReconnect = false;
  private reconnectTimer: unknown = null;
  private resumeIndex: number | null = null;

  constructor(config: TileStreamConfig) {
    if (config.candidates.length === 0) {
      throw new Error('camera tile stream requires at least one candidate source');
    }
    this.config = config;
    this.candidates = [...config.candidates];
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  snapshot(): TileStreamSnapshot {
    return {
      phase: this.phase,
      connecting: this.phase === 'connecting',
      reconnecting: this.phase === 'connecting' && (this.pendingReconnect || this.reconnectsSpent > 0),
      live: this.phase === 'live',
      failureMessage: this.phase === 'failed' ? this.terminalMessage : null,
      activeSource: this.phase === 'live' && this.pinnedIndex !== null
        ? this.candidates[this.pinnedIndex]
        : null,
      reconnectsSpent: this.reconnectsSpent,
    };
  }

  // Begin or resume the viewing session (tile streaming enabled).
  activate(): void {
    if (this.destroyed || this.active) return;
    this.active = true;
    if (this.terminalMessage !== null) {
      this.phase = 'failed';
      this.notify();
      return;
    }
    if (this.pendingReconnect) {
      this.scheduleReconnect();
      return;
    }
    if (this.everPlayed && this.pinnedIndex !== null) {
      this.startAttempt(this.pinnedIndex);
      return;
    }
    if (this.resumeIndex !== null) {
      const index = this.resumeIndex;
      this.resumeIndex = null;
      this.startAttempt(index);
      return;
    }
    this.startAttempt(this.firstUntried() ?? 0);
  }

  // Suspend streaming without spending a retry; retain pin, budget and
  // terminal result for a later activate().
  deactivate(): void {
    if (this.destroyed || !this.active) return;
    this.active = false;
    this.resumeIndex = null;
    if (this.reconnectTimer !== null) {
      this.config.env.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
      this.pendingReconnect = true;
    }
    if (this.attempt !== null) {
      const attempt = this.attempt;
      if (!this.everPlayed && !attempt.confirmed && !attempt.settled) {
        this.resumeIndex = attempt.index;
      }
      this.teardownAttempt(attempt);
      this.attempt = null;
    }
    this.phase = 'idle';
    this.notify();
  }

  // Explicit user retry: clears tried/pin/budget/failure and starts at the
  // primary within the same mounted session.
  retry(): void {
    if (this.destroyed) return;
    this.tried.clear();
    this.outcomes = [];
    this.everPlayed = false;
    this.pinnedIndex = null;
    this.reconnectsSpent = 0;
    this.terminalMessage = null;
    this.pendingReconnect = false;
    this.resumeIndex = null;
    if (this.reconnectTimer !== null) {
      this.config.env.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.attempt !== null) {
      this.teardownAttempt(this.attempt);
      this.attempt = null;
    }
    if (this.active) {
      this.startAttempt(0);
    } else {
      this.phase = 'idle';
      this.notify();
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.active = false;
    if (this.reconnectTimer !== null) {
      this.config.env.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.attempt !== null) {
      this.teardownAttempt(this.attempt);
      this.attempt = null;
    }
    this.phase = 'idle';
    this.listeners.clear();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  private firstUntried(): number | null {
    for (let i = 0; i < this.candidates.length; i += 1) {
      if (!this.tried.has(i)) return i;
    }
    return null;
  }

  private startAttempt(index: number): void {
    if (this.destroyed) return;
    if (this.attempt !== null) this.teardownAttempt(this.attempt);

    const attempt: Attempt = {
      index,
      ms: null,
      sourceOpenListener: null,
      objectUrl: null,
      socket: null,
      sb: null,
      sbListeners: [],
      videoListeners: [],
      queue: [],
      queuedBytes: 0,
      deadline: null,
      lagTimer: null,
      liveSince: 0,
      lastPollAt: 0,
      lastProgressAt: 0,
      lastPosition: 0,
      gotBytes: false,
      sawPlaying: false,
      confirmed: false,
      settled: false,
      dead: false,
      socketFailureSeen: false,
    };
    this.attempt = attempt;
    this.tried.add(index);
    this.phase = 'connecting';
    this.notify();

    const env = this.config.env;
    const ms = env.createMediaSource();
    if (!ms) {
      this.settleFailure(attempt, 'browser-mse');
      return;
    }
    attempt.ms = ms;
    attempt.objectUrl = env.createObjectURL(ms);
    this.config.video.attach(attempt.objectUrl);
    this.bindVideoListeners(attempt);

    attempt.sourceOpenListener = () => {
      if (attempt.dead) return;
      this.openSocket(attempt);
    };
    ms.addEventListener('sourceopen', attempt.sourceOpenListener);

    // The deadline covers sourceopen, socket connect, negotiation and the
    // first decoded frame. It is cleared only on confirmed playback.
    attempt.deadline = env.setTimeout(() => this.onDeadline(attempt), STARTUP_DEADLINE_MS);
  }

  private openSocket(attempt: Attempt): void {
    const source = this.candidates[attempt.index];
    const isPrimary = source === this.config.cameraName;
    let socket: SocketLike;
    try { socket = this.config.env.openSocket(this.config.buildSocketUrl(source, !isPrimary)); }
    catch { this.settleFailure(attempt, 'transport'); return; }
    attempt.socket = socket;

    socket.onopen = () => {
      if (attempt.dead) return;
      socket.send(JSON.stringify({ type: 'mse', value: supportedCodecList(this.config.env) }));
    };
    socket.onmessage = (event) => {
      if (attempt.dead) return;
      this.onSocketMessage(attempt, event.data);
    };
    socket.onerror = () => {
      if (attempt.dead || attempt.socketFailureSeen) return;
      attempt.socketFailureSeen = true;
      this.settleFailure(attempt, 'transport');
    };
    socket.onclose = () => {
      if (attempt.dead || attempt.socketFailureSeen) return;
      attempt.socketFailureSeen = true;
      this.settleFailure(attempt, 'transport');
    };
  }

  private bindVideoListeners(attempt: Attempt): void {
    const video = this.config.video;
    const onPlaying = () => {
      if (attempt.dead) return;
      attempt.sawPlaying = true;
      this.tryConfirm(attempt);
    };
    const onProgress = () => {
      if (attempt.dead) return;
      this.tryConfirm(attempt);
    };
    const onError = () => {
      if (attempt.dead) return;
      const code = video.errorCode();
      // MEDIA_ERR_SRC_NOT_SUPPORTED (4) is a format failure; everything else
      // (notably MEDIA_ERR_DECODE = 3) is a media/buffer failure.
      this.settleFailure(attempt, code === 4 ? 'unsupported' : 'decode');
    };
    const bind = (type: string, listener: () => void) => {
      video.addEventListener(type, listener);
      attempt.videoListeners.push([type, listener]);
    };
    bind('playing', onPlaying);
    bind('timeupdate', onProgress);
    bind('loadeddata', onProgress);
    bind('canplay', onProgress);
    bind('error', onError);
  }

  private onSocketMessage(attempt: Attempt, data: unknown): void {
    if (typeof data === 'string') {
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== 'object') return;
      const message = parsed as { type?: unknown; value?: unknown };
      if (message.type !== 'mse' || typeof message.value !== 'string' || attempt.sb !== null) return;
      const verdict = evaluateMseValue(message.value, (mime) => this.config.env.isTypeSupported(mime));
      if (!verdict.ok) {
        this.settleFailure(attempt, verdict.category);
        return;
      }
      try {
        const sb = attempt.ms!.addSourceBuffer(message.value);
        sb.mode = 'segments';
        const onUpdateEnd = () => {
          if (!attempt.dead) this.flushQueue(attempt);
        };
        const onSbError = () => {
          if (!attempt.dead) this.settleFailure(attempt, 'decode');
        };
        sb.addEventListener('updateend', onUpdateEnd);
        sb.addEventListener('error', onSbError);
        attempt.sbListeners.push(['updateend', onUpdateEnd], ['error', onSbError]);
        attempt.sb = sb;
      } catch {
        this.settleFailure(attempt, 'unsupported');
        return;
      }
      this.flushQueue(attempt);
      return;
    }

    if (data instanceof ArrayBuffer) {
      if (attempt.sb === null) return;
      attempt.gotBytes = true;
      if (attempt.queuedBytes + data.byteLength > MAX_PENDING_STREAM_BYTES) {
        this.settleFailure(attempt, 'stalled');
        return;
      }
      attempt.queue.push(data);
      attempt.queuedBytes += data.byteLength;
      this.flushQueue(attempt);
    }
  }

  private flushQueue(attempt: Attempt): void {
    const sb = attempt.sb;
    if (!sb || sb.updating) return;
    try {
      const buffered = sb.buffered;
      if (buffered.length > 0) {
        const start = buffered.start(0);
        const end = buffered.end(buffered.length - 1);
        if (end - start > BUFFER_TRIM_THRESHOLD_S) {
          sb.remove(start, Math.max(start, end - BUFFER_KEEP_BEHIND_S));
          return;
        }
      }
    } catch {
      // continue appending
    }
    if (attempt.queue.length === 0) return;
    const chunk = attempt.queue.shift()!;
    attempt.queuedBytes -= chunk.byteLength;
    try {
      sb.appendBuffer(chunk);
    } catch {
      this.settleFailure(attempt, 'decode');
    }
  }

  private tryConfirm(attempt: Attempt): void {
    if (attempt.dead || attempt.confirmed || attempt.settled) return;
    const video = this.config.video;
    if (!attempt.sawPlaying || video.isPaused() || !video.hasDecodedFrame()) return;
    attempt.confirmed = true;
    const env = this.config.env;
    if (attempt.deadline !== null) {
      env.clearTimeout(attempt.deadline);
      attempt.deadline = null;
    }
    if (!this.everPlayed) {
      this.everPlayed = true;
      this.pinnedIndex = attempt.index;
    }
    this.phase = 'live';
    attempt.liveSince = attempt.lastPollAt = attempt.lastProgressAt = env.now();
    attempt.lastPosition = video.currentTime();
    attempt.lagTimer = env.setInterval(() => this.pollLag(attempt), LAG_POLL_MS);
    this.notify();
  }

  private pollLag(attempt: Attempt): void {
    if (attempt.dead) return;
    const video = this.config.video;
    const now = this.config.env.now();
    const position = video.currentTime();
    const interrupted = this.config.env.isHidden() || now - attempt.lastPollAt > POLL_GAP_MS;
    attempt.lastPollAt = now;
    if (interrupted || position !== attempt.lastPosition) {
      attempt.lastPosition = position;
      attempt.lastProgressAt = now;
    } else if (now - attempt.lastProgressAt >= FROZEN_PICTURE_MS) {
      this.settleFailure(attempt, 'stalled');
      return;
    }
    if (now - attempt.liveSince >= STABLE_PLAYBACK_MS) this.reconnectsSpent = 0;
    if (video.isPaused() && video.hasDecodedFrame()) video.play();
    const end = video.bufferedEnd();
    if (end <= 0) return;
    const lag = end - position;
    if (lag > LIVE_LAG_LIMIT_S) video.seekTo(end - LIVE_LAG_TARGET_S);
    video.setPlaybackRate(lag > PLAYBACK_SPEEDUP_LAG_S ? 1.05 : 1);
  }

  private onDeadline(attempt: Attempt): void {
    if (attempt.dead || attempt.confirmed || attempt.settled) return;
    attempt.deadline = null;
    const video = this.config.video;
    if (attempt.gotBytes && attempt.sawPlaying && !video.hasDecodedFrame()) {
      this.settleFailure(attempt, 'no-video');
    } else {
      this.settleFailure(attempt, 'timeout');
    }
  }

  private settleFailure(attempt: Attempt, category: FailureCategory): void {
    if (attempt.dead || attempt.settled) return;
    attempt.settled = true;
    this.outcomes.push(category);
    this.teardownAttempt(attempt);
    if (this.attempt === attempt) this.attempt = null;

    if (category === 'browser-mse') {
      this.failTerminal(`Live streaming is unavailable: ${CATEGORY_TEXT[category]}.`);
      return;
    }

    if (this.everPlayed) {
      // This source has played here, so any failure is worth another try.
      this.scheduleReconnect();
      return;
    }

    const next = this.firstUntried();
    if (next !== null) {
      this.startAttempt(next);
      return;
    }
    if (this.outcomes.some((outcome) => outcome === 'transport' || outcome === 'timeout' || outcome === 'stalled')) {
      this.scheduleReconnect();
      return;
    }
    const last = CATEGORY_TEXT[category];
    const message = this.outcomes.length === 1
      ? `Could not play ${this.config.cameraName}: ${last}.`
      : `No live source could play (${last}).`;
    this.failTerminal(message);
  }

  private scheduleReconnect(): void {
    this.pendingReconnect = true;
    this.phase = 'connecting';
    this.notify();
    this.reconnectTimer = this.config.env.setTimeout(() => this.beginReconnect(),
      Math.min(RECONNECT_DELAY_MS * 2 ** this.reconnectsSpent, MAX_RECONNECT_DELAY_MS));
  }

  private beginReconnect(): void {
    this.reconnectTimer = null;
    this.pendingReconnect = false;
    if (this.destroyed) return;
    if (!this.active) {
      this.pendingReconnect = true;
      return;
    }
    this.reconnectsSpent += 1;
    if (!this.everPlayed) {
      this.tried.clear();
      this.outcomes = [];
    }
    this.startAttempt(this.pinnedIndex ?? 0);
  }

  private failTerminal(message: string): void {
    this.terminalMessage = message;
    this.pendingReconnect = false;
    this.phase = 'failed';
    this.notify();
  }

  // Idempotent teardown. Token invalidation (dead flag) happens first so any
  // in-flight callback observes it and exits.
  private teardownAttempt(attempt: Attempt): void {
    if (attempt.dead) return;
    attempt.dead = true;

    const env = this.config.env;
    if (attempt.deadline !== null) {
      env.clearTimeout(attempt.deadline);
      attempt.deadline = null;
    }
    if (attempt.lagTimer !== null) {
      env.clearInterval(attempt.lagTimer);
      attempt.lagTimer = null;
    }
    if (this.reconnectTimer !== null && this.attempt === attempt) {
      env.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const video = this.config.video;
    for (const [type, listener] of attempt.videoListeners) {
      video.removeEventListener(type, listener);
    }
    attempt.videoListeners = [];

    const socket = attempt.socket;
    if (socket !== null) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        socket.close();
      } catch {
        // already closed
      }
      attempt.socket = null;
    }

    if (attempt.sb !== null) {
      for (const [type, listener] of attempt.sbListeners) {
        try {
          attempt.sb.removeEventListener(type, listener);
        } catch {
          // ignore
        }
      }
      attempt.sbListeners = [];
      try {
        attempt.sb.abort();
      } catch {
        // not in a legal state
      }
      attempt.sb = null;
    }

    if (attempt.ms !== null) {
      if (attempt.sourceOpenListener !== null) {
        try {
          attempt.ms.removeEventListener('sourceopen', attempt.sourceOpenListener);
        } catch {
          // ignore
        }
        attempt.sourceOpenListener = null;
      }
      if (attempt.ms.readyState === 'open') {
        try {
          attempt.ms.endOfStream();
        } catch {
          // not in a legal state
        }
      }
      attempt.ms = null;
    }

    attempt.queue.length = 0;
    attempt.queuedBytes = 0;

    video.detach();
    if (attempt.objectUrl !== null) {
      env.revokeObjectURL(attempt.objectUrl);
      attempt.objectUrl = null;
    }
  }
}