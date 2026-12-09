// Screen theme of the DFH-style stadium: "Sunhaven Park", home of the Summer Cup. A sunny classic
// pro-league bowl on a summer afternoon (blue sky, cypress trees, flags), so its screens are
// daylight screens: high-key full-colour art (sky blue, sun yellow, cream, navy ink) instead of
// text on black, which reads as switched off against a bright sky. Its sponsors are local summer
// businesses with LED-art logos and little animated ads; Sunny, a sun in sunglasses, is the
// venue's mascot. Everything here is invented (no real brands). MANUAL.md §9.
//
// Logos draw into the s x s square at (x, y); t = seconds since the ad started (intro animation
// over the first ~0.8 s, then settled). Decor draws the ad's moving background into (x, y, w, h).

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
// overshoot ease for pop-ins (ease-out-back): 0 -> ~1.1 -> 1 over `dur` seconds
const pop = (t, dur = 0.45) => { const k = clamp01(t / dur) - 1; return 1 + 2.70158 * k * k * k + 1.70158 * k * k; };
const settled = (t) => (t === Infinity || t > 1e6 ? 1e6 : t);

// colours of the venue
export const C = Object.freeze({
  navy: 0x0b2350, navy2: 0x14469c, sky: 0x1f86ec, skyLight: 0x8fd0ff, sun: 0xffc21a, sunLight: 0xffe27a,
  orange: 0xff9a1f, cream: 0xfff4dc, coral: 0xff5a47, mint: 0x2fd3a0, white: 0xffffff, ink: 0x1a1f2e,
  grass: 0x3fae3a, red: 0xe3261c, purple: 0x5b1fa8, pink: 0xff4fd8, gelato: 0xffd6e6, cone: 0xd99a4e,
});

// ------------------------------------------------------------------ shared art
// sun rays: n wedges round (cx, cy) out to radius R, turned by `rot`
function rays(S, cx, cy, r0, R, n, rot, col, width = 0.5) {
  const half = Math.PI / n * width;
  for (let i = 0; i < n; i++) {
    const a = rot + i * Math.PI * 2 / n;
    S.poly([
      cx + Math.cos(a - half) * r0, cy + Math.sin(a - half) * r0,
      cx + Math.cos(a - half) * R, cy + Math.sin(a - half) * R,
      cx + Math.cos(a + half) * R, cy + Math.sin(a + half) * R,
      cx + Math.cos(a + half) * r0, cy + Math.sin(a + half) * r0,
    ], col);
  }
}

// Sunny, the mascot: a sun in sunglasses. mood: idle | cheer | shock | sad
export function sunny(S, cx, cy, r, t = 0, mood = 'idle') {
  t = settled(t);
  const cheer = mood === 'cheer';
  const n = 12, rot = t * (cheer ? 1.2 : 0.35);
  const len = r * (cheer ? 1.5 + 0.1 * Math.sin(t * 14) : 1.42);
  for (let i = 0; i < n; i++) {
    const a = rot + i * Math.PI * 2 / n;
    const a0 = a - 0.14, a1 = a + 0.14;
    S.poly([cx + Math.cos(a0) * r * 0.9, cy + Math.sin(a0) * r * 0.9, cx + Math.cos(a) * len, cy + Math.sin(a) * len,
      cx + Math.cos(a1) * r * 0.9, cy + Math.sin(a1) * r * 0.9], i % 2 ? C.orange : C.sun);
  }
  S.disc(cx, cy, r, C.orange);
  S.disc(cx, cy, r * 0.93, C.sun);
  S.disc(cx - r * 0.22, cy - r * 0.25, r * 0.45, C.sunLight, 0.55);
  // cheeks
  S.disc(cx - r * 0.55, cy + r * 0.22, r * 0.14, C.coral, 0.75);
  S.disc(cx + r * 0.55, cy + r * 0.22, r * 0.14, C.coral, 0.75);
  // sunglasses (pushed up when shocked)
  const gy = cy - r * (mood === 'shock' ? 0.42 : 0.16);
  for (const sx of [-1, 1]) {
    const x0 = cx + sx * r * 0.06, x1 = cx + sx * r * 0.62;
    S.poly([x0, gy - r * 0.16, x1, gy - r * 0.18, x1 - sx * r * 0.06, gy + r * 0.14, x0 + sx * r * 0.04, gy + r * 0.16], C.ink);
    S.line(x0 + sx * r * 0.14, gy - r * 0.07, x0 + sx * r * 0.3, gy - r * 0.11, Math.max(1, r * 0.05), C.white);
  }
  S.rect(cx - r * 0.08, gy - r * 0.14, r * 0.16, Math.max(1, r * 0.07), C.ink);
  // mouth
  const my = cy + r * 0.38, mw = r * 0.36, th = Math.max(1, r * 0.09);
  if (cheer) {
    S.poly([cx - mw, my - r * 0.1, cx + mw, my - r * 0.1, cx + mw * 0.55, my + r * 0.24, cx - mw * 0.55, my + r * 0.24], 0x8a2b12);
    S.ellipse(cx, my + r * 0.14, mw * 0.4, r * 0.08, C.coral);
  } else if (mood === 'shock') S.ellipse(cx, my + r * 0.05, r * 0.14, r * 0.18, 0x8a2b12);
  else if (mood === 'sad') S.ring(cx, my + r * 0.3, mw - th, mw, 0x8a2b12, Math.PI + 0.55, 2 * Math.PI - 0.55);
  else S.ring(cx, my - r * 0.2, mw - th, mw, 0x8a2b12, 0.5, Math.PI - 0.5);
}

// the venue badge: a sun rising over the sea, in a round frame
function venueLogo(S, x, y, s, t = 0) {
  t = settled(t);
  const cx = x + s / 2, cy = y + s / 2, r = s * 0.48, ri = r * 0.88;
  const k = smooth(0, 0.6, t);
  S.disc(cx, cy, r, C.navy);
  S.disc(cx, cy, ri, C.sky);
  // the sun rises on the intro
  const sy = cy + r * 0.12 + (1 - k) * r * 0.5;
  rays(S, cx, sy, r * 0.3, r * 0.74, 10, -Math.PI / 2 + t * 0.15, C.sunLight, 0.45);
  S.disc(cx, sy, r * 0.32, C.sun);
  // sea: the lower segment of the badge, with a line of surf
  const y0 = Math.round(cy + r * 0.2);
  for (let yy = y0; yy < cy + ri; yy++) {
    const dy = yy + 0.5 - cy, hw = Math.sqrt(Math.max(0, ri * ri - dy * dy));
    S.rect(Math.round(cx - hw), yy, Math.round(2 * hw), 1, C.navy2);
  }
  for (let i = -2; i <= 2; i++) S.ellipse(cx + i * r * 0.3, y0, r * 0.13, Math.max(1, r * 0.05), C.cream);
}

// ------------------------------------------------------------------ sponsors
// Each: name, tagline, colours (bg, fg = wordmark, accent), shadow (wordmark drop shadow), logo, decor.

// lemon slice that spins in
function lemonLogo(S, x, y, s, t) {
  t = settled(t);
  const cx = x + s / 2, cy = y + s / 2, r = s * 0.47 * Math.min(1.08, pop(t));
  const rot = (1 - smooth(0, 0.8, t)) * 4 + 0.2;
  S.disc(cx, cy, r, 0xe0a200);
  S.disc(cx, cy, r * 0.88, C.cream);
  S.disc(cx, cy, r * 0.8, 0xffe04a);
  for (let i = 0; i < 8; i++) {
    const a = rot + i * Math.PI / 4;
    S.line(cx, cy, cx + Math.cos(a) * r * 0.8, cy + Math.sin(a) * r * 0.8, Math.max(1, s * 0.045), C.cream);
  }
  S.disc(cx, cy, r * 0.13, C.cream);
  // leaf
  S.poly([cx + r * 0.45, cy - r * 0.8, cx + r * 1.05, cy - r * 1.1, cx + r * 0.8, cy - r * 0.55], 0x2fb84a);
}
function bubblesDecor(S, x, y, w, h, t) {
  for (let i = 0; i < Math.max(4, Math.round(w / (h * 0.6))); i++) {
    const sp = 0.25 + (i * 37 % 10) / 20;
    const bx = x + ((i * 0.618) % 1) * w;
    const by = y + h - (((t * sp + i * 0.37) % 1.2) * h * 1.1);
    const br = Math.max(1.5, h * (0.04 + (i % 3) * 0.02));
    S.ring(bx, by, br * 0.6, br, 0xfff3b0);
  }
}

// berries + bolt
function berryLogo(S, x, y, s, t) {
  t = settled(t);
  const cx = x + s / 2, cy = y + s / 2;
  const b = [[-0.2, 0.12], [0.2, 0.12], [0, -0.16]];
  b.forEach(([dx, dy], i) => {
    const k = Math.min(1.1, pop(t - i * 0.12, 0.35));
    if (k <= 0) return;
    const r = s * 0.24 * k;
    S.disc(cx + dx * s, cy + dy * s + s * 0.05, r, 0x9a2fd8);
    S.disc(cx + dx * s - r * 0.3, cy + dy * s + s * 0.05 - r * 0.3, r * 0.28, 0xe7b8ff);
  });
  S.poly([cx - s * 0.06, cy - s * 0.48, cx + s * 0.22, cy - s * 0.46, cx + s * 0.04, cy - s * 0.3], 0x2fb84a);
  if (t > 0.4) {
    const bx = cx + s * 0.18, by = cy - s * 0.1, k = s * 0.5;
    S.poly([bx, by - k * 0.45, bx - k * 0.32, by + k * 0.08, bx - k * 0.04, by + k * 0.08, bx - k * 0.14, by + k * 0.55,
      bx + k * 0.3, by - k * 0.05, bx + k * 0.02, by - k * 0.05, bx + k * 0.16, by - k * 0.45], C.sun);
  }
}
function streaksDecor(S, x, y, w, h, t) {
  const n = Math.max(5, Math.round(w / h * 1.6));
  for (let i = 0; i < n; i++) {
    const L = w * (0.08 + (i % 4) * 0.03);
    const sx = x + w - (((t * (0.5 + (i % 3) * 0.25) + i * 0.29) % 1.3) * (w + L));
    const sy = y + ((i * 0.381) % 1) * h;
    S.rect(sx, sy, L, Math.max(1, h * 0.03), 0x7a3ad0);
  }
}

// tyre that rolls in
function tyreLogo(S, x, y, s, t) {
  t = settled(t);
  const k = smooth(0, 0.7, t);
  const r = s * 0.47;
  const cx = x + s / 2 - (1 - k) * s * 1.6, cy = y + s / 2;
  const ang = -(1 - k) * s * 1.6 / r;
  S.disc(cx, cy, r, 0x23262d);
  for (let i = 0; i < 14; i++) {
    const a = ang + i * Math.PI * 2 / 14;
    S.line(cx + Math.cos(a) * r * 0.8, cy + Math.sin(a) * r * 0.8, cx + Math.cos(a) * r * 0.99, cy + Math.sin(a) * r * 0.99, Math.max(1, s * 0.07), 0x454a55);
  }
  S.disc(cx, cy, r * 0.58, 0x15171c);
  S.disc(cx, cy, r * 0.42, C.sun);
  S.disc(cx, cy, r * 0.12, 0x8a6400);
  for (let i = 0; i < 5; i++) {
    const a = ang + i * Math.PI * 2 / 5;
    S.disc(cx + Math.cos(a) * r * 0.27, cy + Math.sin(a) * r * 0.27, Math.max(1, r * 0.05), 0x8a6400);
  }
}
function treadDecor(S, x, y, w, h, t) {
  const band = Math.max(2, Math.round(h * 0.12)), step = Math.max(4, band * 2);
  const off = Math.floor(t * h * 0.6) % step;
  for (const yy of [y, y + h - band]) {
    S.rect(x, yy, w, band, 0x1c1e23);
    for (let xx = x - step + off; xx < x + w; xx += step) S.poly([xx, yy, xx + band, yy, xx + band * 2, yy + band, xx + band, yy + band], 0x34373f);
  }
}

// seagull gliding over the sun
function gullLogo(S, x, y, s, t) {
  t = settled(t);
  const cx = x + s / 2, cy = y + s / 2;
  S.disc(cx + s * 0.14, cy + s * 0.12, s * 0.3, C.sun);
  const k = smooth(0, 0.7, t);
  const gx = cx - (1 - k) * s, gy = cy - s * 0.06 - (1 - k) * s * 0.3;
  const flap = (1 - k) * Math.sin(t * 20) * s * 0.08;
  const w = Math.max(1.5, s * 0.09);
  S.line(gx - s * 0.42, gy - s * 0.02 + flap, gx - s * 0.2, gy - s * 0.16, w, C.white);
  S.line(gx - s * 0.2, gy - s * 0.16, gx, gy + s * 0.04, w, C.white);
  S.line(gx, gy + s * 0.04, gx + s * 0.2, gy - s * 0.16, w, C.white);
  S.line(gx + s * 0.2, gy - s * 0.16, gx + s * 0.42, gy - s * 0.02 + flap, w, C.white);
}
function cloudsDecor(S, x, y, w, h, t) {
  const n = Math.max(2, Math.round(w / (h * 2.2)));
  for (let i = 0; i < n; i++) {
    const cw = h * (0.5 + (i % 3) * 0.15);
    const cx = x + ((((i * 0.53) + t * 0.025 * (1 + (i % 2))) % 1.2) - 0.1) * w;
    const cy = y + h * (0.25 + ((i * 0.37) % 0.5));
    S.ellipse(cx, cy, cw * 0.5, cw * 0.16, 0x5fb2ff);
    S.ellipse(cx - cw * 0.15, cy - cw * 0.1, cw * 0.22, cw * 0.16, 0x5fb2ff);
    S.ellipse(cx + cw * 0.12, cy - cw * 0.12, cw * 0.18, cw * 0.14, 0x5fb2ff);
  }
}

// cone with scoops dropping in
function gelatoLogo(S, x, y, s, t) {
  t = settled(t);
  const cx = x + s / 2;
  const cy0 = y + s * 0.48;
  S.poly([cx - s * 0.22, cy0, cx + s * 0.22, cy0, cx, y + s * 0.98], C.cone);
  for (let i = 1; i < 4; i++) {
    S.line(cx - s * 0.22 + i * s * 0.11, cy0, cx - s * 0.04 + i * s * 0.05, cy0 + s * 0.28, Math.max(1, s * 0.025), 0xb07434);
  }
  const drops = [[0xff8fb8, 0.22, 0.4, 0], [0x7fe8c6, 0.2, 0.2, 0.18], [C.red, 0.07, 0.03, 0.34]];
  for (const [col, r, oy, delay] of drops) {
    const k = smooth(delay, delay + 0.35, t);
    if (t < delay) continue;
    const yy = y + s * oy - (1 - k) * s * 0.6;
    S.disc(cx, yy + s * r * 0.3, s * r, col);
    if (r > 0.1) S.disc(cx - s * r * 0.35, yy, s * r * 0.3, 0xffffff, 0.45);
  }
}
function sprinklesDecor(S, x, y, w, h, t) {
  const cols = [0xff5a8a, 0x2fd3a0, 0xffc21a, 0x6aa8ff];
  const n = Math.round(w * h / Math.max(40, h * h * 0.05));
  for (let i = 0; i < Math.min(n, 140); i++) {
    const px = x + ((i * 0.618 + Math.floor(t * 2) * 0.05) % 1) * w, py = y + ((i * 0.377) % 1) * h;
    S.rect(px, py, Math.max(2, h * 0.04), Math.max(1, h * 0.015), cols[i % 4]);
  }
}

// insurance shield with a check that draws in
function shieldLogo(S, x, y, s, t) {
  t = settled(t);
  const cx = x + s / 2, k = Math.min(1.08, pop(t, 0.4));
  const w = s * 0.42 * k, top = y + s * 0.5 - s * 0.46 * k, bot = y + s * 0.5 + s * 0.48 * k;
  const sh = (o) => [cx - w + o, top + o, cx + w - o, top + o, cx + w - o, top + (bot - top) * 0.45, cx, bot - o * 1.3, cx - w + o, top + (bot - top) * 0.45];
  S.poly(sh(0), 0x0b3d91);
  S.poly(sh(Math.max(1, s * 0.07)), 0x2a7ff0);
  const ck = smooth(0.3, 0.8, t);
  const lw = Math.max(1.5, s * 0.1);
  const p0 = [cx - s * 0.18, y + s * 0.48], p1 = [cx - s * 0.04, y + s * 0.62], p2 = [cx + s * 0.2, y + s * 0.32];
  if (ck > 0) {
    const a = Math.min(1, ck * 2);
    S.line(p0[0], p0[1], p0[0] + (p1[0] - p0[0]) * a, p0[1] + (p1[1] - p0[1]) * a, lw, C.white);
    if (ck > 0.5) { const b = (ck - 0.5) * 2; S.line(p1[0], p1[1], p1[0] + (p2[0] - p1[0]) * b, p1[1] + (p2[1] - p1[1]) * b, lw, C.white); }
  }
}
function stripesDecor(S, x, y, w, h, t) {
  const p = Math.max(6, Math.round(h * 0.35)), off = Math.floor(t * 6) % p;
  for (let xx = x - h - p + off; xx < x + w; xx += p) S.poly([xx, y + h, xx + h, y, xx + h + p * 0.3, y, xx + p * 0.3, y + h], 0xe6edf7);
}

// pizza slice that drops in
function pizzaLogo(S, x, y, s, t) {
  t = settled(t);
  const k = smooth(0, 0.45, t);
  const bounce = t < 0.7 ? Math.abs(Math.sin(smooth(0.45, 0.7, t) * Math.PI)) * s * 0.06 : 0;
  const cx = x + s / 2, oy = y - (1 - k) * s * 0.8 - bounce;
  S.poly([cx - s * 0.42, oy + s * 0.1, cx + s * 0.42, oy + s * 0.1, cx, oy + s * 0.96], 0xffd04a);
  S.poly([cx - s * 0.46, oy + s * 0.03, cx + s * 0.46, oy + s * 0.03, cx + s * 0.42, oy + s * 0.2, cx - s * 0.42, oy + s * 0.2], C.cone);
  for (const [dx, dy] of [[-0.18, 0.34], [0.14, 0.38], [-0.02, 0.6], [0.0, 0.8]]) S.disc(cx + dx * s, oy + dy * s, s * 0.075, C.red);
  // steam
  if (t > 0.6) {
    const ph = (t * 0.8) % 1;
    for (const dx of [-0.2, 0.15]) S.line(cx + dx * s, oy - s * 0.05 - ph * s * 0.2, cx + dx * s + s * 0.05, oy - s * 0.2 - ph * s * 0.2, Math.max(1, s * 0.03), 0xffe9d0, 1 - ph);
  }
}
function ginghamDecor(S, x, y, w, h, t) {
  const c = Math.max(3, Math.round(h * 0.14)), band = c * 2;
  const off = Math.floor(t * 4) % (c * 2);
  for (const yy of [y, y + h - band]) {
    for (let j = 0; j < 2; j++) for (let xx = x - c * 2 + off; xx < x + w; xx += c) {
      if (((xx - off - x) / c + j) % 2 === 0) S.rect(xx, yy + j * c, c, c, 0xb81d15);
    }
  }
}

export const SPONSORS = [
  { id: 'sunnypop', name: 'SUNNY POP', tagline: 'SQUEEZE THE DAY', bg: C.sun, fg: C.navy, accent: 0x2fb84a, shadow: 0xfff3b0, logo: lemonLogo, decor: bubblesDecor },
  { id: 'gullwing', name: 'GULLWING AIR', tagline: 'FLY YOU TO THE SUN', bg: C.sky, fg: C.white, accent: C.sun, shadow: C.navy2, logo: gullLogo, decor: cloudsDecor },
  { id: 'rollo', name: 'ROLLO TYRES', tagline: 'STICKS TO WALLS', bg: 0x14161b, fg: C.sun, accent: C.white, shadow: 0x000000, logo: tyreLogo, decor: treadDecor },
  { id: 'scoops', name: 'SCOOPS GELATO', tagline: 'COOL DOWN, HOTSHOT', bg: C.gelato, fg: 0x8a2b4a, accent: C.mint, shadow: C.white, logo: gelatoLogo, decor: sprinklesDecor },
  { id: 'boostberry', name: 'BOOSTBERRY', tagline: '100% BOOST, 0% BRAKES', bg: C.purple, fg: C.white, accent: C.pink, shadow: 0x2a0a5e, logo: berryLogo, decor: streaksDecor },
  { id: 'demoguard', name: 'DEMOGUARD', tagline: 'COVERED RESPAWN TO RESPAWN', bg: 0xf4f7fb, fg: 0x0b3d91, accent: C.coral, shadow: 0xc9d6ea, logo: shieldLogo, decor: stripesDecor },
  { id: 'pitchside', name: 'PITCHSIDE PIZZA', tagline: 'HOT OFF THE WALL', bg: C.red, fg: C.cream, accent: C.sun, shadow: 0x7a0e08, logo: pizzaLogo, decor: ginghamDecor },
];

// sun-ray celebration backdrop
function sunBurst(S, x, y, w, h, t, c0, c1) {
  S.rect(x, y, w, h, c0);
  const cx = x + w / 2, cy = y + h * 0.55, R = Math.hypot(w, h);
  rays(S, cx, cy, 0, R, 14, t * 0.5, c1, 0.5);
}

export const DFH = {
  id: 'dfh',
  name: 'Sunhaven Park (DFH-style stadium, summer afternoon)',
  // daylight LED build: outdoor modules with big emitters (little visible gap) so bright art reads
  // as solid colour under the sun; pitch as kinds.js
  display: {
    jumbo: { fill: 0.66, round: 0.4 },
    tower: { fill: 0.7, round: 0.4 },
    ribbon: { fill: 0.72, round: 0.4 },
    board: { fill: 0.8, round: 0.35 },
    band: { fill: 0.8, round: 0.35 },
  },
  pal: {
    bg: C.navy, bg2: C.navy2, ink: C.white, inkDim: 0x9fb6dd, paper: C.cream, paperInk: C.navy,
    accent: C.sun, accent2: C.skyLight, hot: 0xfff2b0, gold: C.sun, red: 0xff4a3a, sky: C.sky,
  },
  brand: { name: 'TURBO PITCH', venue: 'SUNHAVEN PARK', league: 'SUMMER CUP', logo: venueLogo },
  sponsors: SPONSORS,
  tieIns: { replay: 'gullwing', demo: 'demoguard', bigHit: 'boostberry', save: 'scoops', epicSave: 'scoops', aerial: 'gullwing', clear: 'rollo', shot: 'pitchside', lastMinute: 'sunnypop' },
  copy: {
    save: ['SAVE!', 'DENIED!', 'NOT TODAY!'], epicSave: ['EPIC SAVE!', 'WHAT A STOP!'],
    demo: ['DEMOLISHED!', 'KABOOM!', 'WRECKED!'], shot: ['SHOT ON GOAL', 'TESTING THE KEEPER'],
    aerial: ['SKY HIGH!', 'AIRBORNE!'], clear: ['CLEARED!', 'OUT OF DANGER'], centre: ['CROSS!', 'INTO THE MIXER'],
    bigHit: ['SCORCHER!', 'ROCKET!'], lastMinute: ['FINAL MINUTE'], welcome: ['WELCOME TO SUNHAVEN PARK'],
    aerialGoal: ['AIR MAIL!'], longGoal: ['FROM DOWNTOWN!'], backwardsGoal: ['BACKWARDS!?'], equaliser: ['ALL SQUARE!'],
    chant: ['LET\'S GO {TEAM}!', '{TEAM}! {TEAM}!'], soon: ['KICKOFF SOON'],
  },
  italic: 0.2,
  burst: sunBurst,
  mascot: sunny,
};
