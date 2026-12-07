/**
 * Fragment shaders for the moving wallpapers. Each one draws its painting (u_tex, "cover" fitted)
 * and moves it a little: falling snow and shimmering water, or drifting clouds and wind in the grass.
 * Everything is a smooth function of time, so motion never steps or loops visibly.
 */

const COMMON = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D u_tex;
uniform vec2 u_res;
uniform vec2 u_img;
uniform float u_t;
uniform float u_bright;
uniform float u_sat;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}

// Screen position to painting coordinates (0,0 top left), cropped like background-size: cover,
// zoomed in slightly so displaced samples never reach past the edge.
vec2 coverUV(vec2 frag, float zoom) {
  vec2 uv = frag / u_res;
  uv.y = 1.0 - uv.y;
  float ra = u_res.x / u_res.y;
  float ia = u_img.x / u_img.y;
  vec2 scale = ra > ia ? vec2(1.0, ia / ra) : vec2(ra / ia, 1.0);
  return (uv - 0.5) * scale / zoom + 0.5;
}

vec3 grade(vec3 c) {
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  return mix(vec3(l), c, u_sat) * u_bright;
}
`;

export const SNOW_SHADER = `${COMMON}
// One depth of snow. p is in screen heights, y up. Each grid cell may hold one flake.
float snowLayer(vec2 p, float scale, float speed, float size, float seed) {
  vec2 q = p * scale;
  q.y += u_t * speed;
  q.x += sin(q.y * 0.3 + seed) * 0.6 + u_t * speed * 0.12;
  vec2 cell = floor(q);
  vec2 f = fract(q);
  vec2 r = hash22(cell + seed);
  float has = step(0.45, hash12(cell + seed * 1.37));
  vec2 c = 0.25 + 0.5 * r;
  c.x += 0.1 * sin(u_t * (0.7 + r.y) + r.x * 6.2831);
  float d = length(f - c);
  return has * smoothstep(size, size * 0.2, d);
}

void main() {
  vec2 uv = coverUV(gl_FragCoord.xy, 1.01);

  // The river below the bridge ripples, so its reflections waver.
  float bank = 0.48 - max(uv.y - 0.88, 0.0) * 2.5;
  float water = smoothstep(0.66, 0.7, uv.y) * smoothstep(bank, bank + 0.03, uv.x);
  vec2 ripple = vec2(sin(uv.y * 260.0 - u_t * 1.3 + sin(uv.x * 24.0 + u_t * 0.6) * 1.5), sin(uv.x * 90.0 + u_t * 0.9) * 0.4);
  uv += ripple * water * vec2(0.0022, 0.0012);

  vec3 col = texture2D(u_tex, uv).rgb;

  // Lamps and windows breathe a little, each patch on its own rhythm.
  float warm = clamp((col.r - col.b) * 3.5 - 0.15, 0.0, 1.0) * smoothstep(0.25, 0.6, col.r);
  float h = hash12(floor(uv * vec2(90.0, 55.0)));
  col *= 1.0 + warm * 0.07 * sin(u_t * (0.8 + h * 1.4) + h * 40.0);

  vec2 p = gl_FragCoord.xy / u_res.y;
  float s = 0.0;
  s += snowLayer(p, 30.0, 1.5, 0.07, 1.0) * 0.4;
  s += snowLayer(p, 19.0, 1.35, 0.07, 7.0) * 0.55;
  s += snowLayer(p, 12.0, 1.15, 0.07, 13.0) * 0.75;
  s += snowLayer(p, 7.5, 0.95, 0.065, 21.0) * 0.85;
  s += snowLayer(p, 4.2, 0.75, 0.07, 34.0) * 0.6;
  col = mix(col, vec3(0.94, 0.95, 0.98), clamp(s, 0.0, 1.0));

  gl_FragColor = vec4(grade(col), 1.0);
}
`;

export const MEADOW_SHADER = `${COMMON}
// Drifting seeds and petals in the breeze, blown left to right.
float seedLayer(vec2 p, float scale, float speed, float size, float seed) {
  vec2 q = p * scale;
  q.x -= u_t * speed;
  q.y += sin(q.x * 0.5 + seed + u_t * 0.4) * 0.5;
  vec2 cell = floor(q);
  vec2 f = fract(q);
  vec2 r = hash22(cell + seed);
  float has = step(0.9, hash12(cell + seed * 1.37));
  vec2 c = 0.3 + 0.4 * r;
  c.y += 0.12 * sin(u_t * (1.1 + r.x) + r.y * 6.2831);
  vec2 d = (f - c) * vec2(0.7, 1.4);
  return has * smoothstep(size, size * 0.3, length(d));
}

void main() {
  vec2 uv = coverUV(gl_FragCoord.xy, 1.06);

  // Sky: clouds flow to the right. Two copies at staggered offsets cross-fade, so the flow never resets
  // visibly; higher clouds go faster than ones near the horizon.
  float sky = 1.0 - smoothstep(0.34, 0.44, uv.y);
  float T = 14.0;
  float ph1 = fract(u_t / T);
  float ph2 = fract(u_t / T + 0.5);
  float w1 = 1.0 - abs(ph1 * 2.0 - 1.0);
  float speed = 0.028 * mix(0.55, 1.2, 1.0 - smoothstep(0.0, 0.44, uv.y));
  vec2 billow = vec2(vnoise(uv * 5.0 + u_t * 0.05), vnoise(uv * 5.0 + 9.0 - u_t * 0.04)) - 0.5;
  vec2 drift1 = vec2(-(ph1 - 0.5) * speed, 0.0) + billow * 0.006;
  vec2 drift2 = vec2(-(ph2 - 0.5) * speed, 0.0) + billow * 0.006;
  vec3 skyCol = mix(texture2D(u_tex, uv + drift2 * sky).rgb, texture2D(u_tex, uv + drift1 * sky).rgb, w1);

  // Field: a gust wave rolls across the grass, bending it more in the foreground.
  float ground = smoothstep(0.55, 1.0, uv.y);
  float gust = vnoise(vec2(uv.x * 2.2 - u_t * 0.22, uv.y * 3.0));
  float wave = sin(uv.x * 9.0 - u_t * 1.25 + uv.y * 5.0 + gust * 2.5);
  float sway = (wave * 0.6 + sin(uv.x * 23.0 - u_t * 2.1 + uv.y * 40.0) * 0.4) * (0.35 + gust * 0.65);
  vec2 gUv = uv + vec2(sway * 0.0055, -abs(sway) * 0.0012) * pow(ground, 1.4);

  vec3 col = uv.y < 0.45 ? skyCol : texture2D(u_tex, gUv).rgb;

  // Light catches the bent grass, and cloud shadows pass over the field.
  col *= 1.0 + 0.07 * (wave * 0.5 + 0.5) * gust * ground;
  float shade = vnoise(vec2(uv.x * 2.0 - u_t * 0.018, uv.y * 3.5));
  col *= 1.0 - 0.09 * smoothstep(0.55, 0.85, shade) * smoothstep(0.5, 0.62, uv.y);

  vec2 p = gl_FragCoord.xy / u_res.y;
  float s = seedLayer(p, 14.0, 1.3, 0.09, 3.0) * 0.7 + seedLayer(p, 8.0, 1.0, 0.08, 11.0) * 0.85;
  col = mix(col, vec3(0.99, 0.97, 0.92), clamp(s, 0.0, 1.0) * smoothstep(0.15, 0.55, uv.y));

  gl_FragColor = vec4(grade(col), 1.0);
}
`;

export const VERTEX_SHADER = `
attribute vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
`;
