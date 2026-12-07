import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useSettings, wallpaperById } from '../lib/settings';
import { MEADOW_SHADER, SNOW_SHADER, VERTEX_SHADER } from '../lib/liveScenes';
import './LiveWallpaper.css';

const SHADERS: Record<string, string> = { snow: SNOW_SHADER, meadow: MEADOW_SHADER };

const motionQuery = () => window.matchMedia('(prefers-reduced-motion: reduce)');
const useReducedMotion = () =>
  useSyncExternalStore(
    (l) => {
      const q = motionQuery();
      q.addEventListener('change', l);
      return () => q.removeEventListener('change', l);
    },
    () => motionQuery().matches,
  );

/** The most pixels drawn per frame, so a big screen doesn't cost more than about a 1080p one. */
const MAX_PIXELS = 2_400_000;

/**
 * The moving wallpapers: a WebGL canvas over the still painting that `.stage::before` already shows.
 * The still stays underneath for first paint, reduced motion, and if WebGL isn't there.
 */
export function LiveWallpaper({ focus = false }: { focus?: boolean }) {
  const s = useSettings();
  const reduced = useReducedMotion();
  const [failed, setFailed] = useState<string | null>(null);
  const w = wallpaperById(s.wallpaper);
  const scene = !s.noFluff && !reduced && w?.kind === 'live' && failed !== w.id ? w : null;

  if (!scene) return null;
  return <LiveCanvas key={scene.id} src={`/wallpapers/${scene.src}`} shader={SHADERS[scene.id]} focus={focus} onFail={() => setFailed(scene.id)} />;
}

function LiveCanvas({ src, shader, focus, onFail }: { src: string; shader: string; focus: boolean; onFail: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const failRef = useRef(onFail);
  failRef.current = onFail;

  useEffect(() => {
    // A fresh canvas each run: a canvas whose context was let go can't get a working one back.
    const canvas = document.createElement('canvas');
    ref.current!.appendChild(canvas);
    const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });
    if (!gl) {
      canvas.remove();
      return failRef.current();
    }

    const compile = (type: number, text: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, text);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(sh) ?? 'shader');
      return sh;
    };
    let prog: WebGLProgram;
    try {
      prog = gl.createProgram()!;
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERTEX_SHADER));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, shader));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(prog) ?? 'link');
    } catch (e) {
      console.warn('Moving wallpaper unavailable:', e);
      canvas.remove();
      return failRef.current();
    }
    gl.useProgram(prog);

    // One triangle that covers the screen.
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const pos = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);

    const u = (name: string) => gl.getUniformLocation(prog, name);
    const uRes = u('u_res');
    const uImg = u('u_img');
    const uT = u('u_t');
    const uBright = u('u_bright');
    const uSat = u('u_sat');

    let raf = 0;
    let alive = true;
    let size = [0, 0];
    const root = document.documentElement;

    const resize = () => {
      const r = canvas.getBoundingClientRect();
      let scale = Math.min(window.devicePixelRatio || 1, 2);
      const px = r.width * r.height * scale * scale;
      if (px > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / px);
      const wpx = Math.max(1, Math.round(r.width * scale));
      const hpx = Math.max(1, Math.round(r.height * scale));
      if (wpx !== size[0] || hpx !== size[1]) {
        size = [wpx, hpx];
        canvas.width = wpx;
        canvas.height = hpx;
        gl.viewport(0, 0, wpx, hpx);
      }
    };

    const frame = (now: number) => {
      if (!alive) return;
      resize();
      // Same dimming as .stage.is-focus::before while studying.
      const dark = root.dataset.theme === 'dark' || root.dataset.theme === 'midnight';
      const f = focusRef.current;
      gl.uniform2f(uRes, size[0], size[1]);
      // Page time, not mount time: moving between Home and Study carries on instead of restarting the snow.
      gl.uniform1f(uT, now / 1000);
      gl.uniform1f(uBright, f ? (dark ? 0.75 : 0.9) : 1);
      gl.uniform1f(uSat, f ? (dark ? 0.75 : 0.8) : 1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      raf = requestAnimationFrame(frame);
    };

    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (!alive) return;
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
      // Paintings aren't power-of-two sized, which WebGL 1 allows only without mipmaps or repeat.
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.uniform2f(uImg, img.naturalWidth, img.naturalHeight);
      raf = requestAnimationFrame((now) => {
        frame(now);
        setReady(true);
      });
    };
    img.onerror = () => alive && failRef.current();
    img.src = src;

    const lost = (e: Event) => {
      e.preventDefault();
      alive = false;
      cancelAnimationFrame(raf);
      failRef.current();
    };
    canvas.addEventListener('webglcontextlost', lost);

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      canvas.removeEventListener('webglcontextlost', lost);
      img.onload = null;
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      canvas.remove();
    };
  }, [src, shader]);

  return (
<div ref={ref} className={`live-wall${ready ? ' is-ready' : ''}`} aria-hidden="true" />
  );
}
