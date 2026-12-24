import { useState, useRef, useEffect } from 'react';
const glyphs = {
  pages: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  house: 'M3 10 12 3l9 7v10a1 1 0 0 1-1 1h-5v-8H9v8H4a1 1 0 0 1-1-1Z',
  smart: 'M2 10 12 2l10 8M5 11v9h14v-9m-11 1q4-4 8 0m-6 2.5q2-2 4 0M12 17h.01',
  calendar:
    'M4 5h16q1 0 1 2v13q0 1-1 1H4q-1 0-1-1V7q0-2 1-2ZM7 3v4m10-4v4M3 10h18M7 14h1m3 0h1m3 0h1M7 17h1m3 0h1',
  list: 'M3 6l2 2 4-5M3 17l2 2 4-5M12 6h9M12 17h9',
  snow: 'M12 2v20m-3-18 3 3 3-3M9 20l3-3 3 3M3.34 7l17.32 10M3.6 10.55l4.1-1.1-1.1-4.1M17.4 18.65l-1.1-4.1 4.1-1.1M3.34 17 20.66 7M3.6 13.45l4.1 1.1-1.1 4.1m10.8-13.3-1.1 4.1 4.1 1.1',
  moon: 'M20 14.4A9 9 0 0 1 9.6 4a8.8 8.8 0 1 0 10.4 10.4ZM17 2v6m-3-3h6',
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  music:
    'M9 17.5A3.5 2.8 0 1 1 2 17.5a3.5 2.8 0 1 1 7 0ZM9 17V6l12-3v12m0 0a3.5 2.8 0 1 1-7 0 3.5 2.8 0 1 1 7 0ZM9 10l12-3',
  arrow: 'm9 5 7 7-7 7',
  gift: 'M3 9h18v4H3zM5 13v8h14v-8m-7-4v12m0-12Q9 0 5 4q-3 5 7 5 3-9 7-5 3 5-7 5Z',
  check: 'm4 13 5 5L20 6',
  close: 'M5 5l14 14M19 5 5 19',
  plus: 'M4 12h16M12 4v16',
  fire: 'M13 2C9 5 12 8 8 11c-2-1-2-3-2-3-5 8 0 14 6 14 7 0 11-8 5-14 0 4-3 4-3 4 2-5-1-10-1-10Zm-1 13c-4 5-2 6 0 7 3 0 4-4 0-7Z',
  tree: 'm12 2 5.5 7h-3l5 5h-3l5 5h-19l5-5h-3l5-5h-3ZM12 19v3',
  lights:
    'M1 4q11 10 22 0M5 7l-1 3m8-1v4m7-6 1 3M4 10c-2-1-4 4-2 5s5-5 2-5Zm8 3c-3 0-3 6 0 6s3-6 0-6Zm8-3c-3 0 0 6 2 5s0-6-2-5Z',
  letter: 'M2 5h20v14H2zm0 0 10 8L22 5M2 19l7-8m6 0 7 8',
  replay: 'M3 11a9 9 0 1 1 3 8m-3-8V4m0 7h7',
};
export function Icon({ id, size = 20 }: { id: keyof typeof glyphs; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={glyphs[id]} />
    </svg>
  );
}
export function Art({ name }: { name: string }) {
  return <span aria-hidden="true" className={'painting ' + name} />;
}
export function Star() {
  return (
    <svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true" className="sparkle">
      <path fill="currentColor" d="M10 0Q11 9 20 10Q11 11 10 20Q9 11 0 10Q9 9 10 0Z" />
    </svg>
  );
}
export function Flurry({ active }: { active: boolean }) {
  return (
    <div aria-hidden="true" className="flurry">
      {active &&
        Array.from({ length: 76 }, (_, i) => (
          <i
            key={i}
            style={{
              left: ((i * 37.84) % 106) - 4 + '%',
              opacity: ((i * 7) % 10) * 0.052 + 0.26,
              width: 1 + ((i * 47) % 4) + 'px',
              animationDuration: 9 + ((i * 29) % 18) + 's',
              animationDelay: -((i * 13.47) % 26) + 's',
            }}
          />
        ))}
    </div>
  );
}
export function Sky() {
  return (
    <div aria-hidden="true" className="sky-dust">
      {Array.from({ length: 53 }, (_, i) => (
        <i
          key={i}
          style={{
            left: ((i * 37.84) % 100) + '%',
            top: ((i * 23.902) % 100) + '%',
            opacity: ((i * 7) % 10) * 0.06 + 0.18,
            animationDelay: -i * 0.725 + 's',
          }}
        >
          {i % 7 === 0 && <Star />}
        </i>
      ))}
    </div>
  );
}
// Glints follow the painted string lights and the tree inside the left window.
export function Twinkle({ front, tree }: { front: boolean; tree: boolean }) {
  const lights: [number, number][] = [];
  function strand(x: number, y: number, X: number, Y: number, n: number) {
    for (let i = 0; i < n; i++) lights.push([x + ((X - x) * i) / n, y + ((Y - y) * i) / n]);
  }
  if (front) {
    strand(200, 193, 310, 193, 11);
    strand(298, 152, 365, 86, 10);
    strand(365, 86, 430, 152, 10);
    strand(423, 193, 471, 193, 6);
    strand(464, 162, 511, 117, 7);
    strand(511, 117, 555, 161, 7);
    strand(549, 193, 635, 193, 11);
    strand(430, 236, 616, 236, 18);
    strand(280, 242, 340, 201, 8);
    strand(390, 207, 434, 244, 6);
    strand(88, 151, 181, 133, 8);
    strand(77, 197, 193, 165, 8);
    strand(64, 239, 204, 206, 11);
  }
  if (tree)
    for (let i = 0; i < 30; i++) lights.push([267 + Math.sin(i * 3) * (i * 0.56 + 1), 244 + 1.45 * i]);
  return (
    <svg className="twinkle" aria-hidden="true" viewBox="0 0 740 416" preserveAspectRatio="none">
      <defs>
        <radialGradient id="light">
          <stop stopColor="#fffce1" />
          <stop offset=".24" stopColor="#fff4b6" stopOpacity=".78" />
          <stop offset="1" stopColor="#ffad29" stopOpacity="0" />
        </radialGradient>
      </defs>
      {!front && (
        <path
          stroke="#091628"
          opacity=".58"
          fill="none"
          strokeWidth="14"
          style={{ filter: 'blur(5px)' }}
          d="M192 193H309M298 152 365 86 430 152M423 193H471M464 162 511 117 555 161M549 193H635M430 236H616M284 242 340 201M390 207 434 244"
        />
      )}
      {!tree && (
        <rect
          x="248"
          y="215"
          width="38"
          height="72"
          rx="10"
          fill="#061728"
          opacity=".78"
          style={{ filter: 'blur(2px)' }}
        />
      )}
      {lights.map(([x, y], i) => (
        <circle
          key={i}
          cx={x}
          cy={y}
          r={i % 5 === 0 ? 6 : 3.4}
          fill="url(#light)"
          style={{ animationDelay: -i * 1.53 + 's' }}
        />
      ))}
    </svg>
  );
}
// A soft music-box arrangement of Silent Night. Only starts from a user gesture.
const notes =
  'G4:3 A4:1 G4:2 E4:6 G4:3 A4:1 G4:2 E4:6 D5:4 D5:2 B4:6 C5:4 C5:2 G4:6 A4:4 A4:2 C5:3 B4:1 A4:2 G4:3 A4:1 G4:2 E4:6 A4:4 A4:2 C5:3 B4:1 A4:2 G4:3 A4:1 G4:2 E4:6 D5:4 D5:2 F5:3 D5:1 B4:2 C5:6 E5:6 C5:2 G4:2 E4:2 G4:3 F4:1 D4:2 C4:8'.split(
    ' ',
  );
function frequency(note: string) {
  return (
    261.626 *
    Math.pow(2, ({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[note[0]]! + 12 * (+note[1] - 4)) / 12)
  );
}
export function Music() {
  const player = useRef<{ ac: AudioContext; out: GainNode; timer?: number } | null>(null);
  const [playing, set] = useState(false);
  function stop() {
    const p = player.current;
    if (!p) return;
    clearTimeout(p.timer);
    p.out.gain.setTargetAtTime(0, p.ac.currentTime, 0.035);
    setTimeout(() => p.ac.close(), 240);
    player.current = null;
  }
  useEffect(() => stop, []);
  function change() {
    if (playing) {
      stop();
      set(false);
      return;
    }
    const ac = new AudioContext();
    const out = ac.createGain();
    out.gain.value = 0.26;
    out.connect(ac.destination);
    ac.resume();
    player.current = { ac, out };
    function bell(time: number, f: number, g: number, d: number) {
      const osc = ac.createOscillator(),
        env = ac.createGain();
      osc.frequency.value = f;
      env.gain.setValueAtTime(0.0001, time);
      env.gain.exponentialRampToValueAtTime(g, time + 0.018);
      env.gain.exponentialRampToValueAtTime(0.0001, time + d);
      osc.connect(env);
      env.connect(out);
      osc.start(time);
      osc.stop(time + d + 0.01);
    }
    let t = ac.currentTime + 0.12;
    for (const entry of notes) {
      const [n, b] = entry.split(':'),
        hz = frequency(n);
      bell(t, hz * 2, 0.36, 2.6);
      bell(t, hz * 4.01, 0.068, 1.07);
      bell(t, hz, 0.14, 2.8);
      t += Number(b) * 0.355;
    }
    player.current.timer = setTimeout(
      () => {
        stop();
        set(false);
      },
      (t - ac.currentTime + 1) * 1000,
    );
    set(true);
  }
  if (typeof AudioContext === 'undefined') return null;
  const label = (playing ? 'Stop' : 'Play') + ' Silent Night';
  return (
    <button aria-label={label} title={label} aria-pressed={playing} onClick={change}>
      <Icon id="music" size={19} />
    </button>
  );
}
