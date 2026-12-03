import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CAPI_RAIN_EVENT } from '../lib/capiRain';
import { BODY, PALETTE } from './capiSprite';
import './CapiRain.css';

const W = 96;
const H = 64;
const STEP_X = 68; // closer than a sprite is wide, so the pile overlaps
const STEP_Y = 44;
const FALL_IN = 1000;
const HOLD = 200;
const FALL_OUT = 800;

function spriteCanvas(rows: string[]) {
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  const px = W / rows[0].length;
  rows.forEach((row, y) =>
    [...row].forEach((ch, x) => {
      const fill = PALETTE[ch as keyof typeof PALETTE];
      if (g && fill) {
        g.fillStyle = fill;
        g.fillRect(x * px, y * px, px, px);
      }
    }),
  );
  return c;
}

/** Mounted above the routes, so it survives the page change it covers. */
export function CapiRain() {
  const [to, setTo] = useState<string | null>(null);

  useEffect(() => {
    const onRain = (e: Event) => setTo((current) => current ?? (e as CustomEvent<string>).detail);
    window.addEventListener(CAPI_RAIN_EVENT, onRain);
    return () => window.removeEventListener(CAPI_RAIN_EVENT, onRain);
  }, []);

  return to === null ? null : <Curtain to={to} onDone={() => setTo(null)} />;
}

function Curtain({ to, onDone }: { to: string; onDone: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  // Both change identity when the page changes; the animation must not restart when they do.
  const navigate = useNavigate();
  const latest = useRef({ navigate, onDone });
  latest.current = { navigate, onDone };

  useEffect(() => {
    const canvas = ref.current;
    const g = canvas?.getContext('2d');
    if (!canvas || !g) {
      latest.current.navigate(to);
      latest.current.onDone();
      return;
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = vw * dpr;
    canvas.height = vh * dpr;
    g.scale(dpr, dpr);
    g.imageSmoothingEnabled = false;

    const frames = [spriteCanvas(BODY.walk1), spriteCanvas(BODY.walk2), spriteCanvas(BODY.startled)];
    const sheet = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    const capys: { x: number; y: number; inAt: number; outAt: number; frame: HTMLCanvasElement; flip: boolean; tilt: number }[] = [];
    for (let row = 0, y = -16; y < vh; row++, y += STEP_Y) {
      for (let x = -40 + (row % 2) * (STEP_X / 2); x < vw; x += STEP_X) {
        const height = 1 - Math.max(0, y) / vh; // 0 at the bottom: those land, and leave, first
        capys.push({
          x: x + (Math.random() - 0.5) * 20,
          y: y + (Math.random() - 0.5) * 14,
          inAt: height * 0.35 + Math.random() * 0.2,
          outAt: height * 0.3 + Math.random() * 0.15,
          frame: frames[Math.floor(Math.random() * frames.length)],
          flip: Math.random() < 0.5,
          tilt: (Math.random() - 0.5) * 0.7,
        });
      }
    }

    let raf = 0;
    let start = 0;
    let moved = false;
    const clamp = (v: number) => Math.max(0, Math.min(1, v));
    const tick = (now: number) => {
      start ||= now;
      const t = now - start;
      const leaving = t - FALL_IN - HOLD;
      g.clearRect(0, 0, vw, vh);
      // A solid sheet behind the sprites hides the page change; sprites alone would leave gaps.
      g.fillStyle = sheet;
      if (leaving <= 0) g.fillRect(0, 0, vw, vh * clamp(t / FALL_IN) ** 2);
      else {
        const top = vh * clamp(leaving / FALL_OUT) ** 2;
        g.fillRect(0, top, vw, vh - top);
      }
      for (const c of capys) {
        let y: number;
        if (leaving <= 0) {
          const p = clamp((t / FALL_IN - c.inAt) / 0.45);
          y = -H * 2 + (c.y + H * 2) * p * p;
        } else {
          const p = clamp((leaving / FALL_OUT - c.outAt) / 0.55);
          y = c.y + (vh - c.y + H) * p * p;
        }
        g.save();
        g.translate(c.x + W / 2, y + H / 2);
        g.rotate(c.tilt);
        if (c.flip) g.scale(-1, 1);
        g.drawImage(c.frame, -W / 2, -H / 2, W, H);
        g.restore();
      }
      if (!moved && t >= FALL_IN) {
        moved = true;
        latest.current.navigate(to);
      }
      if (leaving < FALL_OUT) raf = requestAnimationFrame(tick);
      else latest.current.onDone();
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [to]);

  return <canvas ref={ref} className="capi-rain" aria-hidden="true" />;
}
