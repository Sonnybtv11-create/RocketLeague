// Content programs: what each display kind shows in each director state, drawn LED-for-LED into a
// Surface (raster.js). Pure JS. Timings and layouts are specified in MANUAL.md §5; keep the two in
// step.
//
// Each program is { fx(kind, st) -> FX, draw(c) }.
//   st  director state { id, t, data }
//   FX  { key, anim, same, split, scroll, flash, sweep, gain }
//       key    string describing the current picture; the surface is redrawn only when it changes
//       anim   true while the picture moves (adds the 30 Hz frame number to the key)
//       same   both team variants are identical (drawn once, copied)
//       split  loop kinds (ribbon, board): each LED shows the variant of its own half of the arena
//              (blue half = 0, orange half = 1); false = everyone shows variant 0
//       scroll loop kinds: content scroll speed, LEDs per second (content moves right -> left)
//       flash  0..1 white added to every LED (deliberate flashes)
//       sweep  null | { team, progress 0..1, mix 0..1 }: a team-colour wipe racing round the bowl
//              from the goal that was scored in (ribbons, boards, towers)
//       gain   brightness multiplier (1 = standard content level)
//   c   draw context { S, W, H, kind, t, d, v (variant = team of this end/half), P (palette) }
import { PAL } from './palette.js';
import { SMALL, MEDIUM, LARGE, DISPLAY, textWidth } from './fonts.js';
import { lerpRGB } from './raster.js';

export const FPS = 30;
const frameNo = (t) => Math.floor(t * FPS);
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const LOOP_KINDS = { ribbon: true, board: true };
export const isLoopKind = (k) => !!LOOP_KINDS[k];

// deterministic per-LED noise (sparkles, crackle) so frames are reproducible
function hash(x, y, f) {
  let h = (x * 374761393 + y * 668265263 + f * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// ------------------------------------------------------------------ layout helpers
// largest integer scale at which `str` fits in maxW x maxH
export function fitScale(font, str, maxW, maxH, spacing = 0, italic = 0) {
  const w1 = textWidth(font, str, 1, spacing) + (font.h - 1) * italic;
  return Math.max(1, Math.floor(Math.min(maxW / Math.max(1, w1), maxH / font.h)));
}
// safe margin: no content (other than floods and frames) closer than this to an edge
export const margin = (W, H) => Math.max(2, Math.round(Math.min(W, H) * 0.08));
// pick the face for a line of text that must be `h` LEDs tall at most: the DISPLAY face when there's
// room for 2-px strokes, else SMALL
function lineFont(h) { return h >= 16 ? DISPLAY : SMALL; }

function textFit(c, str, cx, cy, maxW, maxH, color, opts = {}) {
  const font = opts.font || lineFont(maxH);
  const s = opts.scale || fitScale(font, str, maxW, maxH, opts.spacing || 0, opts.italic || 0);
  const h = font.h * s;
  c.S.text(font, str, cx, Math.round(cy - h / 2), { scale: s, color, align: 'center', italic: opts.italic || 0, spacing: opts.spacing || 0, shadow: opts.shadow });
  return { s, h, w: textWidth(font, str, s, opts.spacing || 0) };
}

// diagonal stripes moving with time (team floods)
function stripes(c, c0, c1, period, speed, t, x = 0, y = 0, w = c.W, h = c.H) {
  const off = Math.floor(t * speed);
  for (let yy = 0; yy < h; yy++) {
    // runs along the row: stripe when ((x + y + off) mod period) < period/2
    const ph = ((yy + off) % period + period) % period;
    let xx = 0;
    while (xx < w) {
      const pos = (xx + ph) % period;
      const on = pos < period / 2;
      const run = Math.min(w - xx, on ? period / 2 - pos : period - pos);
      c.S.rect(x + xx, y + yy, run, 1, on ? c1 : c0);
      xx += run;
    }
  }
}

// ring of LED segments (countdown progress), lit = fraction of segments on
function ring(c, cx, cy, r, thick, segs, lit, onCol, offCol) {
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2 - Math.PI / 2;
    const on = i < Math.round(lit * segs);
    const col = on ? onCol : offCol;
    if (col === null) continue;
    const steps = Math.max(3, Math.round(r * 0.9 * Math.PI * 2 / segs));
    for (let k = 0; k < steps * 0.72; k++) {
      const a = a0 + (k / steps) * (Math.PI * 2 / segs);
      const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
      c.S.rect(Math.round(x - thick / 2), Math.round(y - thick / 2), thick, thick, col);
    }
  }
}

// chevrons ">" pointing in dir (+1 right, -1 left), height h, stroke t
function chevron(c, x, y, h, t, dir, col) {
  const half = Math.floor(h / 2);
  for (let i = 0; i < h; i++) {
    const d = i <= half ? i : h - 1 - i;
    const xx = dir > 0 ? x + d : x - d;
    c.S.rect(dir > 0 ? xx : xx - t + 1, y + i, t, 1, col);
  }
}

// repeating row of units across a loop surface: n units of exactly W/n LEDs (seamless wrap)
function units(W, want) { const n = Math.max(1, Math.round(W / want)); return { n, u: W / n }; }

function teamPal(i) { return PAL.team[i === 1 ? 1 : 0]; }
function clockStr(sec) {
  const s = Math.max(0, Math.ceil(sec - 1e-6));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function otStr(sec) {
  const s = Math.max(0, Math.floor(sec));
  return `+${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
const up = (s) => String(s || '').toUpperCase();

// horizontal reveal wipe used at program/segment starts: blacks out everything right of the front
// and draws a bright leading column
function wipe(c, t, dur, col = 0xffffff) {
  if (t >= dur) return;
  const x = Math.round(c.W * smooth(0, dur, t));
  c.S.rect(x, 0, c.W - x, c.H, 0x000000);
  c.S.rect(x, 0, Math.max(1, Math.round(c.W * 0.012)), c.H, col);
}

// ------------------------------------------------------------------ fictional sponsors
// Pure inventions (no real brands). Each draws one ad unit into (x, y, w, h).
const SPONSORS = [
  { name: 'NITRO COLA', bg: 0xc4121f, fg: 0xffffff, accent: 0xffd23a },
  { name: 'HEXA TYRES', bg: 0x111111, fg: 0xffd23a, accent: 0xffd23a },
  { name: 'VOLT ENERGY', bg: 0x0a1a06, fg: 0xa8ff3a, accent: 0xffffff },
  { name: 'SKYLINE AIR', bg: 0x0b2a5e, fg: 0xffffff, accent: 0x2ef2ff },
  { name: 'GRIDLOCK', bg: 0x2a0a3e, fg: 0xff3cc8, accent: 0xffffff },
  { name: 'APEX AUTO', bg: 0xf2f2f2, fg: 0x111111, accent: 0xc4121f },
];
function sponsorUnit(c, sp, x, y, w, h, t = 0) {
  c.S.rect(x, y, w, h, sp.bg);
  const m = Math.max(1, Math.round(h * 0.1));
  // accent bars top/bottom
  c.S.rect(x, y, w, m, sp.accent);
  c.S.rect(x, y + h - m, w, m, sp.accent);
  const font = h - 4 * m >= 16 ? DISPLAY : SMALL;
  textFit(c, sp.name, x + w / 2, y + h / 2, w - 6 * m, h - 4 * m, sp.fg, { font, italic: font === DISPLAY ? 0.25 : 0 });
}

// ================================================================== programs
const P = {};

// ------------------------------------------------------------------ attract / idle loop
// 24 s cycle: brand (6 s) -> sponsors (6 s) -> MAKE SOME NOISE (6 s) -> clap prompt (6 s)
const ATTRACT_SEG = 6;
function attractSeg(t) { const k = Math.floor(t / ATTRACT_SEG) % 4; return { k, ts: t - Math.floor(t / ATTRACT_SEG) * ATTRACT_SEG }; }

P.attract = {
  fx(kind, st) {
    const { k, ts } = attractSeg(st.t);
    const fp = st.data.freeplay ? 'fp' : '';
    if (LOOP_KINDS[kind]) {
      if (kind === 'board') {
        // boards: synced ad rotation, one ad per 3 s, wipe between
        const ad = Math.floor(st.t / 3) % SPONSORS.length;
        const at = st.t % 3;
        return { key: `att|b|${ad}|${at < 0.3 ? frameNo(at) : 'h'}`, anim: at < 0.3, same: true, split: false, scroll: 0 };
      }
      const anim = k >= 2;
      return { key: `att|r|${k}|${fp}|${anim ? frameNo(ts * 0.5) : ''}`, anim, same: k !== 0, split: k === 0, scroll: [45, 60, 140, 0][k] };
    }
    const anim = k !== 1 || ts < 0.5;
    return { key: `att|${k}|${fp}|${anim ? frameNo(ts) : ''}`, anim, same: k !== 0, split: false, scroll: 0 };
  },
  draw(c) {
    const { S, W, H, kind, t, d, v } = c;
    const { k, ts } = attractSeg(t);
    const tp = teamPal(v);
    if (kind === 'board') {
      const ad = Math.floor(t / 3) % SPONSORS.length;
      sponsorUnit(c, SPONSORS[ad], 0, 0, W, H);
      wipe(c, t % 3, 0.3);
      return;
    }
    if (kind === 'ribbon') {
      S.clear(PAL.night);
      if (k === 0) { // brand blocks in this half's team colour
        const { n, u } = units(W, Math.max(H * 6, 200));
        for (let i = 0; i < n; i++) {
          const x = Math.round(i * u), w = Math.round((i + 1) * u) - x;
          S.rect(x, 0, w, H, tp.deep);
          S.rect(x, 0, w, Math.max(1, H >> 4), tp.main); S.rect(x, H - Math.max(1, H >> 4), w, Math.max(1, H >> 4), tp.main);
          const label = d.freeplay ? (i % 2 ? 'FREE PLAY' : 'TURBO PITCH') : 'TURBO PITCH';
          textFit(c, label, x + w / 2, H / 2, w * 0.8, H * 0.6, i % 2 ? tp.light : PAL.white, { italic: 0.2 });
          chevron(c, x + 2, Math.round(H * 0.25), Math.round(H * 0.5), Math.max(1, H >> 4), 1, tp.main);
        }
      } else if (k === 1) {
        const { n, u } = units(W, Math.max(H * 5, 180));
        for (let i = 0; i < n; i++) { const x = Math.round(i * u); sponsorUnit(c, SPONSORS[i % SPONSORS.length], x, 0, Math.round((i + 1) * u) - x, H); }
      } else if (k === 2) {
        const { n, u } = units(W, Math.max(H * 9, 300));
        const f = Math.floor(ts * 4) % 2;
        for (let i = 0; i < n; i++) {
          const x = Math.round(i * u), w = Math.round((i + 1) * u) - x;
          S.rect(x, 0, w, H, (i + f) % 2 ? PAL.team[0].deep : PAL.team[1].deep);
          textFit(c, 'MAKE SOME NOISE!', x + w / 2, H / 2, w * 0.9, H * 0.62, (i + f) % 2 ? PAL.team[0].light : PAL.team[1].light, { italic: 0.2 });
        }
      } else {
        // level meter: bars bouncing to a 2 Hz clap beat
        const beat = Math.pow(1 - ((ts * 2) % 1), 2);
        const bw = Math.max(3, Math.round(H * 0.3));
        for (let x = 0, i = 0; x < W; x += bw + 2, i++) {
          const lvl = 0.25 + 0.75 * beat * (0.55 + 0.45 * Math.sin(i * 0.7 + ts * 3));
          const bh = Math.round(H * 0.85 * lvl);
          for (let yy = 0; yy < bh; yy += 2) {
            const fy = yy / (H * 0.85);
            S.rect(x, H - 2 - yy, bw, 1, fy > 0.75 ? PAL.red : fy > 0.5 ? PAL.yellow : PAL.lime);
          }
        }
        const { n, u } = units(W, Math.max(H * 7, 260));
        for (let i = 0; i < n; i++) textFit(c, 'CLAP! CLAP!', Math.round(i * u + u / 2), H / 2, u * 0.7, H * 0.5, PAL.white, { shadow: 0x000000 });
      }
      return;
    }
    // jumbo / tower
    S.clear(PAL.night);
    const tall = kind === 'tower' || H > W;
    if (k === 0) {
      // brand: dark navy, slow diagonal sheen, TURBO / PITCH stacked with team bars
      stripes(c, 0x050914, 0x081022, Math.max(8, Math.round(W / 16)), 6, t);
      const m = margin(W, H);
      const l1 = d.freeplay ? 'FREE PLAY' : 'TURBO';
      const l2 = d.freeplay ? 'TURBO PITCH' : 'PITCH';
      const r1 = textFit(c, l1, W / 2, H * (tall ? 0.33 : 0.36), W - 2 * m, H * (tall ? 0.18 : 0.34), PAL.white, { italic: tall ? 0 : 0.3, shadow: PAL.team[0].dark });
      const r2 = textFit(c, l2, W / 2, H * (tall ? 0.6 : 0.7), W - 2 * m, H * (tall ? 0.12 : 0.2), PAL.team[1].light, { italic: tall ? 0 : 0.3 });
      const by = Math.round(H * (tall ? 0.46 : 0.555));
      const bh = Math.max(2, Math.round(r1.s * 1.5));
      const bw = Math.round(Math.min(W - 2 * m, r1.w) / 2);
      S.rect(W / 2 - bw, by, bw - 1, bh, PAL.team[0].main);
      S.rect(W / 2 + 1, by, bw, bh, PAL.team[1].main);
      // glint: a bright column sweeping over everything lit
      const gx = Math.round(((ts * 0.45) % 1.4 - 0.2) * W);
      for (let x = gx; x < gx + Math.max(2, W >> 6); x++) {
        if (x < 0 || x >= W) continue;
        for (let y = 0; y < H; y++) { const p = S.get(x, y); if (p & 0xc0c0c0) S.px(x, y, lerpRGB(p, 0xffffff, 0.75)); }
      }
      void r2;
      wipe(c, ts, 0.35, PAL.team[0].glow);
    } else if (k === 1) {
      const sp = SPONSORS[Math.floor(t / (ATTRACT_SEG * 4)) % 3 * 2 + (tall ? 1 : 0)];
      sponsorUnit(c, sp, 0, 0, W, H);
      wipe(c, ts, 0.35);
    } else if (k === 2) {
      // MAKE SOME NOISE: flashing team halves + a crowd meter that fills
      const f = Math.floor(ts * 3) % 2;
      S.rect(0, 0, W >> 1, H, f ? PAL.team[0].deep : PAL.team[0].dark);
      S.rect(W >> 1, 0, W - (W >> 1), H, f ? PAL.team[1].dark : PAL.team[1].deep);
      const m = margin(W, H);
      textFit(c, 'MAKE', W / 2, H * 0.2, W - 2 * m, H * 0.17, PAL.white, { italic: tall ? 0 : 0.25, shadow: 0 });
      textFit(c, 'SOME', W / 2, H * 0.4, W - 2 * m, H * 0.17, PAL.white, { italic: tall ? 0 : 0.25, shadow: 0 });
      textFit(c, 'NOISE!', W / 2, H * 0.62, W - 2 * m, H * 0.22, f ? PAL.yellow : PAL.white, { italic: tall ? 0 : 0.25, shadow: 0 });
      // meter
      const mw = W - 4 * m, mh = Math.max(3, Math.round(H * 0.07)), mx = 2 * m, my = Math.round(H * 0.84);
      S.frame(mx - 2, my - 2, mw + 4, mh + 4, 1, PAL.grey);
      const lvl = clamp01(ts / 5) * (0.9 + 0.1 * Math.sin(ts * 20));
      const seg = Math.max(2, Math.round(mh * 0.8));
      for (let x = 0; x < mw * lvl; x += seg + 1) S.rect(mx + x, my, seg, mh, x / mw > 0.8 ? PAL.red : x / mw > 0.55 ? PAL.yellow : PAL.lime);
      wipe(c, ts, 0.3);
    } else {
      // clap prompt: pulsing hands on the beat
      const beat = Math.floor(ts * 2) % 2;
      S.clear(beat ? 0x0d0d18 : PAL.night);
      const m = margin(W, H);
      const isz = Math.max(1, Math.floor(Math.min(W * 0.5, H * 0.45) / 16));
      S.icon('hands', Math.round(W / 2 - 8 * isz), Math.round(H * (tall ? 0.18 : 0.08)), isz, beat ? PAL.yellow : PAL.grey);
      textFit(c, 'CLAP!', W / 2, H * (tall ? 0.62 : 0.72), W - 2 * m, H * 0.24, beat ? PAL.white : PAL.grey, { italic: tall ? 0 : 0.3 });
      wipe(c, ts, 0.3);
    }
  },
};

// ------------------------------------------------------------------ countdown (and GO)
// Synced to MatchView.countdown: each number restarts its own 1-s animation (d.tn). n = 0 is GO.
function goFx(kind, t) {
  return {
    key: `go|${frameNo(t)}`, anim: true, same: true, split: false, scroll: 0,
    flash: Math.max(0, 1 - t / 0.15) * 0.3, gain: 1 + 0.3 * Math.max(0, 1 - t / 0.4),
  };
}
function drawGo(c, t) {
  const { S, W, H, kind } = c;
  const tall = kind === 'tower' || H > W;
  const pulse = Math.floor(t * 8) % 2;
  S.clear(t < 0.08 ? PAL.warm : PAL.night);
  if (t >= 0.08) {
    // both team colours burst outwards from the centre
    const r = smooth(0.1, 0.6, t);
    const half = Math.round(W / 2 * r);
    S.rect(W / 2 - half, 0, half, H, PAL.team[0].dark);
    S.rect(W / 2, 0, half, H, PAL.team[1].dark);
  }
  const m = margin(W, H);
  if (LOOP_KINDS[kind]) {
    const { n, u } = units(W, Math.max(H * 4, 120));
    for (let i = 0; i < n; i++) textFit(c, 'GO!', Math.round(i * u + u / 2), H / 2, u * 0.7, H * 0.7, pulse ? PAL.white : PAL.yellow, { italic: 0.3 });
    return;
  }
  textFit(c, 'GO!', W / 2, H / 2, W - 2 * m, H * (tall ? 0.3 : 0.6), pulse ? PAL.white : PAL.yellow, { italic: tall ? 0 : 0.3, shadow: 0 });
}

P.countdown = {
  fx(kind, st) {
    const { n, tn } = st.data;
    if (n === 0) return goFx(kind, tn);
    const anim = tn < 1.05;
    return {
      key: `cd|${n}|${st.data.overtime ? 1 : 0}|${anim ? frameNo(tn) : 'h'}`, anim, same: false, split: true, scroll: 0,
      flash: Math.max(0, 1 - tn / 0.1) * 0.35, gain: 1 + 0.5 * Math.max(0, 1 - tn / 0.3),
    };
  },
  draw(c) {
    const { S, W, H, kind, d, v } = c;
    const tn = d.tn;
    if (d.n === 0) { drawGo(c, tn); return; }
    const tp = teamPal(v);
    const num = String(d.n);
    // the number punches in white and settles to this end's team colour
    const col = tn < 0.08 ? PAL.white : lerpRGB(tp.hot, tp.light, smooth(0.08, 0.3, tn));
    S.clear(PAL.night);
    if (LOOP_KINDS[kind]) {
      S.rect(0, 0, W, H, tp.deep);
      const { n, u } = units(W, Math.max(H * 3, 100));
      for (let i = 0; i < n; i++) {
        const cx = Math.round(i * u + u / 2);
        textFit(c, num, cx, H / 2, u * 0.4, H * 0.75, col);
        const ch = Math.round(H * 0.4), sh = Math.max(1, Math.round(H / 14));
        chevron(c, cx - Math.round(u * 0.32), Math.round(H / 2 - ch / 2), ch, sh, 1, tp.main);
        chevron(c, cx + Math.round(u * 0.32), Math.round(H / 2 - ch / 2), ch, sh, -1, tp.main);
      }
      return;
    }
    const tall = kind === 'tower' || H > W;
    const m = margin(W, H);
    // backdrop: deep team gradient
    S.vgrad(0, 0, W, H, tp.deep, PAL.night);
    // progress ring around the number, draining over the second (like the goal display ring)
    const cy = Math.round(tall ? H * 0.5 : H * 0.53);
    const r = Math.round(Math.min(W * (tall ? 0.4 : 0.3), H * (tall ? 0.22 : 0.36)));
    const thick = Math.max(2, Math.round(r * 0.09));
    ring(c, W / 2, cy, r, thick, 24, 1 - clamp01(tn), tp.light, tp.dark);
    // pop: one scale step bigger for the first frames
    const base = fitScale(DISPLAY, num, r * 1.1, r * 1.25);
    const s = tn < 0.12 ? base + Math.max(1, Math.round(base * 0.2)) : base;
    S.text(DISPLAY, num, W / 2, Math.round(cy - DISPLAY.h * s / 2), { scale: s, color: col, align: 'center' });
    // header + team names
    if (!tall) {
      const hh = Math.max(7, Math.round(H * 0.1));
      textFit(c, d.overtime ? 'OVERTIME' : 'KICKOFF', W / 2, m + hh / 2, W * 0.4, hh, d.overtime ? PAL.yellow : PAL.white);
      const by = H - m - hh;
      S.rect(m, by, Math.round(W * 0.26), hh, PAL.team[0].main);
      S.rect(W - m - Math.round(W * 0.26), by, Math.round(W * 0.26), hh, PAL.team[1].main);
      textFit(c, `BLUE ${d.scores[0]}`, m + W * 0.13, by + hh / 2, W * 0.24, hh * 0.7, PAL.white);
      textFit(c, `${d.scores[1]} ORANGE`, W - m - W * 0.13, by + hh / 2, W * 0.24, hh * 0.7, PAL.white);
    } else {
      textFit(c, d.overtime ? 'OT' : 'GET', W / 2, H * 0.14, W - 2 * m, H * 0.06, PAL.white);
      textFit(c, 'READY', W / 2, H * 0.86, W - 2 * m, H * 0.05, PAL.white);
    }
  },
};

// ------------------------------------------------------------------ live play
P.live = {
  fx(kind, st) {
    const d = st.data;
    if (d.go && d.goT < 1) return goFx(kind, d.goT);
    const final = !d.overtime && d.clock <= 10 && d.clock > 0;
    if (LOOP_KINDS[kind]) {
      if (kind === 'board') {
        const ad = Math.floor(st.t / 6) % SPONSORS.length, at = st.t % 6;
        return { key: `live|b|${ad}|${at < 0.3 ? frameNo(at) : 'h'}`, anim: at < 0.3, same: false, split: true, scroll: 0 };
      }
      return { key: `live|r|${d.scores}|${d.overtime ? 1 : 0}|${final ? Math.ceil(d.clock) : ''}`, anim: false, same: false, split: true, scroll: final ? 0 : 36 };
    }
    const sec = d.overtime ? Math.floor(d.otSec) : Math.ceil(d.clock - 1e-6);
    return {
      key: `live|${d.scores}|${d.overtime ? 1 : 0}|${sec}|${final ? Math.floor(st.t * 2) : ''}`,   // final seconds: 2 Hz pulse
      anim: final, same: false, split: false, scroll: 0,
    };
  },
  draw(c) {
    const { S, W, H, kind, d, v } = c;
    if (d.go && d.goT < 1) { drawGo(c, d.goT); return; }
    const tp = teamPal(v);
    const final = !d.overtime && d.clock <= 10 && d.clock > 0;
    if (kind === 'board') {
      // ad rotation, tinted frame in this half's colour
      const ad = Math.floor(c.t / 6) % SPONSORS.length;
      sponsorUnit(c, SPONSORS[(ad + v * 3) % SPONSORS.length], 0, 0, W, H);
      S.frame(0, 0, W, H, Math.max(1, Math.round(H * 0.06)), tp.main);
      wipe(c, c.t % 6, 0.3);
      return;
    }
    if (kind === 'ribbon') {
      // team colours by half: chevrons streaming towards the other goal + score blocks
      S.clear(tp.deep);
      const { n, u } = units(W, Math.max(H * 10, 360));
      const sh = Math.max(1, Math.round(H / 12));
      for (let i = 0; i < n; i++) {
        const x = Math.round(i * u), w = Math.round((i + 1) * u) - x;
        if (i % 2 === 0) {
          // chevron train
          const ch = Math.round(H * 0.6), step = Math.max(4, Math.round(H * 0.45));
          for (let xx = x + 4; xx < x + w - ch / 2; xx += step) chevron(c, xx, Math.round(H * 0.2), ch, sh * 2, v === 0 ? 1 : -1, (xx / step) % 3 === 0 ? tp.light : tp.main);
        } else if (final) {
          S.rect(x, 0, w, H, 0x300606);
          textFit(c, String(Math.ceil(d.clock)), x + w / 2, H / 2, w * 0.5, H * 0.75, PAL.red);
        } else {
          S.rect(x, 0, w, H, PAL.night);
          S.rect(x, 0, Math.round(w * 0.12), H, PAL.team[0].main);
          S.rect(x + w - Math.round(w * 0.12), 0, Math.round(w * 0.12), H, PAL.team[1].main);
          textFit(c, `${d.scores[0]}`, x + w * 0.06, H / 2, w * 0.1, H * 0.7, PAL.white);
          textFit(c, `${d.scores[1]}`, x + w - w * 0.06, H / 2, w * 0.1, H * 0.7, PAL.white);
          textFit(c, d.overtime ? 'OVERTIME' : 'TURBO PITCH', x + w / 2, H / 2, w * 0.66, H * 0.55, d.overtime ? PAL.yellow : PAL.warm, { italic: 0.2 });
        }
      }
      return;
    }
    const tall = kind === 'tower' || H > W;
    const m = margin(W, H);
    S.clear(PAL.night);
    S.vgrad(0, 0, W, H, 0x0a0f1e, PAL.night);
    if (tall) {
      // tower: clock on top, scores stacked, chevrons rising
      const bh = Math.round(H * 0.2);
      textFit(c, d.overtime ? otStr(d.otSec) : clockStr(d.clock), W / 2, m + H * 0.06, W - 2 * m, H * 0.08, final ? PAL.red : PAL.white);
      S.rect(m, Math.round(H * 0.2), W - 2 * m, bh, PAL.team[0].main);
      S.rect(m, Math.round(H * 0.2) + bh + m, W - 2 * m, bh, PAL.team[1].main);
      textFit(c, String(d.scores[0]), W / 2, H * 0.2 + bh / 2, W - 4 * m, bh * 0.75, PAL.white);
      textFit(c, String(d.scores[1]), W / 2, H * 0.2 + bh * 1.5 + m, W - 4 * m, bh * 0.75, PAL.white);
      const ch = Math.round(W * 0.5);
      for (let k = 0; k < 3; k++) {
        const y = Math.round(H * 0.72 + k * ch * 0.35);
        for (let i = 0; i < ch / 2; i++) {
          S.rect(W / 2 - i - 1, y + i, Math.max(2, W >> 4), 1, tp.main);
          S.rect(W / 2 + i - Math.max(2, W >> 4) + 1, y + i, Math.max(2, W >> 4), 1, tp.main);
        }
      }
      S.frame(0, 0, W, H, Math.max(1, W >> 6), tp.dark);
      return;
    }
    // jumbo scoreboard: [BLUE score] clock [score ORANGE]
    const boxW = Math.round(W * 0.27), boxH = Math.round(H * 0.5), by = Math.round(H * 0.3);
    S.rect(m, by, boxW, boxH, PAL.team[0].main);
    S.rect(W - m - boxW, by, boxW, boxH, PAL.team[1].main);
    S.rect(m, by, boxW, Math.max(2, boxH >> 4), PAL.team[0].light);
    S.rect(W - m - boxW, by, boxW, Math.max(2, boxH >> 4), PAL.team[1].light);
    const lh = Math.round(H * 0.09);
    textFit(c, 'BLUE', m + boxW / 2, by - lh * 0.9, boxW, lh, PAL.team[0].light);
    textFit(c, 'ORANGE', W - m - boxW / 2, by - lh * 0.9, boxW, lh, PAL.team[1].light);
    const ss = fitScale(DISPLAY, '00', boxW * 0.8, boxH * 0.75);
    S.text(DISPLAY, String(d.scores[0]), m + boxW / 2, by + Math.round((boxH - DISPLAY.h * ss) / 2), { scale: ss, color: PAL.white, align: 'center' });
    S.text(DISPLAY, String(d.scores[1]), W - m - boxW / 2, by + Math.round((boxH - DISPLAY.h * ss) / 2), { scale: ss, color: PAL.white, align: 'center' });
    // clock
    const cw = W - 4 * m - 2 * boxW;
    if (final) {
      const pulse = (c.t % 1) < 0.5;
      const sec = String(Math.ceil(d.clock - 1e-6));
      textFit(c, sec, W / 2, by + boxH / 2, cw, boxH * 1.1, pulse ? PAL.red : 0xff7a5a);
      textFit(c, 'FINAL SECONDS', W / 2, H - m - lh / 2, W * 0.6, lh, PAL.red);
      S.frame(0, 0, W, H, Math.max(2, Math.round(H * 0.02)), pulse ? PAL.red : 0x400808);
    } else {
      const str = d.overtime ? otStr(d.otSec) : clockStr(d.clock);
      textFit(c, str, W / 2, by + boxH / 2, cw, boxH * 0.55, PAL.white);
      textFit(c, d.overtime ? 'OVERTIME' : 'TURBO PITCH', W / 2, H - m - lh / 2, W * 0.5, lh, d.overtime ? PAL.yellow : PAL.grey);
      S.frame(0, 0, W, H, Math.max(2, Math.round(H * 0.012)), tp.dark);
    }
  },
};

// ------------------------------------------------------------------ goal celebration
// 0.00-0.12 white flash | 0.12-0.45 flood + GOAL! slams in | 0.45-1.70 GOAL! held, stripes race,
// text strobes | 1.70+ scorer card (name, assist, ball speed). Ribbons/boards/towers: the sweep
// races round the bowl from the goal that was scored in (0.12-1.10), then GOAL! tickers.
export const GOAL_T = { flash: 0.12, slam: 0.45, card: 1.7, sweepEnd: 1.1, sweepOut: 1.9 };
P.goal = {
  fx(kind, st) {
    const t = st.t, d = st.data;
    const sweep = kind === 'jumbo' ? null : {
      team: d.team,
      progress: smooth(GOAL_T.flash, GOAL_T.sweepEnd, t),
      mix: t < GOAL_T.flash ? 0 : 1 - smooth(GOAL_T.sweepEnd + 0.3, GOAL_T.sweepOut, t),
    };
    return {
      key: `goal|${d.team}|${frameNo(t)}`, anim: true, same: true, split: false,
      scroll: t < GOAL_T.card ? 220 : 110,
      flash: t < GOAL_T.flash ? 0.5 - t / GOAL_T.flash * 0.25 : Math.max(0, 0.2 - (t - GOAL_T.flash)),
      sweep, gain: (t < GOAL_T.flash ? 0.8 : 1.1) + 0.2 * Math.max(0, 1 - t / 0.8),
    };
  },
  draw(c) {
    const { S, W, H, kind, t, d } = c;
    const tp = teamPal(d.team);
    if (t < GOAL_T.flash) { S.clear(PAL.white); return; }
    const strobe = Math.floor(t * 10) % 2;
    const title = d.ownGoal ? 'OWN GOAL' : 'GOAL!';
    if (LOOP_KINDS[kind]) {
      if (t < GOAL_T.card) {
        S.clear(strobe && t < 1.0 ? tp.light : tp.main);
        const { n, u } = units(W, Math.max(H * 5, 160));
        for (let i = 0; i < n; i++) {
          const cx = Math.round(i * u + u / 2);
          textFit(c, title, cx, H / 2, u * 0.7, H * 0.72, PAL.white, { italic: 0.3, shadow: tp.dark });
          const ch = Math.round(H * 0.5);
          chevron(c, Math.round(i * u) + 2, Math.round(H / 2 - ch / 2), ch, Math.max(1, H >> 4), 1, tp.hot);
        }
      } else {
        stripes(c, tp.main, tp.dark, Math.max(8, H), 40, t);
        const { n, u } = units(W, Math.max(H * 12, 420));
        for (let i = 0; i < n; i++) {
          const x = Math.round(i * u), w = Math.round((i + 1) * u) - x;
          const who = up(d.scorer || tp.name);
          const line = d.ownGoal ? `OWN GOAL  ${who}` : `${who}  ${d.speed} KM/H`;
          S.rect(x + 4, Math.round(H * 0.12), w - 8, Math.round(H * 0.76), tp.dark);
          const isz = Math.max(1, Math.floor(H * 0.6 / 16));
          S.icon('ball', x + 10, Math.round(H / 2 - 8 * isz), isz);
          textFit(c, line, x + w / 2 + 8 * isz, H / 2, w - 40 - 16 * isz, H * 0.6, PAL.white);
        }
      }
      return;
    }
    const tall = kind === 'tower' || H > W;
    const m = margin(W, H);
    if (t < GOAL_T.card) {
      // flood with racing stripes, pulsing
      const pulse = 0.82 + 0.18 * Math.abs(Math.sin(t * Math.PI * 4));
      stripes(c, lerpRGB(0, tp.main, pulse), lerpRGB(0, tp.glow, pulse * 0.85), Math.max(10, Math.round(Math.min(W, H) / 6)), 160, t);
      // GOAL! slams in: starts two scale steps big, lands at 0.45
      const maxW = W - 2 * m, maxH = H * (tall ? 0.16 : 0.62);
      if (tall) {
        const letters = d.ownGoal ? ['O', 'W', 'N', '!'] : ['G', 'O', 'A', 'L', '!'];
        const lh = (H - 2 * m) / letters.length;
        letters.forEach((ch, i) => {
          const appear = GOAL_T.flash + i * 0.05;
          if (t >= appear) textFit(c, ch, W / 2, m + lh * (i + 0.5), W - 2 * m, lh * 0.82, strobe && t < 0.8 ? tp.hot : PAL.white, { shadow: tp.dark });
        });
      } else {
        const base = fitScale(DISPLAY, title, W * 0.8, maxH, 0, 0.3);
        const land = smooth(GOAL_T.flash, GOAL_T.slam, t);
        const s = Math.max(1, Math.round(base * (1.3 - 0.3 * land)));
        const col = t < 0.8 && strobe ? tp.hot : PAL.white;
        // dark band behind the word for contrast
        const bandH = Math.round(DISPLAY.h * base * 1.24);
        S.rect(0, Math.round(H / 2 - bandH / 2), W, bandH, lerpRGB(tp.dark, 0, 0.3), 0.85);
        // chevrons streaming in from both edges, under the word
        const ch = Math.round(bandH * 0.8), sh = Math.max(2, Math.round(H / 40));
        const step = Math.max(8, Math.round(W * 0.045));
        const off = Math.floor(t * 120) % step;
        for (let k = -1; k < 3; k++) {
          const dx = k * step + off;
          chevron(c, dx, Math.round(H / 2 - ch / 2), ch, sh, 1, k === 1 ? tp.hot : tp.glow);
          chevron(c, W - 1 - dx, Math.round(H / 2 - ch / 2), ch, sh, -1, k === 1 ? tp.hot : tp.glow);
        }
        S.text(DISPLAY, title, W / 2, Math.round(H / 2 - DISPLAY.h * s / 2), { scale: s, color: col, align: 'center', italic: 0.3, shadow: tp.dark });
      }
      return;
    }
    // scorer card
    const ct = t - GOAL_T.card;
    S.vgrad(0, 0, W, H, tp.main, tp.dark);
    stripes(c, tp.dark, lerpRGB(tp.dark, tp.main, 0.35), Math.max(10, Math.round(Math.min(W, H) / 5)), 30, t, 0, Math.round(H * 0.72), W, H - Math.round(H * 0.72));
    const who = up(d.scorer || `${tp.name} TEAM`);
    if (tall) {
      textFit(c, d.ownGoal ? 'OWN' : 'GOAL', W / 2, H * 0.12, W - 2 * m, H * 0.07, PAL.white);
      S.icon('ball', Math.round(W / 2 - 8 * Math.max(1, Math.floor((W - 2 * m) / 16 * 0.7))), Math.round(H * 0.25), Math.max(1, Math.floor((W - 2 * m) / 16 * 0.7)));
      textFit(c, String(d.speed), W / 2, H * 0.62, W - 2 * m, H * 0.12, PAL.white);
      textFit(c, 'KM/H', W / 2, H * 0.74, W - 2 * m, H * 0.05, tp.hot);
      textFit(c, who, W / 2, H * 0.88, W - 2 * m, H * 0.05, PAL.white, { font: SMALL });
    } else {
      textFit(c, d.ownGoal ? 'OWN GOAL' : 'GOAL SCORED BY', W / 2, m + H * 0.06, W * 0.6, H * 0.08, tp.hot);
      textFit(c, who, W / 2, H * 0.32, W - 2 * m, H * 0.22, PAL.white, { italic: 0.25, shadow: tp.dark });
      if (d.assist && !d.ownGoal) textFit(c, `ASSIST  ${up(d.assist)}`, W / 2, H * 0.5, W * 0.7, H * 0.07, PAL.warm, { font: SMALL });
      const isz = Math.max(1, Math.floor(H * 0.2 / 16));
      const sp = `${d.speed}`;
      const ss = fitScale(DISPLAY, sp, W * 0.3, H * 0.2);
      const sw = textWidth(DISPLAY, sp, ss) + 16 * isz + 3 * m + textWidth(SMALL, 'KM/H', Math.max(1, Math.round(ss / 2)));
      let x = Math.round(W / 2 - sw / 2);
      const yc = Math.round(H * 0.72);
      S.icon('ball', x, yc - 8 * isz, isz);
      x += 16 * isz + m;
      S.text(DISPLAY, sp, x, yc - Math.round(DISPLAY.h * ss / 2), { scale: ss, color: PAL.white });
      x += textWidth(DISPLAY, sp, ss) + m;
      S.text(SMALL, 'KM/H', x, yc + Math.round(DISPLAY.h * ss / 2) - SMALL.h * Math.max(1, Math.round(ss / 2)), { scale: Math.max(1, Math.round(ss / 2)), color: tp.hot });
    }
    wipe(c, ct, 0.2, tp.hot);
  },
};

// ------------------------------------------------------------------ replay
P.replay = {
  fx(kind, st) {
    return { key: `rp|${st.data.team}|${frameNo(st.t * 0.5)}`, anim: true, same: true, split: false, scroll: LOOP_KINDS[kind] ? 90 : 0, gain: 0.9 };
  },
  draw(c) {
    const { S, W, H, kind, t, d } = c;
    const tp = teamPal(d.team);
    const dot = (t % 1) < 0.6;
    const who = up(d.scorer || tp.name);
    if (LOOP_KINDS[kind]) {
      S.clear(tp.deep);
      const { n, u } = units(W, Math.max(H * 8, 300));
      for (let i = 0; i < n; i++) {
        const x = Math.round(i * u), w = Math.round((i + 1) * u) - x;
        const r = Math.max(2, Math.round(H * 0.18));
        if (dot) S.rect(x + 6, Math.round(H / 2 - r), 2 * r, 2 * r, PAL.red);
        textFit(c, i % 2 ? `${who}` : 'REPLAY', x + w / 2 + r, H / 2, w - 4 * r - 12, H * 0.55, i % 2 ? tp.light : PAL.white);
      }
      return;
    }
    const tall = kind === 'tower' || H > W;
    const m = margin(W, H);
    S.clear(PAL.night);
    S.vgrad(0, Math.round(H * 0.6), W, H - Math.round(H * 0.6), PAL.night, tp.deep);
    S.frame(0, 0, W, H, Math.max(2, Math.round(Math.min(W, H) * 0.02)), tp.main);
    // REPLAY bug, top left: blinking red dot + word
    const bh = Math.max(7, Math.round(H * (tall ? 0.04 : 0.1)));
    if (dot) S.rect(m, m, bh, bh, PAL.red);
    S.text(bh >= 16 ? DISPLAY : SMALL, 'REPLAY', m + bh + Math.round(bh * 0.4), m, { scale: Math.max(1, Math.floor(bh / (bh >= 16 ? 8 : 7))), color: PAL.white });
    if (tall) {
      textFit(c, 'REPLAY', W / 2, H * 0.4, W - 2 * m, H * 0.08, PAL.white);
      textFit(c, who, W / 2, H * 0.55, W - 2 * m, H * 0.05, tp.light, { font: SMALL });
      return;
    }
    // centre: >> REPLAY << with chevrons sliding outwards
    textFit(c, 'REPLAY', W / 2, H * 0.45, W * 0.6, H * 0.28, PAL.white, { italic: 0.25, shadow: tp.dark });
    const ch = Math.round(H * 0.22), sh = Math.max(2, Math.round(H / 50));
    const off = Math.floor(t * 40) % Math.max(8, Math.round(W * 0.04));
    for (let k = 0; k < 2; k++) {
      chevron(c, Math.round(W * 0.12) - off - k * Math.round(W * 0.04), Math.round(H * 0.45 - ch / 2), ch, sh, -1, tp.main);
      chevron(c, Math.round(W * 0.88) + off + k * Math.round(W * 0.04), Math.round(H * 0.45 - ch / 2), ch, sh, 1, tp.main);
    }
    textFit(c, `${d.ownGoal ? 'OWN GOAL' : 'GOAL'}  ${who}  ${d.speed} KM/H`, W / 2, H * 0.78, W - 4 * m, H * 0.08, tp.light, { font: SMALL });
  },
};

// ------------------------------------------------------------------ event cards: save, epic save, demo, last minute
function card(c, { icon, iconTint, title, sub, bg, fg, accent, t, strobe }) {
  const { S, W, H, kind } = c;
  const tall = kind === 'tower' || H > W;
  const m = margin(W, H);
  if (LOOP_KINDS[kind]) {
    S.clear(bg);
    const { n, u } = units(W, Math.max(H * 9, 320));
    for (let i = 0; i < n; i++) {
      const x = Math.round(i * u), w = Math.round((i + 1) * u) - x;
      const isz = Math.max(1, Math.floor(H * 0.7 / 16));
      S.icon(icon, x + 6, Math.round(H / 2 - 8 * isz), isz, iconTint);
      const txt = i % 2 && sub ? sub : title;
      textFit(c, txt, x + w / 2 + 8 * isz, H / 2, w - 24 * isz - 12, H * 0.62, strobe && i % 2 === 0 ? accent : fg, { italic: 0.2 });
    }
    return;
  }
  S.clear(bg);
  S.frame(0, 0, W, H, Math.max(2, Math.round(Math.min(W, H) * 0.025)), strobe ? accent : lerpRGB(bg, accent, 0.5));
  if (tall) {
    const isz = Math.max(1, Math.floor((W - 2 * m) / 16));
    S.icon(icon, Math.round(W / 2 - 8 * isz), Math.round(H * 0.16), isz, iconTint);
    textFit(c, title, W / 2, H * 0.6, W - 2 * m, H * 0.1, fg);
    if (sub) textFit(c, sub, W / 2, H * 0.78, W - 2 * m, H * 0.05, accent, { font: SMALL });
  } else {
    const isz = Math.max(1, Math.floor(H * 0.42 / 16));
    const ix = m * 2;
    S.icon(icon, ix, Math.round(H * 0.42 - 8 * isz), isz, iconTint);
    const tx = ix + 16 * isz + m * 2;
    const tw = W - tx - m * 2;
    const r = textFit(c, title, tx + tw / 2, H * 0.4, tw, H * 0.3, fg, { italic: 0.25, shadow: 0 });
    void r;
    if (sub) textFit(c, sub, tx + tw / 2, H * 0.72, tw, H * 0.1, accent, { font: H * 0.1 >= 16 ? DISPLAY : SMALL });
  }
  wipe(c, t, 0.18, accent);
}

P.save = {
  fx(kind, st) { return { key: `sv|${st.data.team}|${frameNo(st.t * 0.5)}`, anim: true, same: true, split: false, scroll: LOOP_KINDS[kind] ? 120 : 0, flash: Math.max(0, 0.25 - st.t), gain: 1.15 }; },
  draw(c) {
    const tp = teamPal(c.d.team);
    card(c, { icon: 'shield', iconTint: tp.main, title: 'SAVE!', sub: up(c.d.name), bg: tp.deep, fg: PAL.white, accent: tp.light, t: c.t, strobe: Math.floor(c.t * 6) % 2 && c.t < 0.8 });
  },
};
P.epicSave = {
  fx(kind, st) { return { key: `es|${st.data.team}|${frameNo(st.t * 0.5)}`, anim: true, same: true, split: false, scroll: LOOP_KINDS[kind] ? 160 : 0, flash: Math.max(0, 0.45 - st.t), gain: 1.3 }; },
  draw(c) {
    const tp = teamPal(c.d.team);
    const s = Math.floor(c.t * 8) % 2;
    card(c, { icon: 'shield', iconTint: s ? PAL.gold : tp.main, title: 'EPIC SAVE!', sub: up(c.d.name), bg: s && c.t < 1.2 ? tp.dark : tp.deep, fg: s ? PAL.gold : PAL.white, accent: PAL.gold, t: c.t, strobe: s });
    // sparkles on the big boards
    if (!LOOP_KINDS[c.kind]) {
      const f = frameNo(c.t * 0.5);
      for (let i = 0; i < 40; i++) {
        const x = Math.floor(hash(i, 1, f) * c.W), y = Math.floor(hash(i, 2, f) * c.H);
        c.S.rect(x, y, 2, 2, PAL.gold);
      }
    }
  },
};
P.demo = {
  fx(kind, st) { return { key: `dm|${st.data.team}|${frameNo(st.t * 0.5)}`, anim: true, same: true, split: false, scroll: LOOP_KINDS[kind] ? 150 : 0, flash: Math.max(0, 0.3 - st.t * 1.5), gain: 1.15 }; },
  draw(c) {
    const tp = teamPal(c.d.team);
    const s = Math.floor(c.t * 10) % 2 && c.t < 0.6;
    const sub = c.d.attacker && c.d.victim ? `${up(c.d.attacker)} > ${up(c.d.victim)}` : up(c.d.attacker || '');
    card(c, { icon: 'skull', iconTint: PAL.white, title: c.kind === 'tower' ? 'DEMO!' : 'DEMOLITION', sub, bg: s ? 0x4a0606 : 0x160404, fg: s ? PAL.white : PAL.red, accent: tp.light, t: c.t, strobe: s });
    // crackle: random red LEDs fading out
    if (!LOOP_KINDS[c.kind] && c.t < 1.2) {
      const f = frameNo(c.t * 0.5), n = Math.round(120 * (1 - c.t / 1.2));
      for (let i = 0; i < n; i++) c.S.rect(Math.floor(hash(i, 3, f) * c.W), Math.floor(hash(i, 4, f) * c.H), 2, 2, PAL.red);
    }
  },
};
P.lastMinute = {
  fx(kind, st) { return { key: `lm|${frameNo(st.t * 0.5)}`, anim: true, same: true, split: false, scroll: LOOP_KINDS[kind] ? 100 : 0, gain: 1.1 }; },
  draw(c) {
    const s = Math.floor(c.t * 4) % 2;
    card(c, { icon: 'flame', iconTint: PAL.white, title: c.kind === 'tower' ? '1:00' : 'LAST MINUTE', sub: c.kind === 'tower' ? 'LEFT' : '1:00 TO GO', bg: s ? 0x3a1600 : 0x1c0a00, fg: s ? PAL.yellow : PAL.white, accent: 0xff9a2a, t: c.t, strobe: s });
  },
};

// ------------------------------------------------------------------ match end
// 12-s loop: WINNER (0-4) -> MVP (4-8) -> FINAL SCORE (8-12)
P.matchEnd = {
  fx(kind, st) {
    const seg = Math.floor(st.t / 4) % 3;
    return { key: `me|${st.data.winner}|${seg}|${frameNo(st.t * 0.5)}`, anim: true, same: true, split: false, scroll: LOOP_KINDS[kind] ? 70 : 0, flash: st.t < 0.15 ? 0.6 : 0, gain: 1.15 };
  },
  draw(c) {
    const { S, W, H, kind, t, d } = c;
    const win = d.winner;
    const tp = teamPal(win ?? 0);
    const seg = Math.floor(t / 4) % 3, ts = t % 4;
    const f = frameNo(t * 0.5);
    const title = win == null ? 'MATCH OVER' : `${tp.name} WINS!`;
    if (LOOP_KINDS[kind]) {
      S.clear(win == null ? PAL.night : tp.dark);
      const { n, u } = units(W, Math.max(H * 10, 360));
      const items = [title, d.mvp ? `MVP ${up(d.mvp)}` : 'GG', `${d.scores[0]} - ${d.scores[1]}`];
      for (let i = 0; i < n; i++) {
        const x = Math.round(i * u), w = Math.round((i + 1) * u) - x;
        const isz = Math.max(1, Math.floor(H * 0.6 / 16));
        S.icon(i % 3 === 1 ? 'crown' : 'star', x + 6, Math.round(H / 2 - 8 * isz), isz, PAL.gold);
        textFit(c, items[i % 3], x + w / 2 + 8 * isz, H / 2, w - 24 * isz - 12, H * 0.6, i % 3 === 1 ? PAL.gold : PAL.white, { italic: 0.2 });
      }
      for (let i = 0; i < W / 12; i++) S.px(Math.floor(hash(i, 5, f) * W), Math.floor(hash(i, 6, f) * H), PAL.white);
      return;
    }
    const tall = kind === 'tower' || H > W;
    const m = margin(W, H);
    if (seg === 0) {
      S.vgrad(0, 0, W, H, win == null ? PAL.dim : tp.main, win == null ? PAL.night : tp.dark);
      const isz = Math.max(1, Math.floor(Math.min(W * 0.3, H * 0.3) / 16));
      if (win != null) S.icon('crown', Math.round(W / 2 - 8 * isz), m, isz);
      if (tall) {
        textFit(c, win == null ? 'GG' : tp.name, W / 2, H * 0.5, W - 2 * m, H * 0.1, PAL.white);
        textFit(c, 'WINS!', W / 2, H * 0.66, W - 2 * m, H * 0.1, PAL.gold);
      } else textFit(c, title, W / 2, H * 0.62, W - 2 * m, H * 0.3, PAL.white, { italic: 0.25, shadow: tp.dark });
    } else if (seg === 1) {
      S.vgrad(0, 0, W, H, 0x2a1e00, PAL.night);
      const isz = Math.max(1, Math.floor(Math.min(W * 0.3, H * 0.28) / 16));
      S.icon('crown', Math.round(W / 2 - 8 * isz), m, isz);
      textFit(c, 'MVP', W / 2, H * (tall ? 0.42 : 0.5), W - 2 * m, H * (tall ? 0.08 : 0.16), PAL.gold);
      textFit(c, up(d.mvp || '-'), W / 2, H * (tall ? 0.6 : 0.75), W - 2 * m, H * (tall ? 0.05 : 0.18), d.mvp ? teamPal(d.mvpTeam).light : PAL.white, { italic: tall ? 0 : 0.2 });
    } else {
      S.clear(PAL.night);
      textFit(c, 'FINAL', W / 2, m + H * 0.07, W * 0.5, H * 0.1, PAL.grey);
      if (tall) {
        const bh = Math.round(H * 0.25);
        S.rect(m, Math.round(H * 0.22), W - 2 * m, bh, PAL.team[0].main);
        S.rect(m, Math.round(H * 0.22) + bh + m, W - 2 * m, bh, PAL.team[1].main);
        textFit(c, String(d.scores[0]), W / 2, H * 0.22 + bh / 2, W - 4 * m, bh * 0.7, PAL.white);
        textFit(c, String(d.scores[1]), W / 2, H * 0.22 + bh * 1.5 + m, W - 4 * m, bh * 0.7, PAL.white);
      } else {
        const bw = Math.round(W * 0.34), bh = Math.round(H * 0.55), by = Math.round(H * 0.3);
        S.rect(m, by, bw, bh, PAL.team[0].main);
        S.rect(W - m - bw, by, bw, bh, PAL.team[1].main);
        textFit(c, String(d.scores[0]), m + bw / 2, by + bh / 2, bw * 0.8, bh * 0.75, PAL.white);
        textFit(c, String(d.scores[1]), W - m - bw / 2, by + bh / 2, bw * 0.8, bh * 0.75, PAL.white);
        textFit(c, '-', W / 2, by + bh / 2, W - 4 * m - 2 * bw, bh * 0.3, PAL.white);
      }
    }
    // confetti over every segment
    for (let i = 0; i < (W * H) / 900; i++) {
      const col = [PAL.gold, PAL.white, tp.light][i % 3];
      S.rect(Math.floor(hash(i, 7, f) * W), Math.floor(hash(i, 8, f) * H), 2, 2, col);
    }
    wipe(c, ts, 0.25, PAL.gold);
  },
};

export const PROGRAMS = P;
