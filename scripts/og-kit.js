// Shared pixel helpers for the share image options (og-image-2..6.html).
const W = 200, H = 105, S = 6;
const grid = Array.from({ length: H }, () => Array(W).fill(null));

const C = {
  wall: '#f3ead8', wallDot: '#e6d9bf',
  k: '#4a2c1e', ink: '#3a2a20',
  b: '#c08a5a', l: '#d8a677', d: '#9c6a42', s: '#8a5c3b', n: '#3a2117', e: '#22140d', w: '#ffffff', p: '#e3907e',
  muzzle: '#a8744a', rim: '#3b2a1f',
  woodTop: '#c99464', woodHi: '#d8a677', wood: '#9c6a42', woodDark: '#7d5232', woodEdge: '#6e4a30',
  page: '#f6efdf', line: '#c9bfa6', red: '#a9553a', green: '#6f8f4e', mustard: '#d9b44a', cream: '#e9e3d2',
  sky1: '#f8dcc0', sky2: '#f4c3a2', sky3: '#eea184', branch: '#5c3b28', blossom: '#f0a8b4', blossomHi: '#fbd3da',
  leaf: '#6fb04f', leafDark: '#4c8a3c', pot: '#c8694a', pencil: '#e3b93c', tip: '#2b2620', steam: '#c9bfa6',
};

const layer = () => new Map();
const set = (L, x, y, c) => { if (x >= 0 && x < W && y >= 0 && y < H) L.set(y * W + x, c); };
const rect = (L, x, y, w, h, c) => { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) set(L, i, j, c); };
const roundRect = (L, x, y, w, h, r, c) => {
  for (let j = y; j < y + h; j++)
    for (let i = x; i < x + w; i++) {
      const dx = Math.max(x + r - (i + 0.5), i + 0.5 - (x + w - r), 0);
      const dy = Math.max(y + r - (j + 0.5), j + 0.5 - (y + h - r), 0);
      if (dx * dx + dy * dy <= r * r) set(L, i, j, c);
    }
};
const ellipse = (L, cx, cy, rx, ry, c) => {
  for (let j = Math.floor(cy - ry); j <= cy + ry; j++)
    for (let i = Math.floor(cx - rx); i <= cx + rx; i++) {
      const dx = (i + 0.5 - cx) / rx, dy = (j + 0.5 - cy) / ry;
      if (dx * dx + dy * dy <= 1) set(L, i, j, c);
    }
};
const ring = (L, cx, cy, r, c) => {
  for (let j = Math.floor(cy - r - 1); j <= cy + r + 1; j++)
    for (let i = Math.floor(cx - r - 1); i <= cx + r + 1; i++) {
      const d = Math.hypot(i + 0.5 - cx, j + 0.5 - cy);
      if (d <= r && d > r - 1.15) set(L, i, j, c);
    }
};
const outline = (L, c) => {
  const add = [];
  for (const k of L.keys()) {
    const x = k % W, y = (k - x) / W;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && ny >= 0 && nx < W && ny < H && !L.has(ny * W + nx)) add.push(ny * W + nx);
    }
  }
  add.forEach((k) => L.set(k, c));
};

const stamp = (L, dx = 0, dy = 0) => {
  for (const [k, c] of L) {
    const x = (k % W) + dx, y = Math.floor(k / W) + dy;
    if (x >= 0 && x < W && y >= 0 && y < H) grid[y][x] = c;
  }
};

function drawCapi(dx, dy, { happy = false } = {}) {
  const capi = layer();
  roundRect(capi, 113, 50, 42, 30, 6, C.b);
  ellipse(capi, 123, 29, 3.5, 3, C.d);
  ellipse(capi, 145, 29, 3.5, 3, C.d);
  roundRect(capi, 119, 28, 30, 27, 6, C.b);
  outline(capi, C.k);
  set(capi, 123, 28, C.s); set(capi, 124, 28, C.s); set(capi, 144, 28, C.s); set(capi, 145, 28, C.s);
  roundRect(capi, 122, 30, 9, 3, 1, C.l);
  rect(capi, 121, 55, 27, 1, C.d);
  rect(capi, 152, 54, 2, 22, C.d);
  rect(capi, 114, 56, 1, 20, C.l);
  if (happy) {
    for (const x of [125, 139]) { rect(capi, x, 40, 1, 1, C.e); rect(capi, x + 1, 39, 2, 1, C.e); rect(capi, x + 3, 40, 1, 1, C.e); }
  } else {
  // Glasses: tinted lenses, rims, bridge and arms
  ellipse(capi, 127, 40, 4.8, 4.8, C.l);
  ellipse(capi, 141, 40, 4.8, 4.8, C.l);
  ring(capi, 127, 40, 5, C.rim);
  ring(capi, 141, 40, 5, C.rim);
  rect(capi, 132, 39, 4, 1, C.rim);
  rect(capi, 119, 38, 3, 1, C.rim);
  rect(capi, 146, 38, 3, 1, C.rim);
  set(capi, 124, 37, C.w); set(capi, 125, 36, C.w); set(capi, 138, 37, C.w); set(capi, 139, 36, C.w);
  rect(capi, 126, 39, 2, 2, C.e);
  rect(capi, 140, 39, 2, 2, C.e);
  set(capi, 126, 39, C.w); set(capi, 140, 39, C.w);
  }
  // Nose, mouth, blush
  roundRect(capi, 126, 45, 16, 8, 3, C.muzzle);
  rect(capi, 130, 47, 2, 1, C.n);
  rect(capi, 136, 47, 2, 1, C.n);
  set(capi, 132, 50, C.n); set(capi, 135, 50, C.n); rect(capi, 133, 51, 2, 1, C.n);
  rect(capi, 121, 46, 2, 1, C.p);
  rect(capi, 146, 46, 2, 1, C.p);
  stamp(capi, dx, dy);
}

const TOMATO = [
  '........kk........', '.......kgk........', '....kk.kgk.kk.....', '...kggkkggkgGk....', '..kkkgGGgGGggkk...',
  '.kRRkkgGkgkkRRRk..', 'kRRrrRkkRkRRRRRRk.', 'kRwwrRRRRRRRRRRRRk', 'kRwrRRRRRRRRRRRRRk', 'kRwRRRRRRRRRRRRRRk',
  'kRRRRRRRRRRRRRRRdk', 'kRRRRRRRRRRRRRRRdk', 'kRRRRRRRRRRRRRRddk', '.kRRRRRRRRRRRRRddk', '.kdRRRRRRRRRRRdddk',
  '..kddRRRRRRRRdddk.', '...kkddddddddkk...', '.....kkkkkkkk.....',
];
const TC = { k: '#3a1f1a', R: '#d8463a', r: '#f07d6c', w: '#fde3d8', d: '#a8302a', g: '#4c8a3c', G: '#6fb04f' };

function drawTomato(x0, y0) {
  const L = layer();
  TOMATO.forEach((row, y) => [...row].forEach((ch, x) => TC[ch] && set(L, x0 + x, y0 + y, TC[ch])));
  stamp(L);
}

// A box with an ink outline
function box(x, y, w, h, fill, line = C.ink) {
  const L = layer();
  rect(L, x, y, w, h, fill);
  outline(L, line);
  stamp(L);
}

// Cells left empty stay transparent, so a wallpaper behind the canvas shows through
function render() {
  const ctx = document.getElementById('c').getContext('2d');
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (!grid[y][x]) continue;
      ctx.fillStyle = grid[y][x];
      ctx.fillRect(x * S, y * S, S, S);
    }
}
