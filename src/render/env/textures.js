// Procedural textures for the arena (generated once at start-up, all original).
import * as THREE from 'three';
import { ARENA_PARAMS } from '../../sim/arena.js';
import { SHELL_PITCH_OUTLINE } from './soccarShell.js';
import { PAD_LOCS_BIG as BOOST_PADS_BIG, PAD_LOCS_SMALL as BOOST_PADS_SMALL } from '../../sim/const.js';

const { X, Y } = ARENA_PARAMS;

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return { c, g: c.getContext('2d') };
}

// deterministic PRNG
export function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function finish(tex, renderer, { srgb = true, repeat = false, aniso = true } = {}) {
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  if (repeat) { tex.wrapS = THREE.RepeatWrapping; tex.wrapT = THREE.RepeatWrapping; }
  if (aniso && renderer) tex.anisotropy = Math.min(16, renderer.capabilities.getMaxAnisotropy());
  tex.needsUpdate = true;
  return tex;
}

// Height maps for bump mapping: grey canvases (128 = surface level, brighter = raised), linear data.
function heightCanvas(w, h, level = 128) {
  const hc = canvas(w, h);
  hc.g.fillStyle = `rgb(${level},${level},${level})`; hc.g.fillRect(0, 0, w, h);
  return hc;
}
const grey = (v) => `rgb(${v},${v},${v})`;
// a soft groove / ridge along a path: wide faint strokes down to a narrow strong one (no blur filters)
function strokeProfile(g, path, width, level) {
  g.save(); g.lineCap = 'round'; g.lineJoin = 'round';
  for (const [f, a] of [[1, 0.25], [0.7, 0.35], [0.45, 0.6], [0.25, 1]]) {
    g.globalAlpha = a; g.strokeStyle = grey(level); g.lineWidth = width * f;
    if (path instanceof Path2D) g.stroke(path); else { g.beginPath(); path(g); g.stroke(); }
  }
  g.restore();
}
export function heightTexture(c, renderer, repeat = true) { return finish(new THREE.CanvasTexture(c), renderer, { srgb: false, repeat }); }

// draw text scaled to fit maxW
function fitText(g, text, x, y, maxW, size, weight = 'bold') {
  g.font = `${weight} ${size}px Arial, Helvetica, sans-serif`;
  const w = g.measureText(text).width;
  if (w > maxW) { size = Math.floor(size * maxW / w); g.font = `${weight} ${size}px Arial, Helvetica, sans-serif`; }
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, x, y);
}

export const TEAM_CSS = ['#2f78ff', '#ff7c1c'];
export const TEAM_PAINT = ['#2457c8', '#f27a1a']; // field paint
export const TEAM_CSS_LIGHT = ['#7fb2ff', '#ffb36e'];

// ------------------------------------------------------------------ field
// Canvas covers x in [-X, X], y in [-Y, Y] at 4 uu / px. Drawing is done in sim
// units through a transform (y up = towards the orange goal = canvas top).
export const STRIPE_W = 512, STRIPES = 20; // mowing stripes (uu); the floor shader uses the same layout
export function makeFieldTextures(renderer) {
  const PX = 4;
  const W = (2 * X) / PX, Hh = (2 * Y) / PX;
  const { c, g } = canvas(W, Hh);
  const R = rng(1337);
  const toSim = () => g.setTransform(1 / PX, 0, 0, -1 / PX, W / 2, Hh / 2);

  // --- turf base: mowing stripes across the pitch (parallel to the goal lines) + team-half tint.
  // This is the turf's base colour; the turf shader (env/turf.js) multiplies it by a dark-root to
  // light-tip ramp per blade, so it sits above the colour seen on screen. The albedo difference
  // between stripes is small: most of the stripe contrast comes from the view-dependent mowing sheen.
  g.setTransform(1, 0, 0, 1, 0, 0);
  toSim();
  for (let iy = -STRIPES / 2; iy < STRIPES / 2; iy++) {
    const light = (iy & 1) === 0;
    const team = iy < 0 ? 0 : 1;
    // olive green, like Rocket League's turf (a pure, bright green reads as plastic)
    let r = light ? 68 : 61, gg = light ? 86 : 77, b = light ? 62 : 56;
    if (team === 0) { r -= 2; b += 3; } else { r += 3; b -= 2; }
    g.fillStyle = `rgb(${r},${gg},${b})`;
    g.fillRect(-X, iy * STRIPE_W, 2 * X, STRIPE_W);
  }
  // low/medium-frequency mottling: tiny random canvases scaled up with smoothing
  // and overlaid (fast 2D-canvas primitives, no per-pixel JS loop)
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.imageSmoothingEnabled = true;
  g.globalCompositeOperation = 'overlay';
  for (const [mw, mh, alpha] of [[34, 42, 0.1], [150, 186, 0.05]]) {
    const m = canvas(mw, mh);
    const im = m.g.createImageData(mw, mh);
    for (let i = 0; i < mw * mh; i++) { const v = 128 + (R() - 0.5) * 120; im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = v; im.data[i * 4 + 3] = 255; }
    m.g.putImageData(im, 0, 0);
    g.globalAlpha = alpha;
    g.drawImage(m.c, 0, 0, W, Hh);
  }
  g.globalCompositeOperation = 'source-over';
  g.globalAlpha = 1;
  toSim();

  const line = (w, col = 'rgba(255,255,255,0.92)') => { g.strokeStyle = col; g.lineWidth = w; g.lineCap = 'butt'; g.lineJoin = 'round'; };
  const poly = (pts, close) => { g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); if (close) g.closePath(); };

  // The real pitch outline (where the floor meets the ramps; the goal lines), from the Soccar shell,
  // and offsets of it towards the centre
  const OUT = [];
  for (let i = 0; i < SHELL_PITCH_OUTLINE.length; i += 2) OUT.push([SHELL_PITCH_OUTLINE[i], SHELL_PITCH_OUTLINE[i + 1]]);
  const inset = (d) => OUT.map((p, i) => {
    const a = OUT[(i + OUT.length - 1) % OUT.length], b = OUT[(i + 1) % OUT.length];
    const n1 = norm([p[1] - a[1], -(p[0] - a[0])]), n2 = norm([b[1] - p[1], -(b[0] - p[0])]);
    const n = norm([n1[0] + n2[0], n1[1] + n2[1]]);
    const k = d / Math.max(0.5, n[0] * n1[0] + n[1] * n1[1]);
    return [p[0] - n[0] * k, p[1] - n[1] * k];          // outline is counter-clockwise: -n points in
  });
  function norm(v) { const l = Math.hypot(v[0], v[1]) || 1; return [v[0] / l, v[1] / l]; }
  const ringPath = (d, path = new Path2D()) => { inset(d).forEach((p, k) => (k ? path.lineTo(p[0], p[1]) : path.moveTo(p[0], p[1]))); path.closePath(); return path; };
  // every painted line or spot is also recorded here (path, width or null = filled, clip), so the
  // paint mask below marks exactly where paint covers the grass: the turf grows blades everywhere
  // else, team-coloured turf included
  const paint = [];
  const strokeP = (path, w, col, clip = null) => { g.save(); if (clip) g.clip(clip); line(w, col); g.stroke(path); g.restore(); paint.push([path, w, clip]); };
  const fillP = (path, col) => { g.fillStyle = col; g.fill(path); paint.push([path, null, null]); };
  const pathOf = (pts, close) => { const q = new Path2D(); pts.forEach((p, i) => (i ? q.lineTo(p[0], p[1]) : q.moveTo(p[0], p[1]))); if (close) q.closePath(); return q; };
  const circle = (x, y, r) => { const q = new Path2D(); q.arc(x, y, r, 0, Math.PI * 2); return q; };
  const BORDER = 150;                 // the white border line runs this far in from the floor's edge
  const ZONE = 3000;                  // team end zones: |y| beyond this
  const BOX = { hx: 2150, depth: 1350 };

  // --- team end zones: chevron stripes pointing at the goal, a goal box, a team line across
  for (const team of [0, 1]) {
    const s = team === 0 ? -1 : 1;
    const teamPaint = TEAM_PAINT[team], light = TEAM_CSS_LIGHT[team];
    g.save();
    g.clip(ringPath(BORDER));
    g.beginPath(); g.rect(-X, s > 0 ? ZONE : -Y, 2 * X, Y - ZONE); g.clip();
    // chevrons: bands of constant s*y + |x|
    g.fillStyle = teamPaint; g.globalAlpha = 0.8;
    for (let v = ZONE - 2600; v < Y + X; v += 720) {
      const va = v, vb = v + 340;
      poly([[-X, s * (va - X)], [0, s * va], [X, s * (va - X)], [X, s * (vb - X)], [0, s * vb], [-X, s * (vb - X)]], true);
      g.fill();
    }
    g.globalAlpha = 1;
    // goal box: solid, darker team paint with a light team edge
    g.fillStyle = team ? '#c85f12' : '#1c45a6'; g.globalAlpha = 0.82;
    g.fillRect(-BOX.hx, s > 0 ? Y - BOX.depth : -Y, 2 * BOX.hx, BOX.depth);
    g.globalAlpha = 1;
    g.restore();
    const box = new Path2D(); box.rect(-BOX.hx + 20, s > 0 ? Y - BOX.depth + 20 : -Y - 40, 2 * BOX.hx - 40, BOX.depth + 20);
    strokeP(box, 40, light, ringPath(BORDER));
    // team line across the pitch at the zone's edge
    strokeP(pathOf([[-X, s * ZONE], [X, s * ZONE]]), 46, light, ringPath(BORDER));
  }

  // --- white markings: border, midline, centre circle and spot
  const WHITE = 'rgba(255,255,255,0.92)';
  strokeP(ringPath(BORDER), 36, WHITE);
  strokeP(pathOf([[-X, 0], [X, 0]]), 36, WHITE, ringPath(BORDER));
  strokeP(circle(0, 0, 940), 32, WHITE);
  fillP(circle(0, 0, 46), WHITE);
  // pad markings (the dark discs are shaded turf, not paint)
  for (const p of BOOST_PADS_SMALL) {
    g.fillStyle = 'rgba(20,40,20,0.18)'; g.fill(circle(p[0], p[1], 125));
    strokeP(circle(p[0], p[1], 125), 10, 'rgba(255,255,255,0.45)');
  }
  for (const p of BOOST_PADS_BIG) {
    g.fillStyle = 'rgba(30,30,20,0.35)'; g.fill(circle(p[0], p[1], 260));
    strokeP(circle(p[0], p[1], 260), 18, 'rgba(255,214,90,0.75)');
  }

  // --- turf mask (canvas, 16 uu / px): 1 where the pitch is turf (Rocket League paints its markings
  // onto the grass), 0 beyond the pitch's edge and under the boost pad pedestals. The 3D grass grows
  // only here, and tapers off over the mask's soft edge so it never ends in a wall of cut blades.
  const MPX = 16, MW = W * PX / MPX, MH = Hh * PX / MPX;
  const mk = canvas(MW, MH);
  {
    const m = mk.g;
    m.setTransform(1 / MPX, 0, 0, -1 / MPX, MW / 2, MH / 2);
    m.fillStyle = '#000'; m.fillRect(-X, -Y, 2 * X, 2 * Y);
    m.fillStyle = '#fff'; m.fill(ringPath(40));
    m.fillStyle = '#000';
    for (const p of BOOST_PADS_SMALL) { m.beginPath(); m.arc(p[0], p[1], 92, 0, Math.PI * 2); m.fill(); }
    for (const p of BOOST_PADS_BIG) { m.beginPath(); m.arc(p[0], p[1], 186, 0, Math.PI * 2); m.fill(); }
  }
  // --- paint mask (same grid): 1 on turf (green or team-coloured), 0 where paint covers the blades
  const pk = canvas(MW, MH);
  {
    const m = pk.g;
    m.setTransform(1 / MPX, 0, 0, -1 / MPX, MW / 2, MH / 2);
    m.fillStyle = '#fff'; m.fillRect(-X, -Y, 2 * X, 2 * Y);
    m.strokeStyle = '#000'; m.fillStyle = '#000'; m.lineCap = 'butt'; m.lineJoin = 'round';
    for (const [path, w, clip] of paint) {
      m.save(); if (clip) m.clip(clip);
      if (w === null) m.fill(path); else { m.lineWidth = w; m.stroke(path); }
      m.restore();
    }
  }

  // --- lighting bake: a gentle falloff towards the ends, and occlusion where the pitch meets the
  // ramps (they block part of the sky there)
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'multiply';
  const fall = g.createRadialGradient(W / 2, Hh / 2, Hh * 0.12, W / 2, Hh / 2, Hh * 0.62);
  fall.addColorStop(0, '#ffffff'); fall.addColorStop(1, '#dcdcdc');
  g.fillStyle = fall; g.fillRect(0, 0, W, Hh);
  toSim();
  for (const [w, a] of [[520, 0.05], [380, 0.06], [260, 0.08], [160, 0.1], [80, 0.12]]) {
    line(w, `rgba(0,0,0,${a})`); g.stroke(ringPath(0));
  }
  g.globalCompositeOperation = 'source-over';

  const map = finish(new THREE.CanvasTexture(c), renderer);

  // --- relief (bump map, 8 uu / px): raised paint on the border line
  const HPX = 8, HW = W / 2, HHh = Hh / 2;
  const hm = heightCanvas(HW, HHh);
  const hg = hm.g;
  hg.setTransform(1 / HPX, 0, 0, -1 / HPX, HW / 2, HHh / 2);
  strokeProfile(hg, ringPath(BORDER), 40, 150);
  const bumpMap = heightTexture(hm.c, renderer, false);
  return { map, bumpMap, turfMask: mk.c, paintMask: pk.c };
}
