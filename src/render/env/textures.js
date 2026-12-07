// Procedural textures for the arena (generated once at start-up, all original).
import * as THREE from 'three';
import { ARENA_PARAMS } from '../../sim/arena.js';
import { quadRing, V_LOWER } from './arenaMesh.js';
import { PAD_LOCS_BIG as BOOST_PADS_BIG, PAD_LOCS_SMALL as BOOST_PADS_SMALL } from '../../sim/const.js';

const { X, Y, RF, GW } = ARENA_PARAMS;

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

  const line = (w, col = 'rgba(255,255,255,0.92)') => { g.strokeStyle = col; g.lineWidth = w; g.lineCap = 'butt'; g.lineJoin = 'miter'; };
  const poly = (pts, close) => { g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); if (close) g.closePath(); };

  // full field-edge polygon at inset u (follows the octagon)
  const ring = (u) => {
    const q = quadRing(u);
    const quad = q.slice(0, q.length - 2);
    const pts = [];
    for (const p of quad) pts.push(p);
    for (let k = quad.length - 1; k >= 0; k--) pts.push([-quad[k][0], quad[k][1]]);
    for (let k = 0; k < quad.length; k++) pts.push([-quad[k][0], -quad[k][1]]);
    for (let k = quad.length - 1; k >= 0; k--) pts.push([quad[k][0], -quad[k][1]]);
    return pts;
  };
  const ringPath = (u, path = new Path2D()) => { ring(u).forEach((p, k) => (k ? path.lineTo(p[0], p[1]) : path.moveTo(p[0], p[1]))); path.closePath(); return path; };
  // glowing paint line: soft wide pass + bright core
  const glowLine = (pts, col, w) => {
    g.lineCap = 'round'; g.lineJoin = 'round';
    g.strokeStyle = col;
    g.globalAlpha = 0.22; g.lineWidth = w * 3.2; poly(pts); g.stroke();
    g.globalAlpha = 0.8; g.lineWidth = w; poly(pts); g.stroke();
    g.globalAlpha = 1;
  };
  const hexTiles = (r, fill, edge, edgeW, tint, tintCol) => {
    const w = Math.sqrt(3) * r;
    for (let row = -Math.ceil(Y / (1.5 * r)) - 1; row <= Math.ceil(Y / (1.5 * r)) + 1; row++) {
      for (let col = -Math.ceil(X / w) - 1; col <= Math.ceil(X / w) + 1; col++) {
        const cx = col * w + (row & 1 ? w / 2 : 0), cy = row * 1.5 * r;
        const pts = [];
        for (let k = 0; k < 6; k++) { const a = Math.PI / 6 + k * Math.PI / 3; pts.push([cx + (r - edgeW * 0.5) * Math.cos(a), cy + (r - edgeW * 0.5) * Math.sin(a)]); }
        g.fillStyle = fill; g.globalAlpha = 1; poly(pts, true); g.fill();
        g.strokeStyle = (tint && R() < tint) ? tintCol : edge; g.lineWidth = edgeW; g.stroke();
      }
    }
  };

  // --- team zones: thin glowing "circuit" lines in each half
  for (const team of [0, 1]) {
    const s = team === 0 ? -1 : 1;
    const light = TEAM_CSS_LIGHT[team];
    g.save();
    g.clip(ringPath(RF + 70));
    g.beginPath(); g.rect(-X, s > 0 ? 0 : -Y, 2 * X, Y); g.clip();
    g.globalAlpha = 1;
    // circuit lines: straight runs with 45-degree bends, mirrored left/right
    const Rl = rng(77 + team);
    for (let n = 0; n < 5; n++) {
      let x = 250 + Rl() * 2800, y = Y - 300 - Rl() * 900;
      const pts = [[x, y]];
      const segs = 3 + Math.floor(Rl() * 3);
      for (let k = 0; k < segs && y > 500; k++) {
        const run = 350 + Rl() * 900;
        if (k % 2 === 0) y -= run;
        else { const dx = (Rl() < 0.5 ? -1 : 1) * Math.min(run * 0.7, 600); x = Math.max(150, Math.min(X - 700, x + dx)); y -= Math.abs(dx); }
        y = Math.max(y, 450);
        pts.push([x, y]);
      }
      for (const sx of [-1, 1]) glowLine(pts.map((p) => [p[0] * sx, p[1] * s]), light, 16);
    }
    g.restore();
  }

  // --- dark hexagon-tiled aprons along the side walls near each corner, outlined in team colour
  {
    const inner = RF + 70 + 820;
    const apron = ringPath(RF + 70);
    ringPath(inner, apron);
    for (const team of [0, 1]) {
      const s = team === 0 ? -1 : 1;
      g.save();
      g.clip(apron, 'evenodd');
      g.beginPath();
      for (const sx of [-1, 1]) g.rect(sx > 0 ? 1350 : -X, s > 0 ? 1650 : -Y, X - 1350, Y - 1650);
      g.clip();
      hexTiles(210, '#23272e', '#3b424c', 16, 0.12, TEAM_PAINT[team]);
      // white lane dashes following the contour
      g.globalAlpha = 0.8; g.strokeStyle = '#e8ecf2'; g.lineWidth = 22; g.setLineDash([170, 150]);
      g.stroke(ringPath(RF + 70 + 420));
      g.setLineDash([]); g.globalAlpha = 1;
      g.restore();
      // team glow along the apron's inner edge
      g.save();
      g.beginPath();
      for (const sx of [-1, 1]) g.rect(sx > 0 ? 1350 : -X, s > 0 ? 1650 : -Y, X - 1350, Y - 1650);
      g.clip();
      g.lineCap = 'round';
      g.strokeStyle = TEAM_CSS_LIGHT[team];
      g.globalAlpha = 0.3; g.lineWidth = 80; g.stroke(ringPath(inner));
      g.globalAlpha = 0.95; g.lineWidth = 26; g.stroke(ringPath(inner));
      g.globalAlpha = 1;
      g.restore();
    }
  }

  // --- midline: light concrete strip from wall to wall with a dark hex platform at the centre
  g.save();
  g.clip(ringPath(RF + 70));
  g.fillStyle = '#9aa1a9'; g.fillRect(-X, -95, 2 * X, 190);
  g.fillStyle = 'rgba(255,255,255,0.85)'; g.fillRect(-X, -95, 2 * X, 14); g.fillRect(-X, 81, 2 * X, 14);
  g.setLineDash([120, 110]); line(14, 'rgba(255,255,255,0.75)'); poly([[-X, 0], [X, 0]]); g.stroke(); g.setLineDash([]);
  g.restore();
  const hexPts = (r, rot = 0) => { const p = []; for (let k = 0; k < 6; k++) { const a = rot + k * Math.PI / 3; p.push([r * Math.cos(a), r * Math.sin(a)]); } return p; };
  g.save();
  poly(hexPts(640), true); g.clip();
  hexTiles(105, '#262a31', '#3d444e', 10, 0, null);
  g.restore();
  for (const team of [0, 1]) {
    const s = team === 0 ? -1 : 1;
    g.save();
    g.beginPath(); g.rect(-2000, s > 0 ? 0 : -2000, 4000, 2000); g.clip();
    g.strokeStyle = TEAM_CSS_LIGHT[team]; g.lineJoin = 'round';
    g.globalAlpha = 0.3; g.lineWidth = 70; poly(hexPts(640), true); g.stroke();
    g.globalAlpha = 1; g.lineWidth = 22; poly(hexPts(640), true); g.stroke();
    g.restore();
  }
  // goal mouth strips
  for (const team of [0, 1]) {
    const s = team === 0 ? -1 : 1;
    g.fillStyle = TEAM_PAINT[team]; g.globalAlpha = 0.95;
    g.fillRect(-GW, s > 0 ? 5040 : -5120, 2 * GW, 80);
    g.globalAlpha = 1;
  }

  // --- white markings: field edge and a big dashed centre circle
  line(36); g.stroke(ringPath(RF + 70));
  line(22, 'rgba(255,255,255,0.8)'); g.setLineDash([160, 120]);
  g.beginPath(); g.arc(0, 0, 1180, 0, Math.PI * 2); g.stroke();
  g.setLineDash([]);
  // pad markings
  for (const p of BOOST_PADS_SMALL) {
    g.fillStyle = 'rgba(20,40,20,0.18)'; g.beginPath(); g.arc(p[0], p[1], 125, 0, Math.PI * 2); g.fill();
    line(10, 'rgba(255,255,255,0.4)'); g.beginPath(); g.arc(p[0], p[1], 125, 0, Math.PI * 2); g.stroke();
  }
  for (const p of BOOST_PADS_BIG) {
    g.fillStyle = 'rgba(30,30,20,0.35)'; g.beginPath(); g.arc(p[0], p[1], 260, 0, Math.PI * 2); g.fill();
    line(18, 'rgba(255,214,90,0.7)'); g.beginPath(); g.arc(p[0], p[1], 260, 0, Math.PI * 2); g.stroke();
  }

  // --- turf mask (canvas, 16 uu / px): 1 where the pitch is turf, painted lines included (Rocket
  // League paints its lines onto the grass), 0 on the hex aprons, the concrete midline, the centre
  // platform and under the boost pad pedestals. The 3D grass grows only here, and tapers off over
  // the mask's soft edge so it never ends in a wall of cut blades.
  const MPX = 16, MW = W * PX / MPX, MH = Hh * PX / MPX;
  const mk = canvas(MW, MH);
  {
    const m = mk.g;
    m.setTransform(1 / MPX, 0, 0, -1 / MPX, MW / 2, MH / 2);
    m.fillStyle = '#000'; m.fillRect(-X, -Y, 2 * X, 2 * Y);
    m.fillStyle = '#fff'; m.fill(ringPath(RF + 70));
    m.fillStyle = '#000';
    const inner = RF + 70 + 820;
    const apron = ringPath(RF + 70);
    ringPath(inner + 10, apron);
    for (const team of [0, 1]) {
      const s = team === 0 ? -1 : 1;
      m.save();
      m.beginPath();
      for (const sx of [-1, 1]) m.rect(sx > 0 ? 1350 : -X, s > 0 ? 1650 : -Y, X - 1350, Y - 1650);
      m.clip();
      m.fill(apron, 'evenodd');
      m.restore();
    }
    m.fillRect(-X, -105, 2 * X, 210);
    m.beginPath(); hexPts(655).forEach((p, i) => (i ? m.lineTo(p[0], p[1]) : m.moveTo(p[0], p[1]))); m.closePath(); m.fill();
    for (const p of BOOST_PADS_SMALL) { m.beginPath(); m.arc(p[0], p[1], 92, 0, Math.PI * 2); m.fill(); }
    for (const p of BOOST_PADS_BIG) { m.beginPath(); m.arc(p[0], p[1], 186, 0, Math.PI * 2); m.fill(); }
  }

  // --- lighting bake: floodlit centre falling off gently towards the ends, and occlusion where the
  // pitch meets the walls (the ramps block part of the sky and the floodlights there)
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'multiply';
  const fall = g.createRadialGradient(W / 2, Hh / 2, Hh * 0.12, W / 2, Hh / 2, Hh * 0.62);
  fall.addColorStop(0, '#ffffff'); fall.addColorStop(1, '#d6d6d6');
  g.fillStyle = fall; g.fillRect(0, 0, W, Hh);
  toSim();
  for (const [w, a] of [[520, 0.05], [380, 0.06], [260, 0.08], [160, 0.1], [80, 0.12]]) {
    line(w, `rgba(0,0,0,${a})`); g.stroke(ringPath(RF));
  }
  g.globalCompositeOperation = 'source-over';

  const map = finish(new THREE.CanvasTexture(c), renderer);

  // --- relief (bump map, 8 uu / px): bevelled hex plates in the corner aprons and the centre
  // platform, a raised concrete midline strip with grooved edges, raised paint on the field edge
  const HPX = 8, HW = W / 2, HHh = Hh / 2;
  const hm = heightCanvas(HW, HHh);
  const hg = hm.g;
  hg.setTransform(1 / HPX, 0, 0, -1 / HPX, HW / 2, HHh / 2);
  const hexPath = (cx, cy, r, rot = Math.PI / 6) => {
    const p = new Path2D();
    for (let k = 0; k <= 6; k++) { const a = rot + k * Math.PI / 3; const x = cx + r * Math.cos(a), y = cy + r * Math.sin(a); if (k) p.lineTo(x, y); else p.moveTo(x, y); }
    return p;
  };
  const hexRelief = (r, groove) => {
    hg.fillStyle = grey(150); hg.fillRect(-X, -Y, 2 * X, 2 * Y);
    const w = Math.sqrt(3) * r;
    for (let row = -Math.ceil(Y / (1.5 * r)) - 1; row <= Math.ceil(Y / (1.5 * r)) + 1; row++) {
      for (let col = -Math.ceil(X / w) - 1; col <= Math.ceil(X / w) + 1; col++) {
        strokeProfile(hg, hexPath(col * w + (row & 1 ? w / 2 : 0), row * 1.5 * r, r), groove, 45);
      }
    }
  };
  {
    const inner = RF + 70 + 820;
    const apron = ringPath(RF + 70);
    ringPath(inner, apron);
    for (const team of [0, 1]) {
      const sgn = team === 0 ? -1 : 1;
      hg.save();
      hg.clip(apron, 'evenodd');
      hg.beginPath();
      for (const sx of [-1, 1]) hg.rect(sx > 0 ? 1350 : -X, sgn > 0 ? 1650 : -Y, X - 1350, Y - 1650);
      hg.clip();
      hexRelief(210, 40);
      hg.restore();
    }
  }
  hg.save(); hg.clip(ringPath(RF + 70));
  hg.fillStyle = grey(160); hg.fillRect(-X, -95, 2 * X, 190);
  for (const y of [-95, 95]) strokeProfile(hg, (q) => { q.moveTo(-X, y); q.lineTo(X, y); }, 28, 60);
  hg.restore();
  hg.save(); hg.clip(hexPath(0, 0, 640, 0)); hexRelief(105, 26); hg.restore();
  strokeProfile(hg, hexPath(0, 0, 640, 0), 40, 50);
  strokeProfile(hg, ringPath(RF + 70), 40, 150);
  const bumpMap = heightTexture(hm.c, renderer, false);
  return { map, bumpMap, turfMask: mk.c };
}

// ------------------------------------------------------------------ lower wall
// One tile = 2048 uu along the wall (s) x V_LOWER (profile length, ramp + wall
// up to crossbar height). Returns {map, emissiveMap} for a team.
export const WALL_TILE = 2048;
function drawLowerWall(team) {
  const W = 1024, Hh = 400;
  const { c, g } = canvas(W, Hh);
  const e = canvas(W, Hh);
  const vy = (v) => Hh - (v / V_LOWER) * Hh; // canvas y for profile length v (v=0 at floor)
  const sx = (s) => (s / WALL_TILE) * W;
  const RAMP = Math.PI / 2 * RF; // 402
  const col = TEAM_CSS[team], light = TEAM_CSS_LIGHT[team];
  // ramp panel: light grey with soft gradient
  let gr = g.createLinearGradient(0, vy(0), 0, vy(RAMP));
  gr.addColorStop(0, '#9aa1ad'); gr.addColorStop(0.35, '#d5dae3'); gr.addColorStop(1, '#e6e9ef');
  g.fillStyle = gr; g.fillRect(0, vy(RAMP), W, vy(0) - vy(RAMP));
  // panel seams on the ramp
  g.strokeStyle = 'rgba(60,70,90,0.35)'; g.lineWidth = 2;
  for (let s = 0; s < WALL_TILE; s += 256) { g.beginPath(); g.moveTo(sx(s), vy(0)); g.lineTo(sx(s), vy(RAMP)); g.stroke(); }
  for (const v of [130, 270]) { g.beginPath(); g.moveTo(0, vy(v)); g.lineTo(W, vy(v)); g.stroke(); }
  // vertical wall lower part
  gr = g.createLinearGradient(0, vy(RAMP), 0, vy(V_LOWER));
  gr.addColorStop(0, '#cfd4dd'); gr.addColorStop(1, '#aab1be');
  g.fillStyle = gr; g.fillRect(0, vy(V_LOWER), W, vy(RAMP) - vy(V_LOWER));
  // team trims (also emissive)
  const trims = [[RAMP - 10, RAMP + 26], [8, 22], [V_LOWER - 22, V_LOWER]];
  e.g.fillStyle = '#000'; e.g.fillRect(0, 0, W, Hh);
  for (const [a, b] of trims) {
    g.fillStyle = col; g.fillRect(0, vy(b), W, vy(a) - vy(b));
    e.g.fillStyle = light; e.g.fillRect(0, vy(b), W, vy(a) - vy(b));
  }
  // ad board band
  const A1 = V_LOWER - 30, A0 = A1 - 150;
  g.fillStyle = '#121828'; g.fillRect(0, vy(A1), W, vy(A0) - vy(A1));
  e.g.fillStyle = '#05070c'; e.g.fillRect(0, vy(A1), W, vy(A0) - vy(A1));
  const words = ['TURBO PITCH', '»»»', 'SUPERSONIC', '»»»'];
  const bw = W / words.length, bh = vy(A0) - vy(A1);
  for (let k = 0; k < words.length; k++) {
    const x0 = k * bw;
    // board frame
    g.fillStyle = k % 2 ? col : '#1b2338'; g.fillRect(x0 + 4, vy(A1) + 4, bw - 8, bh - 8);
    e.g.fillStyle = k % 2 ? col : '#0b0f1a'; e.g.globalAlpha = k % 2 ? 0.22 : 1; e.g.fillRect(x0 + 4, vy(A1) + 4, bw - 8, bh - 8); e.g.globalAlpha = 1;
    for (const ctx2 of [g, e.g]) {
      ctx2.fillStyle = k % 2 ? (ctx2 === g ? '#ffffff' : '#a0a4ac') : (ctx2 === g ? '#f2f4f8' : '#8a8e98');
      fitText(ctx2, words[k], x0 + bw / 2, vy(A1) + bh / 2 + 2, bw * 0.84, Math.round(bh * (k % 2 ? 0.8 : 0.5)));
    }
  }
  // height: recessed panel seams, raised team trims, an inset ad band with raised board frames
  const hm = heightCanvas(W, Hh);
  const hg = hm.g;
  for (let s = 0; s < WALL_TILE; s += 256) strokeProfile(hg, (q) => { q.moveTo(sx(s), vy(0)); q.lineTo(sx(s), vy(A0)); }, 9, 40);
  for (const v of [130, 270]) strokeProfile(hg, (q) => { q.moveTo(0, vy(v)); q.lineTo(W, vy(v)); }, 9, 40);
  for (const [a, b] of trims) {
    hg.fillStyle = grey(150); hg.fillRect(0, vy(b), W, vy(a) - vy(b));
    hg.fillStyle = grey(176); hg.fillRect(0, vy(b) + 2, W, vy(a) - vy(b) - 4);
  }
  hg.fillStyle = grey(70); hg.fillRect(0, vy(A1), W, vy(A0) - vy(A1));
  for (let k = 0; k < words.length; k++) {
    const x0 = k * bw;
    hg.fillStyle = grey(110); hg.fillRect(x0 + 4, vy(A1) + 4, bw - 8, bh - 8);
    hg.fillStyle = grey(92); hg.fillRect(x0 + 10, vy(A1) + 10, bw - 20, bh - 20);
  }
  return { c, e: e.c, h: hm.c, W, Hh };
}

// Atlas with both teams: v in [0, 0.5] = blue wall, [0.5, 1] = orange wall
// (u = s / WALL_TILE, v = (team + profileLength / V_LOWER) / 2).
export function makeLowerWallAtlas(renderer) {
  const parts = [drawLowerWall(0), drawLowerWall(1)];
  const W = parts[0].W, Hh = parts[0].Hh;
  const A = canvas(W, Hh * 2), E = canvas(W, Hh * 2), B = canvas(W, Hh * 2);
  // canvas top = v 1 (flipY): orange on top, blue below
  A.g.drawImage(parts[1].c, 0, 0); A.g.drawImage(parts[0].c, 0, Hh);
  E.g.drawImage(parts[1].e, 0, 0); E.g.drawImage(parts[0].e, 0, Hh);
  B.g.drawImage(parts[1].h, 0, 0); B.g.drawImage(parts[0].h, 0, Hh);
  const map = finish(new THREE.CanvasTexture(A.c), renderer, { repeat: true });
  const emissiveMap = finish(new THREE.CanvasTexture(E.c), renderer, { repeat: true });
  const bumpMap = heightTexture(B.c, renderer);
  map.wrapT = emissiveMap.wrapT = bumpMap.wrapT = THREE.ClampToEdgeWrapping;
  return { map, emissiveMap, bumpMap };
}

// ------------------------------------------------------------------ glass hex grid
// Tile = sqrt(3)*a x 3a with hex radius a (pointy-top). RGBA: white lines, alpha.
export const HEX_A = 260;
export function makeHexTexture(renderer) {
  const W = 256, Hh = Math.round(W * 3 / Math.sqrt(3)); // 443
  const { c, g } = canvas(W, Hh);
  const a = Hh / 3; // px
  g.clearRect(0, 0, W, Hh);
  g.fillStyle = 'rgba(255,255,255,0.17)'; g.fillRect(0, 0, W, Hh);
  g.strokeStyle = 'rgba(255,255,255,1)'; g.lineWidth = 2.2;
  const hex = (cx, cy) => {
    g.beginPath();
    for (let i = 0; i <= 6; i++) {
      const ang = Math.PI / 6 + i * Math.PI / 3;
      const x = cx + a * Math.cos(ang), y = cy + a * Math.sin(ang);
      if (i) g.lineTo(x, y); else g.moveTo(x, y);
    }
    g.stroke();
  };
  const w = Math.sqrt(3) * a;
  for (let row = -1; row <= 3; row++) for (let col = -1; col <= 2; col++) hex(col * w + (row & 1 ? w / 2 : 0), row * 1.5 * a);
  const t = finish(new THREE.CanvasTexture(c), renderer, { repeat: true });
  return t;
}

// ------------------------------------------------------------------ goal floor
// Tileable hex floor: dark base, white hex lines (tinted per team by vertex colour /
// emissive). 9 hex columns x 10 rows per tile.
export function makeGoalFloorTexture(renderer) {
  const W = 250, Hh = 240;
  const { c, g } = canvas(W, Hh);
  g.fillStyle = '#16191f'; g.fillRect(0, 0, W, Hh);
  g.strokeStyle = 'rgba(255,255,255,0.75)'; g.lineWidth = 2.5;
  const w = W / 9, a = w / Math.sqrt(3), rh = Hh / 10;
  for (let row = -1; row <= 10; row++) for (let col = -1; col <= 9; col++) {
    const cx = col * w + (row & 1 ? w / 2 : 0), cy = row * rh;
    g.beginPath();
    for (let i = 0; i <= 6; i++) { const ang = Math.PI / 6 + i * Math.PI / 3; const x = cx + a * 0.9 * Math.cos(ang), y = cy + a * 0.9 * Math.sin(ang); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
    g.stroke();
  }
  // height: raised hex plates with bevelled grooves between them
  const hm = heightCanvas(W, Hh, 165);
  for (let row = -1; row <= 10; row++) for (let col = -1; col <= 9; col++) {
    const cx = col * w + (row & 1 ? w / 2 : 0), cy = row * rh;
    strokeProfile(hm.g, (q) => { for (let i = 0; i <= 6; i++) { const ang = Math.PI / 6 + i * Math.PI / 3; const x = cx + a * 0.9 * Math.cos(ang), y = cy + a * 0.9 * Math.sin(ang); if (i) q.lineTo(x, y); else q.moveTo(x, y); } }, 7, 40);
  }
  return { map: finish(new THREE.CanvasTexture(c), renderer, { repeat: true }), bumpMap: heightTexture(hm.c, renderer) };
}

// ------------------------------------------------------------------ stands
// Seat rows (tileable along the stand): concrete steps with coloured seats.
export function makeSeatTexture(renderer) {
  const W = 256, Hh = 256;
  const { c, g } = canvas(W, Hh);
  const R = rng(7);
  const rows = 8;
  for (let r = 0; r < rows; r++) {
    const y0 = r * Hh / rows;
    g.fillStyle = '#5d6270'; g.fillRect(0, y0, W, Hh / rows);
    g.fillStyle = '#7b8190'; g.fillRect(0, y0, W, 4);
    for (let s = 0; s < 16; s++) {
      g.fillStyle = R() < 0.5 ? '#2b3b6e' : '#3a466f';
      g.fillRect(s * 16 + 2, y0 + 8, 12, Hh / rows - 14);
    }
  }
  // height: each row a step (ramping up towards its front edge), seat backs standing proud
  const hm = heightCanvas(W, Hh);
  for (let r = 0; r < rows; r++) {
    const y0 = r * Hh / rows, rhh = Hh / rows;
    const gr = hm.g.createLinearGradient(0, y0, 0, y0 + rhh);
    gr.addColorStop(0, grey(190)); gr.addColorStop(0.15, grey(150)); gr.addColorStop(1, grey(70));
    hm.g.fillStyle = gr; hm.g.fillRect(0, y0, W, rhh);
    for (let k = 0; k < 16; k++) { hm.g.fillStyle = grey(200); hm.g.fillRect(k * 16 + 3, y0 + 8, 10, 6); }
  }
  return { map: finish(new THREE.CanvasTexture(c), renderer, { repeat: true }), bumpMap: heightTexture(hm.c, renderer) };
}

// Banner / ad board for stand fascias (one tile = 4 boards)
export function makeFasciaTexture(renderer) {
  const W = 4096, Hh = 128;
  const { c, g } = canvas(W, Hh);
  const words = ['TURBO PITCH', 'BOOST', 'AERIAL', 'KICKOFF', 'TURBO PITCH', 'DEMO', 'OVERTIME', 'SAVE!'];
  const bw = W / words.length;
  for (let k = 0; k < words.length; k++) {
    g.fillStyle = ['#152040', '#0f1626', '#1c1c2a', '#101a33'][k % 4]; g.fillRect(k * bw, 0, bw, Hh);
    g.fillStyle = k % 3 === 1 ? '#ffb347' : (k % 3 === 2 ? '#7fb2ff' : '#ffffff');
    fitText(g, words[k], k * bw + bw / 2, Hh / 2 + 3, bw * 0.86, Math.round(Hh * 0.5));
    g.fillStyle = '#000'; g.fillRect(k * bw, 0, 2, Hh);
  }
  return finish(new THREE.CanvasTexture(c), renderer, { repeat: true });
}

// Structure panels / roof trusses: one tile = 1000 x 1000 uu. Light panels,
// a heavy beam along v (radial truss), lighter cross beams and seams.
export function makePanelTexture(renderer) {
  const N = 256;
  const { c, g } = canvas(N, N);
  const R = rng(55);
  g.fillStyle = '#d8dade'; g.fillRect(0, 0, N, N);
  for (let i = 0; i < 400; i++) { g.fillStyle = `rgba(0,0,0,${R() * 0.04})`; g.fillRect(R() * N, R() * N, 4 + R() * 20, 4 + R() * 20); }
  g.fillStyle = '#9a9ea8';
  for (let k = 0; k < 4; k++) g.fillRect(0, k * N / 4, N, 2);
  for (let k = 0; k < 8; k++) g.fillRect(k * N / 8, 0, 2, N);
  // main truss beam
  g.fillStyle = '#5d626d'; g.fillRect(0, 0, 18, N);
  g.fillStyle = '#787d88'; g.fillRect(18, 0, 4, N);
  // truss diagonals
  g.strokeStyle = '#6a6f7a'; g.lineWidth = 3;
  for (let k = 0; k < 4; k++) { g.beginPath(); g.moveTo(0, k * N / 4); g.lineTo(18, k * N / 4 + N / 8); g.lineTo(0, (k + 1) * N / 4); g.stroke(); }
  // cross beam
  g.fillStyle = '#80858f'; g.fillRect(0, N / 2 - 4, N, 8);
  // height: panel seams recessed, truss beam and cross beam standing out
  const hm = heightCanvas(N, N);
  for (let k = 0; k < 4; k++) strokeProfile(hm.g, (q) => { q.moveTo(0, k * N / 4 + 1); q.lineTo(N, k * N / 4 + 1); }, 6, 50);
  for (let k = 0; k < 8; k++) strokeProfile(hm.g, (q) => { q.moveTo(k * N / 8 + 1, 0); q.lineTo(k * N / 8 + 1, N); }, 6, 50);
  hm.g.fillStyle = grey(230); hm.g.fillRect(0, 0, 18, N);
  hm.g.fillStyle = grey(200); hm.g.fillRect(0, N / 2 - 4, N, 8);
  return { map: finish(new THREE.CanvasTexture(c), renderer, { repeat: true }), bumpMap: heightTexture(hm.c, renderer) };
}
