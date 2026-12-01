import { useMemo } from 'react';
import './PomoClock.css';

const W = 24;
const H = 26;
const CX = 12;
const CY = 14.5;

const COLORS: Record<string, string> = {
  k: '#3a1f1a', // ink outline
  R: '#d8463a', // vermilion case
  r: '#f07d6c', // case highlight
  d: '#a8302a', // case shade
  c: '#f6ecd2', // cream face
  s: '#e4d6b0', // face shade
  y: '#e2b65a', // brass bells
  Y: '#f5d98a', // bell highlight
};

/** A Showa-era twin-bell alarm clock, drawn pixel by pixel from circles. */
function buildGrid(): string[][] {
  const g: string[][] = Array.from({ length: H }, () => Array<string>(W).fill('.'));
  const circle = (cx: number, cy: number, r: number, ch: string) => {
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r) g[y][x] = ch;
  };

  // Bells, a bridge and the hammer, behind the case.
  for (const bx of [5.2, 18.8]) {
    circle(bx, 5.6, 3.9, 'k');
    circle(bx, 5.6, 2.9, 'y');
  }
  for (const [x, y] of [[4, 4], [5, 4], [18, 4], [19, 4]]) g[y][x] = 'Y';
  for (let x = 8; x <= 15; x++) g[1][x] = 'k';
  g[2][11] = g[2][12] = 'k';
  g[0][11] = g[0][12] = 'k';

  // Legs.
  for (const x of [5, 6, 7, 16, 17, 18]) g[24][x] = g[25][x] = 'k';

  // Case, then face.
  circle(CX, CY, 9.6, 'k');
  circle(CX, CY, 8.6, 'R');
  circle(CX, CY, 6.6, 'k');
  circle(CX, CY, 5.8, 'c');
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const d = Math.hypot(x + 0.5 - CX, y + 0.5 - CY);
      if (g[y][x] === 'R' && x + 0.5 < CX && y + 0.5 < CY && d > 7.6) g[y][x] = 'r';
      if (g[y][x] === 'R' && x + 0.5 > CX && y + 0.5 > CY && d > 7.6) g[y][x] = 'd';
      if (g[y][x] === 'c' && x + 0.5 > CX + 1 && y + 0.5 > CY + 1 && d > 4.6) g[y][x] = 's';
    }

  // Hour marks at 12, 3, 6 and 9, in the face's ink.
  for (const [x, y] of [[11, 9], [12, 9], [18, 14], [18, 15], [11, 20], [12, 20], [5, 14], [5, 15]]) g[y][x] = 'k';
  return g;
}

function rects(grid: string[][]) {
  const out: { x: number; y: number; w: number; ch: string }[] = [];
  grid.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const ch = row[x];
      let w = 1;
      while (x + w < row.length && row[x + w] === ch) w++;
      if (ch !== '.') out.push({ x, y, w, ch });
      x += w;
    }
  });
  return out;
}

/** The clock. Its hands follow `minutes`, and `ringing` shakes the bells. */
export function PomoClock({ minutes, ringing, size = 168 }: { minutes: number; ringing: boolean; size?: number }) {
  const body = useMemo(() => rects(buildGrid()), []);
  const minuteDeg = (minutes % 60) * 6;
  const hourDeg = minutes * 0.5;
  return (
    <svg
      className={`pomo-clock${ringing ? ' is-ringing' : ''}`}
      width={size}
      height={(size * H) / W}
      viewBox={`0 0 ${W} ${H}`}
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      <g className="pomo-clock-body">
        {body.map((r) => (
          <rect key={`${r.x}-${r.y}`} x={r.x} y={r.y} width={r.w} height={1} fill={COLORS[r.ch]} />
        ))}
        <g className="pomo-clock-hand" style={{ transform: `rotate(${hourDeg}deg)` }}>
          <rect x={CX - 0.5} y={CY - 3.5} width={1} height={3.5} fill={COLORS.k} />
        </g>
        <g className="pomo-clock-hand" style={{ transform: `rotate(${minuteDeg}deg)` }}>
          <rect x={CX - 0.5} y={CY - 5} width={1} height={5} fill={COLORS.d} />
        </g>
        <rect x={CX - 1} y={CY - 1} width={2} height={2} fill={COLORS.k} />
      </g>
      <g className="pomo-clock-rings" fill={COLORS.k}>
        <rect x={0} y={2} width={1} height={2} />
        <rect x={1} y={0} width={2} height={1} />
        <rect x={23} y={2} width={1} height={2} />
        <rect x={21} y={0} width={2} height={1} />
      </g>
    </svg>
  );
}
