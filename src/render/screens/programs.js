// Content programs: what each display kind shows in each director state, drawn LED-for-LED into a
// Surface (raster.js) in the arena's theme (themes/). Pure JS. Timings and layouts are specified in
// MANUAL.md §5; keep the two in step.
//
// Each program is { fx(kind, st, T) -> FX, draw(c) }.
//   st  director state { id, t, data, epoch }
//   T   the arena's screen theme (themes/index.js)
//   FX  { key, same, slots, split, scroll, flash, sweep, gain }
//       key    string describing the current picture; the surface is redrawn only when it changes
//              (moving pictures put a frame number in it)
//       same   both team variants are identical (drawn once, copied)
//       slots  board panels: the ad slots differ (else slot 0 is copied to every slot)
//       split  loop kinds (ribbon, band): each LED shows the variant of its own half of the arena
//              (blue half = 0, orange half = 1); false = everyone shows variant 0
//       scroll loop kinds: content scroll speed, LEDs per second (content moves right -> left)
//       flash  0..1 white added to every LED (deliberate flashes)
//       sweep  null | { team, progress 0..1, mix 0..1 }: a team-colour wipe racing round the bowl
//              from the goal that was scored in (ribbons, bands, boards, towers)
//       gain   brightness multiplier (1 = standard content level)
//   c   draw context { S, W, H, kind, t, d, v (team variant), slot (ad slot), e (epoch), T, P }
//
// Display shapes: 'box' (jumbo), 'tall' (tower), 'strip' (board panel: one whole ad per panel),
// 'loop' (ribbon, band: a W-wide row repeated along the display).
import { PAL } from './palette.js';
import { SMALL, MEDIUM, DISPLAY, textWidth } from './fonts.js';
import { lerpRGB } from './raster.js';
import { drawAd, adFrame, logoUnit, INTRO } from './ads.js';
import { sponsorById } from './themes/index.js';

export const FPS = 30;
const frameNo = (t, fps = FPS) => Math.floor(t * fps);
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const LOOP_KINDS = { ribbon: true, band: true };
export const isLoopKind = (k) => !!LOOP_KINDS[k];
const shapeOf = (kind, W, H) => (LOOP_KINDS[kind] ? 'loop' : kind === 'board' ? 'strip' : kind === 'tower' || H > W ? 'tall' : 'box');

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
// the face for a line of text at most `h` LEDs tall: DISPLAY once there's room for 2-px strokes
function lineFont(h) { return h >= 16 ? DISPLAY : h >= 14 ? MEDIUM : SMALL; }

function textFit(c, str, cx, cy, maxW, maxH, color, opts = {}) {
  const font = opts.font || lineFont(maxH);
  const s = opts.scale || fitScale(font, str, maxW, maxH, opts.spacing || 0, opts.italic || 0);
  const h = font.h * s;
  c.S.text(font, str, cx, Math.round(cy - h / 2), { scale: s, color, align: 'center', italic: opts.italic || 0, spacing: opts.spacing || 0, shadow: opts.shadow });
  return { s, h, w: textWidth(font, str, s, opts.spacing || 0) };
}

// text running up a tall display (reads bottom to top), centred on (cx, cy): `len` LEDs along the
// display, `thick` across it. Towers use it for anything longer than a short word.
function textUp(c, str, cx, cy, len, thick, color, opts = {}) {
  const font = opts.font || lineFont(thick);
  const s = fitScale(font, str, len, thick, 0, opts.italic || 0);
  const h = font.h * s;
  len = Math.round(len); thick = Math.round(thick);
  c.S.rotated(len, thick, Math.round(cx - thick / 2), Math.round(cy - len / 2), (R) => {
    R.text(font, str, len / 2, Math.round((thick - h) / 2), { scale: s, color, align: 'center', italic: opts.italic || 0, shadow: opts.shadow });
  });
  return { s, h };
}

// diagonal stripes moving with time (team floods)
function stripes(c, c0, c1, period, speed, t, x = 0, y = 0, w = c.W, h = c.H) {
  const off = Math.floor(t * speed);
  for (let yy = 0; yy < h; yy++) {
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
function segRing(c, cx, cy, r, thick, segs, lit, onCol, offCol) {
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2 - Math.PI / 2;
    const on = i < Math.round(lit * segs);
    const col = on ? onCol : offCol;
    if (col === null) continue;
    c.S.ring(cx, cy, r - thick / 2, r + thick / 2, col, a0 + 0.03, a0 + Math.PI * 2 / segs * 0.75);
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
function eachUnit(c, want, fn) {
  const { n, u } = units(c.W, want);
  for (let i = 0; i < n; i++) { const x = Math.round(i * u); fn(x, Math.round((i + 1) * u) - x, i, n); }
}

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

// a line of the theme's wording: varies between showings (epoch), {TEAM} filled in
export function pick(T, key, seed = 0, team = null) {
  const pool = (T.copy && T.copy[key]) || [up(key)];
  const s = pool[Math.abs(seed) % pool.length];
  return team == null ? s : s.replace(/\{TEAM\}/g, teamPal(team).name);
}

// horizontal reveal wipe used at program/segment starts
function wipe(c, t, dur, col = 0xffffff) {
  if (t >= dur) return;
  const x = Math.round(c.W * smooth(0, dur, t));
  c.S.rect(x, 0, c.W - x, c.H, 0x000000);
  c.S.rect(x, 0, Math.max(1, Math.round(Math.min(c.W, c.H) * 0.04)), c.H, col);
}

// slanted plate (broadcast tab) behind text
function tab(c, x, y, w, h, col, slant = 0.35) {
  const k = h * slant;
  c.S.poly([x + k, y, x + w, y, x + w - k, y + h, x, y + h], col);
}

// ------------------------------------------------------------------ sponsors & house ads
// house promo for themes without sponsors: the game's own brand as an ad
function houseAd(T) {
  return {
    id: 'house', name: T.brand.name, tagline: T.brand.venue || 'FREE PLAY', bg: T.pal.bg2, fg: T.pal.ink, accent: T.pal.accent, shadow: T.pal.bg,
    logo: T.brand.logo || ((S, x, y, s) => S.icon('ball', x + (s - 16 * Math.max(1, Math.floor(s / 16))) / 2, y + (s - 16 * Math.max(1, Math.floor(s / 16))) / 2, Math.max(1, Math.floor(s / 16)))),
  };
}
const sponsorList = (T) => (T.sponsors.length ? T.sponsors : [houseAd(T)]);
// the venue's own "brand" sponsor-shaped unit (logo + venue name), used on brand segments
function venueUnit(T) {
  return { id: 'venue', name: T.brand.venue || T.brand.name, tagline: T.brand.league || '', bg: T.pal.bg2, fg: T.pal.ink, accent: T.pal.accent, shadow: T.pal.bg, logo: houseAd(T).logo };
}
function tieIn(T, moment) { return sponsorById(T, T.tieIns[moment]); }

// board panel ad rotation: one ad per panel, AD_ROT s each; neighbouring panels (slots) show
// different sponsors, and every 4th rotation one sponsor takes over the whole bowl
export const AD_ROT = 8;
function adSlot(T, t, slot) {
  const list = sponsorList(T), N = list.length;
  const k = Math.floor(t / AD_ROT), at = t - k * AD_ROT;
  const take = k % 4 === 3;
  const i = take ? k % N : (k + slot * Math.ceil(N / 2)) % N;
  return { sp: list[i], at, k, take };
}
function adsFx(T, t, tag = '') {
  const a = adSlot(T, t, 0);
  return { key: `ads|${tag}|${a.k}|${adFrame(a.at)}`, same: true, slots: !a.take, split: false, scroll: 0 };
}
function drawAds(c, t) {
  const a = adSlot(c.T, t, c.slot);
  drawAd(c, a.sp, 0, 0, c.W, c.H, a.at, { under: c.T.pal.bg });
}

// sponsor ticker along a loop display (ribbons, bands): logo + name units
function sponsorTicker(c, want, t0 = Infinity, full = false) {
  const list = sponsorList(c.T);
  eachUnit(c, want, (x, w, i) => {
    const sp = list[i % list.length];
    if (full) drawAd(c, sp, x, 0, w, c.H, t0);
    else logoUnit(c, sp, x, 0, w, c.H);
  });
}

// ================================================================== programs
const P = {};

// ------------------------------------------------------------------ attract / idle loop
// 30 s cycle of 6-s segments: welcome -> sponsor spot -> crowd prompt -> sponsor spot -> info.
// Board panels run the ad rotation, joining in on the crowd prompt; bands run the sponsor ticker.
const ATTRACT_SEG = 6, ATTRACT_N = 5;
function attractSeg(t) {
  const n = Math.floor(t / ATTRACT_SEG);
  return { k: n % ATTRACT_N, ts: t - n * ATTRACT_SEG, cyc: Math.floor(n / ATTRACT_N) };
}
const PROMPTS = ['noise', 'wave', 'clap'];

P.attract = {
  fx(kind, st, T) {
    const { k, ts, cyc } = attractSeg(st.t);
    const fp = st.data.freeplay ? 'fp' : '';
    const prompt = PROMPTS[cyc % PROMPTS.length];
    const shape = shapeOf(kind, 2, 1);
    if (kind === 'board') {
      if (k === 2) return { key: `att|b|p|${prompt}|${frameNo(ts, 15)}`, same: true, split: false, scroll: 0 };
      return adsFx(T, st.t, 'att');
    }
    if (kind === 'band') {
      if (k === 2 && prompt === 'wave') return { key: 'att|w', same: true, split: false, scroll: 520 };
      return { key: `att|band|${fp}`, same: true, split: false, scroll: 28 };
    }
    if (shape === 'loop') {
      if (k === 1 || k === 3) return { key: `att|r|ad|${k}|${ts < INTRO ? frameNo(ts) : 's'}`, same: true, split: false, scroll: 40 };
      if (k === 2) {
        if (prompt === 'wave') return { key: 'att|r|w', same: true, split: false, scroll: 520 };
        return { key: `att|r|${prompt}|${frameNo(ts, 15)}`, same: true, split: false, scroll: prompt === 'noise' ? 120 : 0 };
      }
      return { key: `att|r|${k}|${fp}`, same: false, split: true, scroll: 45 };
    }
    // jumbo / tower: everything moves
    return { key: `att|${k}|${cyc % 6}|${fp}|${(k === 1 || k === 3) ? adFrame(ts) : frameNo(ts)}`, same: k !== 0, split: false, scroll: 0 };
  },
  draw(c) {
    const { S, W, H, kind, t, d, T } = c;
    const { k, ts, cyc } = attractSeg(t);
    const prompt = PROMPTS[cyc % PROMPTS.length];
    const shape = shapeOf(kind, W, H);
    const pal = T.pal;
    if (kind === 'board') {
      if (k === 2) { drawPrompt(c, prompt, ts); return; }
      drawAds(c, t);
      return;
    }
    if (kind === 'band') {
      if (k === 2 && prompt === 'wave') { drawWaveLoop(c); return; }
      S.clear(pal.bg);
      sponsorTicker(c, H * 5);
      return;
    }
    if (shape === 'loop') {
      if (k === 1 || k === 3) { S.clear(pal.bg); sponsorTicker(c, H * 8.5, ts, true); return; }
      if (k === 2) {
        if (prompt === 'wave') drawWaveLoop(c); else drawPrompt(c, prompt, ts);
        return;
      }
      // venue blocks in this half's team colour
      const tp = teamPal(c.v);
      const vu = venueUnit(T);
      eachUnit(c, Math.max(H * 7, 220), (x, w, i) => {
        if (i % 2 === 0) {
          S.rect(x, 0, w, H, tp.dark);
          const L = Math.round(H * 0.8);
          vu.logo(S, x + Math.round(H * 0.3), Math.round(H * 0.1), L, Infinity);
          textFit(c, d.freeplay ? pick(T, 'freeplay') : (T.brand.venue || T.brand.name), x + L + (w - L) / 2, H / 2, w - L - H * 0.8, H * 0.5, pal.ink, { italic: T.italic, shadow: tp.deep });
        } else {
          S.rect(x, 0, w, H, pal.paper);
          tab(c, x + H * 0.2, Math.round(H * 0.12), w - H * 0.4, Math.round(H * 0.76), tp.main);
          textFit(c, T.brand.league || T.brand.name, x + w / 2, H / 2, w - H * 1.6, H * 0.5, pal.ink, { italic: T.italic });
        }
      });
      return;
    }
    // ---- jumbo / tower
    const tall = shape === 'tall';
    const m = margin(W, H);
    if (k === 0) drawWelcome(c, ts, tall);
    else if (k === 1 || k === 3) {
      const list = sponsorList(T);
      const sp = list[(cyc * 2 + (k === 3 ? 1 : 0) + (tall ? 3 : 0)) % list.length];
      drawAd(c, sp, 0, 0, W, H, ts);
    } else if (k === 2) drawPrompt(c, prompt, ts);
    else {
      // info: free play hint or kickoff soon, on the venue's sky
      S.vgrad(0, 0, W, H, pal.bg2, pal.bg);
      const vu = venueUnit(T);
      const L = Math.round(Math.min(W * (tall ? 0.8 : 0.32), H * 0.45));
      vu.logo(S, Math.round(W / 2 - L / 2), m, L, ts);
      const title = d.freeplay ? pick(T, 'freeplay') : pick(T, 'soon');
      if (tall) {
        const top = m * 2 + L, len = H - top - m;
        textUp(c, title, W * 0.4, top + len / 2, len, W * 0.5, pal.ink, { shadow: pal.bg });
        if (T.brand.league) textUp(c, T.brand.league, W * 0.8, top + len / 2, len * 0.8, W * 0.22, pal.accent);
      } else {
        textFit(c, title, W / 2, m + L + H * 0.12, W - 2 * m, H * 0.16, pal.ink, { italic: T.italic, shadow: pal.bg });
        if (T.brand.league) textFit(c, `${T.brand.league}${T.brand.venue ? '  -  ' + T.brand.venue : ''}`, W / 2, H - m - H * 0.06, W - 2 * m, H * 0.08, pal.accent);
      }
      wipe(c, ts, 0.3, pal.accent);
    }
  },
};

// welcome / brand segment (jumbo, tower): mascot + venue on the sky
function drawWelcome(c, ts, tall) {
  const { S, W, H, T } = c;
  const pal = T.pal;
  const m = margin(W, H);
  S.vgrad(0, 0, W, H, pal.sky ?? pal.bg2, pal.bg);
  if (T.burst) {
    // faint slow rays behind everything
    const rays = lerpRGB(pal.sky ?? pal.bg2, 0xffffff, 0.12);
    for (let i = 0; i < 12; i++) {
      const a = ts * 0.12 + i * Math.PI / 6, cx = W / 2, cy = H * 1.1, R = Math.hypot(W, H) * 1.2;
      S.poly([cx, cy, cx + Math.cos(a - 0.09) * R, cy + Math.sin(a - 0.09) * R, cx + Math.cos(a + 0.09) * R, cy + Math.sin(a + 0.09) * R], rays, 0.6);
    }
  }
  if (tall) {
    const r = W * 0.3;
    if (T.mascot) T.mascot(S, W / 2, m + r * 1.5, r, ts, 'idle');
    const top = m + r * 3.2, len = H - top - m;
    const k = smooth(0.1, 0.6, ts);
    textUp(c, T.brand.venue || T.brand.name, W * 0.4, top + len / 2 + (1 - k) * H, len, W * 0.5, pal.ink, { italic: T.italic, shadow: pal.bg });
    textUp(c, `WELCOME TO`, W * 0.8, top + len / 2 + (1 - k) * H, len * 0.7, W * 0.22, pal.accent);
    return;
  }
  const r = H * 0.2;
  const mx = Math.round(m + r * 1.45);
  const bob = Math.round(Math.sin(ts * 3) * H * 0.012);
  if (T.mascot) T.mascot(S, mx, H * 0.5 + bob, r, ts, ts % 3 < 0.6 ? 'cheer' : 'idle');
  const tx = T.mascot ? mx + r * 1.55 : m;
  const tw = W - tx - m;
  const words = (T.brand.venue || T.brand.name).split(' ');
  const k1 = smooth(0.1, 0.5, ts), k2 = smooth(0.25, 0.65, ts);
  textFit(c, 'WELCOME TO', tx + tw / 2 + (1 - k1) * W, H * 0.13, tw * 0.7, H * 0.1, pal.accent, { italic: T.italic });
  // the venue name, one word per line, as big as it goes
  const vs = Math.min(...words.map((wd) => fitScale(DISPLAY, wd, tw, H * 0.24 * (2 / Math.max(2, words.length)), 0, T.italic)));
  words.forEach((wd, i) => {
    const y = H * 0.24 + i * DISPLAY.h * vs * 1.15;
    S.text(DISPLAY, wd, tx + tw / 2 + (1 - k2) * W * (1 + i * 0.3), Math.round(y), { scale: vs, color: pal.ink, italic: T.italic, shadow: pal.bg, align: 'center' });
  });
  if (T.brand.league) {
    const bw = Math.round(tw * 0.62 * smooth(0.6, 0.9, ts)), bh = Math.round(H * 0.12);
    const by = Math.round(H * 0.24 + words.length * DISPLAY.h * vs * 1.15 + H * 0.03);
    tab(c, tx + (tw - bw) / 2, by, bw, bh, pal.accent);
    if (ts > 0.85) textFit(c, `${T.brand.league}`, tx + tw / 2, by + bh / 2, tw * 0.5, bh * 0.62, pal.paperInk, { italic: T.italic });
  }
}

// crowd prompts: noise (meter), clap (beat), wave (crowd rising) on any shape
function drawPrompt(c, prompt, ts) {
  const { S, W, H, kind, T } = c;
  const pal = T.pal;
  const shape = shapeOf(kind, W, H);
  const beat = Math.floor(ts * 2) % 2;
  const text = pick(T, prompt);
  if (shape === 'strip' || shape === 'loop') {
    // team halves alternating on the beat, the prompt in every unit
    const f = Math.floor(ts * 3) % 2;
    eachUnit(c, shape === 'strip' ? W : Math.max(H * 8, 300), (x, w, i) => {
      if (prompt === 'wave') {
        S.rect(x, 0, w, H, pal.bg);
        drawCrowd(c, x, 0, w, H, ts, false);
        textFit(c, text, x + w / 2, H * 0.3, w * 0.7, H * 0.42, pal.ink, { italic: T.italic, shadow: pal.bg });
        return;
      }
      const tp = teamPal((i + f) % 2);
      S.rect(x, 0, w, H, tp.dark);
      stripes(c, tp.dark, lerpRGB(tp.dark, tp.main, 0.5), Math.max(8, H), 30, ts, x, 0, w, H);
      if (prompt === 'clap') {
        const isz = Math.max(1, Math.floor(H * 0.8 / 16));
        S.icon('hands', x + Math.round(H * 0.3), Math.round(H / 2 - 8 * isz), isz, beat ? pal.accent : pal.inkDim);
        S.icon('hands', x + w - Math.round(H * 0.3) - 16 * isz, Math.round(H / 2 - 8 * isz), isz, beat ? pal.accent : pal.inkDim);
      }
      textFit(c, text, x + w / 2, H / 2, w * 0.72, H * 0.62, beat ? pal.ink : tp.hot, { italic: T.italic, shadow: tp.deep });
    });
    return;
  }
  const tall = shape === 'tall';
  const m = margin(W, H);
  if (prompt === 'wave') {
    S.vgrad(0, 0, W, H, pal.sky ?? pal.bg2, pal.bg);
    drawCrowd(c, 0, Math.round(H * (tall ? 0.45 : 0.42)), W, H - Math.round(H * (tall ? 0.45 : 0.42)), ts, true);
    const words = text.split(' ');
    if (tall) words.forEach((wd, i) => textFit(c, wd, W / 2, H * (0.1 + i * 0.1), W - 2 * m, H * 0.07, i === words.length - 1 ? pal.accent : pal.ink, { shadow: pal.bg }));
    else textFit(c, text, W / 2, H * 0.2, W - 2 * m, H * 0.2, pal.ink, { italic: T.italic, shadow: pal.bg });
    return;
  }
  // noise / clap: team halves flashing, mascot, meter or hands
  const f = Math.floor(ts * 3) % 2;
  if (tall) {
    S.rect(0, 0, W, H >> 1, f ? PAL.team[0].main : PAL.team[0].dark);
    S.rect(0, H >> 1, W, H - (H >> 1), f ? PAL.team[1].dark : PAL.team[1].main);
  } else {
    S.rect(0, 0, W >> 1, H, f ? PAL.team[0].main : PAL.team[0].dark);
    S.rect(W >> 1, 0, W - (W >> 1), H, f ? PAL.team[1].dark : PAL.team[1].main);
  }
  if (prompt === 'clap') {
    const isz = Math.max(1, Math.floor(Math.min(W * 0.5, H * 0.42) / 16));
    const pulse = beat ? isz : Math.max(1, isz - 1);
    S.icon('hands', Math.round(W / 2 - 8 * pulse), Math.round(H * (tall ? 0.18 : 0.1) + (isz - pulse) * 8), pulse, beat ? pal.accent : PAL.white);
    textFit(c, text, W / 2, H * (tall ? 0.66 : 0.76), W - 2 * m, H * (tall ? 0.1 : 0.22), PAL.white, { italic: tall ? 0 : T.italic, shadow: 0x000000 });
    return;
  }
  const words = text.split(' ');
  if (tall) {
    if (T.mascot) T.mascot(S, W / 2, H * 0.16, W * 0.26, ts, 'cheer');
    words.forEach((wd, i) => textFit(c, wd, W / 2, H * (0.36 + i * 0.12), W - 2 * m, H * 0.08, i === words.length - 1 && f ? pal.accent : PAL.white, { shadow: 0 }));
  } else {
    const r = H * 0.2;
    if (T.mascot) T.mascot(S, m + r * 1.4, H * 0.45, r, ts, 'cheer');
    const tx = T.mascot ? m + r * 2.9 : m, tw = W - tx - m;
    // split the prompt over two lines at the middle space
    const sp = text.indexOf(' ', Math.floor(text.length / 2) - 2);
    const l1 = sp > 0 ? text.slice(0, sp) : text, l2 = sp > 0 ? text.slice(sp + 1) : '';
    const s2 = Math.min(fitScale(DISPLAY, l1, tw, H * 0.26, 0, T.italic), l2 ? fitScale(DISPLAY, l2, tw, H * 0.26, 0, T.italic) : 99);
    const lh2 = DISPLAY.h * s2 * 1.2, y1 = Math.round(H * 0.42 - (l2 ? lh2 : lh2 / 2));
    S.text(DISPLAY, l1, tx + tw / 2, y1, { scale: s2, color: PAL.white, italic: T.italic, shadow: 0, align: 'center' });
    if (l2) S.text(DISPLAY, l2, tx + tw / 2, Math.round(y1 + lh2), { scale: s2, color: f ? pal.accent : PAL.white, italic: T.italic, shadow: 0, align: 'center' });
  }
  // noise meter
  const mw = W - 4 * m, mh = Math.max(3, Math.round(H * (tall ? 0.03 : 0.07))), mx = 2 * m, my = Math.round(H * (tall ? 0.9 : 0.82));
  S.frame(mx - 2, my - 2, mw + 4, mh + 4, 1, PAL.white);
  const lvl = clamp01(ts / 5) * (0.9 + 0.1 * Math.sin(ts * 20));
  const seg = Math.max(2, Math.round(mh * 0.8));
  for (let x = 0; x < mw * lvl; x += seg + 1) S.rect(mx + x, my, seg, mh, x / mw > 0.8 ? pal.red : x / mw > 0.55 ? pal.accent : PAL.lime);
}

// rows of little supporters; the wave travels across them (arms up as it passes)
function drawCrowd(c, x, y, w, h, t, big) {
  const { S } = c;
  const r = Math.max(2, Math.round(h * (big ? 0.07 : 0.12)));
  const rows = big ? 3 : 1;
  const crest = ((t * 0.55) % 1.3 - 0.15) * w;
  const cols = [PAL.team[0].main, PAL.team[1].main, 0xffffff, c.T.pal.accent];
  for (let row = 0; row < rows; row++) {
    const ry = y + h - (rows - row) * r * 3.4 + r;
    for (let i = 0, px = x + r + (row % 2) * r * 1.5; px < x + w; i++, px += r * 3) {
      const near = Math.exp(-Math.pow((px - x - crest) / (w * 0.07), 2));
      const lift = Math.round(near * r * 1.6);
      const col = cols[(i + row) % cols.length];
      S.rect(px - r, ry - lift + r, r * 2, r * 2.4, col);
      S.disc(px, ry - lift, r * 0.85, 0xf0c8a0);
      if (near > 0.4) { S.rect(px - r * 1.2, ry - lift - r * 2.2, Math.max(1, r * 0.4), r * 2, col); S.rect(px + r * 0.8, ry - lift - r * 2.2, Math.max(1, r * 0.4), r * 2, col); }
    }
  }
}

// a crest of light racing round the bowl (scrolled by the shader: the picture itself is still)
function drawWaveLoop(c) {
  const { S, W, H, T } = c;
  S.clear(T.pal.bg);
  const cx = W / 2;
  for (let x = 0; x < W; x++) {
    const k = Math.exp(-Math.pow((x - cx) / (W * 0.07), 2));
    const h = Math.round(H * (0.12 + 0.82 * k));
    S.rect(x, H - h, 1, h, lerpRGB(T.pal.bg2, T.pal.accent, Math.min(1, k * 1.3)));
  }
  textFit(c, 'WAVE!', cx, H * 0.45, W * 0.12, H * 0.5, T.pal.paperInk);
}

// ------------------------------------------------------------------ countdown (and GO)
// Synced to MatchView.countdown: each number restarts its own 1-s animation (d.tn). n = 0 is GO.
function goFx(kind, t) {
  return {
    key: `go|${frameNo(t)}`, same: true, split: false, scroll: 0,
    flash: Math.max(0, 1 - t / 0.15) * 0.3, gain: 1 + 0.3 * Math.max(0, 1 - t / 0.4),
  };
}
function drawGo(c, t) {
  const { S, W, H, kind, T } = c;
  const shape = shapeOf(kind, W, H);
  const pulse = Math.floor(t * 8) % 2;
  S.clear(t < 0.08 ? PAL.warm : T.pal.bg);
  if (t >= 0.08) {
    const r = smooth(0.1, 0.6, t);
    const half = Math.round(W / 2 * r);
    S.rect(W / 2 - half, 0, half, H, PAL.team[0].main);
    S.rect(W / 2, 0, half, H, PAL.team[1].main);
  }
  const col = pulse ? PAL.white : T.pal.accent;
  if (shape === 'loop' || shape === 'strip') {
    eachUnit(c, Math.max(H * 4, 120), (x, w) => textFit(c, 'GO!', x + w / 2, H / 2, w * 0.7, H * 0.72, col, { italic: T.italic, shadow: T.pal.bg }));
    return;
  }
  const m = margin(W, H);
  const tall = shape === 'tall';
  if (!tall && T.burst && t > 0.1) {
    const k = smooth(0.1, 0.5, t);
    textFit(c, 'GO!', W / 2, H / 2, (W - 2 * m) * (0.6 + 0.4 * k), H * 0.62, col, { italic: T.italic, shadow: T.pal.bg });
  } else textFit(c, 'GO!', W / 2, H / 2, W - 2 * m, H * (tall ? 0.3 : 0.6), col, { italic: tall ? 0 : T.italic, shadow: T.pal.bg });
}

P.countdown = {
  fx(kind, st) {
    const { n, tn } = st.data;
    if (n === 0) return goFx(kind, tn);
    const anim = tn < 1.05;
    return {
      key: `cd|${n}|${st.data.overtime ? 1 : 0}|${anim ? frameNo(tn) : 'h'}`, same: false, split: true, scroll: 0,
      flash: Math.max(0, 1 - tn / 0.1) * 0.35, gain: 1 + 0.5 * Math.max(0, 1 - tn / 0.3),
    };
  },
  draw(c) {
    const { S, W, H, kind, d, v, T } = c;
    const pal = T.pal;
    const tn = d.tn;
    if (d.n === 0) { drawGo(c, tn); return; }
    const tp = teamPal(v);
    const num = String(d.n);
    const ot = d.overtime;
    const col = tn < 0.08 ? PAL.white : lerpRGB(tp.hot, ot ? pal.gold : PAL.white, smooth(0.08, 0.3, tn));
    const shape = shapeOf(kind, W, H);
    if (shape === 'loop' || shape === 'strip') {
      S.clear(ot ? lerpRGB(tp.dark, pal.gold, 0.25) : tp.dark);
      eachUnit(c, Math.max(H * 3, 100), (x, w, i) => {
        const cx = Math.round(x + w / 2);
        if (ot && i % 3 === 2) { textFit(c, pick(T, 'nextGoal'), cx, H / 2, w * 0.9, H * 0.4, pal.gold, { italic: T.italic }); return; }
        textFit(c, num, cx, H / 2, w * 0.4, H * 0.75, col);
        const ch = Math.round(H * 0.4), sh = Math.max(1, Math.round(H / 14));
        chevron(c, cx - Math.round(w * 0.32), Math.round(H / 2 - ch / 2), ch, sh, 1, tp.light);
        chevron(c, cx + Math.round(w * 0.32), Math.round(H / 2 - ch / 2), ch, sh, -1, tp.light);
      });
      return;
    }
    const tall = shape === 'tall';
    const m = margin(W, H);
    // backdrop: the theme's burst in this end's colours, slowly turning
    if (T.burst) T.burst(S, 0, 0, W, H, tn * 0.6 + d.n, tp.dark, lerpRGB(tp.dark, tp.main, 0.4));
    else S.vgrad(0, 0, W, H, tp.deep, pal.bg);
    const cy = Math.round(tall ? H * 0.5 : H * 0.53);
    const r = Math.round(Math.min(W * (tall ? 0.4 : 0.3), H * (tall ? 0.22 : 0.36)));
    S.disc(W / 2, cy, r * 0.92, lerpRGB(tp.dark, 0x000000, 0.35));
    segRing(c, W / 2, cy, r, Math.max(2, Math.round(r * 0.09)), 24, 1 - clamp01(tn), ot ? pal.gold : PAL.white, lerpRGB(tp.dark, 0x000000, 0.2));
    const base = fitScale(DISPLAY, num, r * 1.1, r * 1.25);
    const s = tn < 0.12 ? base + Math.max(1, Math.round(base * 0.2)) : base;
    S.text(DISPLAY, num, W / 2, Math.round(cy - DISPLAY.h * s / 2), { scale: s, color: col, align: 'center', shadow: tp.deep });
    if (!tall) {
      const hh = Math.max(7, Math.round(H * 0.1));
      const hw = Math.round(W * 0.34);
      tab(c, W / 2 - hw / 2, m - Math.round(hh * 0.2), hw, Math.round(hh * 1.4), ot ? pal.gold : pal.paper);
      textFit(c, ot ? pick(T, 'overtime') : 'KICKOFF', W / 2, m + hh * 0.5, hw * 0.7, hh, pal.paperInk, { italic: T.italic });
      const by = H - m - hh;
      S.rect(m, by, Math.round(W * 0.26), hh, PAL.team[0].main);
      S.rect(W - m - Math.round(W * 0.26), by, Math.round(W * 0.26), hh, PAL.team[1].main);
      textFit(c, `BLUE ${d.scores[0]}`, m + W * 0.13, by + hh / 2, W * 0.24, hh * 0.7, PAL.white);
      textFit(c, `${d.scores[1]} ORANGE`, W - m - W * 0.13, by + hh / 2, W * 0.24, hh * 0.7, PAL.white);
      if (ot) textFit(c, pick(T, 'nextGoal'), W / 2, by + hh / 2, W * 0.3, hh * 0.7, pal.gold);
    } else {
      textFit(c, ot ? 'OT' : 'GET', W / 2, H * 0.14, W - 2 * m, H * 0.06, PAL.white);
      textFit(c, 'READY', W / 2, H * 0.86, W - 2 * m, H * 0.05, PAL.white);
    }
  },
};

// ------------------------------------------------------------------ live play
// Jumbo: the theme's scoreboard with a rotating lower third (league, shots, saves, top scorer,
// fastest hit, presenting sponsor). Towers: clock, scores, sponsor logo. Ribbons: 10-s segments
// (team chevrons, live stats, sponsors, the crowd chant), final-seconds countdown, overtime banners.
// Board panels: the ad rotation (final seconds and overtime take them over). Bands: team chevrons.
const LIVE_SEG = 10, INFO_SEG = 5;
function liveMode(d) {
  if (d.overtime) return 'ot';
  if (d.clock <= 10 && d.clock > 0) return 'final';
  if (d.clock <= 0 && !d.kickoffPause) return 'zero';
  return 'run';
}
function infoItems(c) {
  const { d, T } = c;
  const s = d.stats || [{ shots: 0, saves: 0 }, { shots: 0, saves: 0 }];
  const items = [];
  const [a, b] = d.scores;
  items.push(a === b ? { text: `LEVEL  ${a} - ${b}` } : { text: `${teamPal(a > b ? 0 : 1).name} LEAD  ${Math.max(a, b)} - ${Math.min(a, b)}`, team: a > b ? 0 : 1 });
  items.push({ text: `SHOTS  ${s[0].shots} - ${s[1].shots}` });
  items.push({ text: `SAVES  ${s[0].saves} - ${s[1].saves}` });
  if (d.top) items.push({ text: `TOP SCORER  ${up(d.top.name)}  ${d.top.goals}`, team: d.top.team });
  if (d.fastest) items.push({ text: `FASTEST HIT  ${d.fastest} KM/H` });
  const sp = sponsorList(T)[Math.floor(c.t / (INFO_SEG * 6)) % sponsorList(T).length];
  items.push({ sponsor: sp });
  return items;
}

P.live = {
  fx(kind, st, T) {
    const d = st.data;
    if (d.go && d.goT < 1) return goFx(kind, d.goT);
    const mode = liveMode(d);
    const shape = shapeOf(kind, 2, 1);
    const sec = d.overtime ? Math.floor(d.otSec) : Math.ceil(d.clock - 1e-6);
    if (kind === 'board') {
      if (mode === 'final') return { key: `live|b|f|${sec}|${frameNo(st.t % 1, 15)}`, same: true, split: false, scroll: 0 };
      if (mode === 'zero') return { key: `live|b|z|${frameNo(st.t, 8)}`, same: true, split: false, scroll: 0 };
      if (mode === 'ot' && Math.floor(st.t / AD_ROT) % 2 === 1) return { key: `live|b|ot`, same: true, split: false, scroll: 0 };
      return adsFx(T, st.t, 'live');
    }
    if (kind === 'band') return { key: `live|band|${mode === 'ot' ? 1 : 0}`, same: false, split: true, scroll: 60 };
    if (shape === 'loop') {
      if (mode === 'final') return { key: `live|r|f|${sec}`, same: true, split: false, scroll: 0 };
      if (mode === 'zero') return { key: `live|r|z`, same: true, split: false, scroll: 160 };
      if (mode === 'ot') return { key: `live|r|ot|${d.scores}`, same: true, split: false, scroll: 70 };
      const seg = Math.floor(st.t / LIVE_SEG) % 4;
      const ts = st.t % LIVE_SEG;
      const statsKey = seg === 1 ? `${JSON.stringify(d.stats)}|${d.fastest}|${d.top && d.top.name}` : '';
      return {
        key: `live|r|${seg}|${d.scores}|${statsKey}|${seg === 2 && ts < INTRO ? frameNo(ts) : ''}|${seg === 3 ? frameNo(ts, 4) : ''}`,
        same: seg === 1 || seg === 2, split: seg === 0 || seg === 3, scroll: [36, 50, 40, 0][seg],
      };
    }
    const info = Math.floor(st.t / INFO_SEG), it = st.t % INFO_SEG;
    return {
      key: `live|${d.scores}|${mode}|${sec}|${mode === 'final' ? Math.floor(st.t * 2) : ''}|${shape === 'box' ? `${info}|${it < 0.4 ? frameNo(it) : ''}|${JSON.stringify(d.stats)}|${d.fastest}` : Math.floor(st.t / AD_ROT)}`,
      same: false, split: false, scroll: 0,
    };
  },
  draw(c) {
    const { S, W, H, kind, d, v, T } = c;
    if (d.go && d.goT < 1) { drawGo(c, d.goT); return; }
    const pal = T.pal;
    const tp = teamPal(v);
    const mode = liveMode(d);
    const shape = shapeOf(kind, W, H);
    if (kind === 'board') {
      if (mode === 'final') {
        const pulse = (c.t % 1) < 0.5;
        S.clear(pulse ? 0x5a0a06 : 0x2a0503);
        const sec = String(Math.ceil(d.clock - 1e-6));
        eachUnit(c, H * 3, (x, w) => textFit(c, sec, x + w / 2, H / 2, w * 0.6, H * 0.8, pulse ? pal.red : PAL.white));
        return;
      }
      if (mode === 'zero' || (mode === 'ot' && Math.floor(c.t / AD_ROT) % 2 === 1)) {
        S.clear(mode === 'ot' ? lerpRGB(pal.bg, pal.gold, 0.2) : pal.bg);
        const txt = mode === 'ot' ? pick(T, 'nextGoal') : pick(T, 'lastChance');
        eachUnit(c, W, (x, w) => {
          const isz = Math.max(1, Math.floor(H * 0.75 / 16));
          S.icon(mode === 'ot' ? 'crown' : 'flame', x + Math.round(H * 0.3), Math.round(H / 2 - 8 * isz), isz, pal.gold);
          textFit(c, txt, x + w / 2, H / 2, w - H * 2.5, H * 0.6, pal.gold, { italic: T.italic });
        });
        return;
      }
      drawAds(c, c.t);
      return;
    }
    if (kind === 'band') {
      S.clear(tp.dark);
      const sh = Math.max(1, Math.round(H / 10));
      const ch = Math.round(H * 0.6), step = Math.max(6, Math.round(H * 0.5));
      for (let xx = 2; xx < W - ch / 2; xx += step) chevron(c, xx, Math.round(H * 0.2), ch, sh * 2, v === 0 ? 1 : -1, (xx / step) % 3 < 1 ? tp.hot : tp.light);
      if (mode === 'ot') S.rect(0, 0, W, Math.max(1, Math.round(H * 0.08)), pal.gold);
      return;
    }
    if (shape === 'loop') {
      if (mode === 'final') {
        S.clear(0x300606);
        eachUnit(c, Math.max(H * 3, 120), (x, w) => textFit(c, String(Math.ceil(d.clock - 1e-6)), x + w / 2, H / 2, w * 0.5, H * 0.75, pal.red));
        return;
      }
      if (mode === 'zero' || mode === 'ot') {
        S.clear(mode === 'ot' ? lerpRGB(pal.bg, pal.gold, 0.18) : pal.bg);
        eachUnit(c, Math.max(H * 7, 260), (x, w, i) => {
          const txt = mode === 'zero' ? pick(T, 'lastChance') : i % 2 ? pick(T, 'nextGoal') : pick(T, 'overtime');
          const isz = Math.max(1, Math.floor(H * 0.6 / 16));
          S.icon(mode === 'ot' ? 'crown' : 'flame', x + 6, Math.round(H / 2 - 8 * isz), isz, pal.gold);
          textFit(c, txt, x + w / 2 + 8 * isz, H / 2, w - 24 * isz - 12, H * 0.56, i % 2 ? PAL.white : pal.gold, { italic: T.italic });
        });
        return;
      }
      const seg = Math.floor(c.t / LIVE_SEG) % 4;
      const ts = c.t % LIVE_SEG;
      if (seg === 0) {
        // team colours by half: chevrons streaming towards the other goal + score blocks
        S.clear(tp.dark);
        const sh = Math.max(1, Math.round(H / 12));
        eachUnit(c, Math.max(H * 10, 360), (x, w, i) => {
          if (i % 2 === 0) {
            const ch = Math.round(H * 0.6), step = Math.max(4, Math.round(H * 0.45));
            for (let xx = x + 4; xx < x + w - ch / 2; xx += step) chevron(c, xx, Math.round(H * 0.2), ch, sh * 2, v === 0 ? 1 : -1, (xx / step) % 3 === 0 ? tp.hot : tp.light);
          } else drawScoreUnit(c, x, w);
        });
      } else if (seg === 1) {
        // live stats ticker
        S.clear(pal.paper);
        const items = infoItems(c).filter((q) => q.text);
        eachUnit(c, Math.max(H * 7, 280), (x, w, i) => {
          const it = items[i % items.length];
          tab(c, x + 2, Math.round(H * 0.14), Math.round(H * 0.5), Math.round(H * 0.72), it.team != null ? teamPal(it.team).main : pal.accent);
          textFit(c, it.text, x + w / 2 + H * 0.2, H / 2, w - H * 1.2, H * 0.48, pal.paperInk, { italic: T.italic });
        });
      } else if (seg === 2) {
        S.clear(pal.bg);
        sponsorTicker(c, H * 8.5, ts, true);
      } else {
        // the crowd chant: each half for its own team
        const beat = Math.floor(ts * 4) % 2;
        S.clear(beat ? tp.main : tp.dark);
        eachUnit(c, Math.max(H * 7, 260), (x, w, i) => textFit(c, pick(T, 'chant', i, v), x + w / 2, H / 2, w * 0.86, H * 0.6, beat ? PAL.white : tp.hot, { italic: T.italic, shadow: tp.deep }));
      }
      return;
    }
    const m = margin(W, H);
    if (shape === 'tall') { drawTowerBoard(c, mode); return; }
    drawScoreboard(c, mode, m);
  },
};

function drawScoreUnit(c, x, w) {
  const { S, H, d, T } = c;
  S.rect(x, 0, w, H, T.pal.bg);
  const bw = Math.round(w * 0.14);
  S.rect(x, 0, bw, H, PAL.team[0].main);
  S.rect(x + w - bw, 0, bw, H, PAL.team[1].main);
  textFit(c, `${d.scores[0]}`, x + bw / 2, H / 2, bw * 0.8, H * 0.7, PAL.white);
  textFit(c, `${d.scores[1]}`, x + w - bw / 2, H / 2, bw * 0.8, H * 0.7, PAL.white);
  const label = d.overtime ? pick(T, 'overtime') : clockStr(d.clock);
  textFit(c, label, x + w / 2, H / 2, w * 0.6, H * 0.55, d.overtime ? T.pal.gold : T.pal.ink, { italic: T.italic });
}

function drawScoreboard(c, mode, m) {
  const { S, W, H, d, v, T } = c;
  const pal = T.pal;
  const tp = teamPal(v);
  S.vgrad(0, 0, W, H, pal.bg2, pal.bg);
  // header plate: league / venue (or overtime)
  const hh = Math.round(H * 0.13);
  S.rect(0, 0, W, hh, mode === 'ot' ? pal.gold : pal.paper);
  const vu = venueUnit(T);
  vu.logo(S, m, Math.round(hh * 0.08), Math.round(hh * 0.84), Infinity);
  textFit(c, mode === 'ot' ? `${pick(T, 'overtime')}  -  ${pick(T, 'nextGoal')}` : (T.brand.league ? `${T.brand.league}  -  ${T.brand.venue || T.brand.name}` : T.brand.name), W / 2, hh / 2, W * 0.7, hh * 0.6, pal.paperInk, { italic: T.italic });
  // team blocks
  const boxW = Math.round(W * 0.27), boxH = Math.round(H * 0.44), by = Math.round(H * 0.27);
  for (const tm of [0, 1]) {
    const p = PAL.team[tm];
    const bx = tm === 0 ? m : W - m - boxW;
    S.rect(bx, by, boxW, boxH, p.main);
    S.vgrad(bx, by, boxW, Math.round(boxH * 0.35), p.light, p.main);
    S.rect(bx, by + boxH - Math.max(2, boxH >> 4), boxW, Math.max(2, boxH >> 4), p.dark);
    const lh = Math.round(H * 0.07);
    tab(c, bx + boxW * 0.1, by - lh - 2, boxW * 0.8, lh + 2, pal.bg);
    textFit(c, p.name, bx + boxW / 2, by - lh / 2 - 1, boxW * 0.6, lh * 0.8, p.light);
    const ss = fitScale(DISPLAY, '00', boxW * 0.8, boxH * 0.75);
    S.text(DISPLAY, String(d.scores[tm]), bx + boxW / 2, by + Math.round((boxH - DISPLAY.h * ss) / 2), { scale: ss, color: PAL.white, align: 'center', shadow: p.dark });
  }
  // clock plate
  const cw = W - 4 * m - 2 * boxW, cx = W / 2;
  const ph = Math.round(boxH * 0.62), py = by + Math.round((boxH - ph) / 2);
  if (mode === 'final') {
    const pulse = (c.t % 1) < 0.5;
    S.rect(cx - cw / 2, py, cw, ph, pulse ? pal.red : 0x6a0a06);
    textFit(c, String(Math.ceil(d.clock - 1e-6)), cx, py + ph / 2, cw * 0.8, ph * 0.8, PAL.white);
  } else {
    S.rect(cx - cw / 2, py, cw, ph, mode === 'ot' ? pal.gold : pal.paper);
    const str = d.overtime ? otStr(d.otSec) : clockStr(d.clock);
    textFit(c, str, cx, py + ph / 2, cw * 0.84, ph * 0.66, pal.paperInk);
  }
  // lower third: rotating info, sliding in
  const lh = Math.round(H * 0.14), ly = H - lh - Math.round(m * 0.5);
  const items = infoItems(c);
  const info = Math.floor(c.t / INFO_SEG), it = c.t % INFO_SEG;
  const item = mode === 'final' ? { text: 'FINAL SECONDS' } : mode === 'zero' ? { text: pick(T, 'lastChance') } : items[info % items.length];
  const slide = Math.round((1 - smooth(0, 0.35, it)) * W);
  const lw = W - 2 * m;
  if (item.sponsor) {
    S.rect(m + slide, ly, lw, lh, pal.paper);
    textFit(c, 'PRESENTED BY', m + slide + lw * 0.17, ly + lh / 2, lw * 0.28, lh * 0.45, pal.paperInk);
    logoUnit(c, item.sponsor, m + slide + Math.round(lw * 0.34), ly, lw - Math.round(lw * 0.34), lh);
  } else {
    tab(c, m + slide, ly, lw, lh, mode === 'final' ? pal.red : item.team != null ? teamPal(item.team).main : pal.accent, 0.5);
    textFit(c, item.text, W / 2 + slide, ly + lh / 2, lw * 0.85, lh * 0.6, mode === 'final' ? PAL.white : item.team != null ? PAL.white : pal.paperInk, { italic: T.italic });
  }
  S.frame(0, 0, W, H, Math.max(2, Math.round(H * 0.012)), mode === 'final' ? pal.red : tp.dark);
}

function drawTowerBoard(c, mode) {
  const { S, W, H, d, v, T } = c;
  const pal = T.pal;
  const tp = teamPal(v);
  const m = margin(W, H);
  S.vgrad(0, 0, W, H, pal.bg2, pal.bg);
  const ph = Math.round(H * 0.1);
  S.rect(m, m, W - 2 * m, ph, mode === 'final' ? pal.red : mode === 'ot' ? pal.gold : pal.paper);
  textFit(c, d.overtime ? otStr(d.otSec) : clockStr(d.clock), W / 2, m + ph / 2, W - 4 * m, ph * 0.66, mode === 'final' ? PAL.white : pal.paperInk);
  const bh = Math.round(H * 0.18), y0 = m * 2 + ph;
  for (const tm of [0, 1]) {
    const p = PAL.team[tm], y = y0 + tm * (bh + m);
    S.rect(m, y, W - 2 * m, bh, p.main);
    S.vgrad(m, y, W - 2 * m, Math.round(bh * 0.35), p.light, p.main);
    textFit(c, String(d.scores[tm]), W / 2, y + bh / 2, W - 4 * m, bh * 0.72, PAL.white);
  }
  // presenting sponsor, changing with the board rotation
  const list = sponsorList(T);
  const sp = list[Math.floor(c.t / AD_ROT) % list.length];
  const ly = y0 + 2 * (bh + m) + m;
  const L = Math.min(W - 2 * m, H - ly - m - Math.round(H * 0.08));
  S.rect(0, ly - Math.round(m / 2), W, H - ly + Math.round(m / 2), sp.bg);
  sp.logo(S, Math.round(W / 2 - L / 2), ly, L, Infinity);
  textFit(c, sp.name.split(' ')[0], W / 2, ly + L + (H - ly - L) / 2, W - 2 * m, Math.min(H * 0.035, (H - ly - L) * 0.6), sp.fg);
  S.frame(0, 0, W, H, Math.max(1, W >> 6), tp.dark);
}

// ------------------------------------------------------------------ goal celebration
// 0.00-0.12 white flash | 0.12-0.45 the theme's burst + the title slams in | 0.45-1.70 held, text
// strobes | 1.70+ scorer card. The title is the goal's tag when it has one (HAT TRICK!, GOLDEN
// GOAL!, AIR MAIL! ... MANUAL.md §5). Ribbons/bands/boards/towers: the sweep races round the bowl
// from the goal that was scored in (0.12-1.10), then GOAL! and the scorer line.
export const GOAL_T = { flash: 0.12, slam: 0.45, card: 1.7, sweepEnd: 1.1, sweepOut: 1.9 };
function goalTitle(T, d, e) {
  if (d.ownGoal) return pick(T, 'ownGoal', e);
  if (d.tag) return pick(T, d.tag, e);
  return pick(T, 'goal', e);
}
P.goal = {
  fx(kind, st) {
    const t = st.t, d = st.data;
    const sweep = kind === 'jumbo' ? null : {
      team: d.team,
      progress: smooth(GOAL_T.flash, GOAL_T.sweepEnd, t),
      mix: t < GOAL_T.flash ? 0 : 1 - smooth(GOAL_T.sweepEnd + 0.3, GOAL_T.sweepOut, t),
    };
    return {
      key: `goal|${d.team}|${d.tag || ''}|${frameNo(t)}`, same: true, split: false,
      scroll: t < GOAL_T.card ? 220 : 110,
      flash: t < GOAL_T.flash ? 0.5 - t / GOAL_T.flash * 0.25 : Math.max(0, 0.2 - (t - GOAL_T.flash)),
      sweep, gain: (t < GOAL_T.flash ? 0.8 : 1.1) + 0.2 * Math.max(0, 1 - t / 0.8),
    };
  },
  draw(c) {
    const { S, W, H, kind, t, d, T } = c;
    const pal = T.pal;
    const tp = teamPal(d.team);
    if (t < GOAL_T.flash) { S.clear(PAL.white); return; }
    const strobe = Math.floor(t * 10) % 2;
    const title = goalTitle(T, d, c.e);
    const who = up(d.scorer || tp.name);
    const shape = shapeOf(kind, W, H);
    if (shape === 'loop' || shape === 'strip') {
      if (t < GOAL_T.card) {
        S.clear(strobe && t < 1.0 ? tp.light : tp.main);
        eachUnit(c, shape === 'strip' ? Math.max(H * 6, W / 2) : Math.max(H * 5, 160), (x, w) => {
          textFit(c, title, x + w / 2, H / 2, w * 0.74, H * 0.72, PAL.white, { italic: T.italic, shadow: tp.dark });
          const ch = Math.round(H * 0.5);
          chevron(c, x + 2, Math.round(H / 2 - ch / 2), ch, Math.max(1, H >> 4), 1, tp.hot);
          chevron(c, x + w - 3, Math.round(H / 2 - ch / 2), ch, Math.max(1, H >> 4), -1, tp.hot);
        });
      } else {
        stripes(c, tp.main, tp.dark, Math.max(8, H), 40, t);
        eachUnit(c, shape === 'strip' ? W : Math.max(H * 12, 420), (x, w, i) => {
          const line = d.ownGoal ? `${title}  ${who}` : i % 2 && d.tag ? `${title}  ${who}` : `${who}  ${d.speed} KM/H`;
          S.rect(x + 4, Math.round(H * 0.12), w - 8, Math.round(H * 0.76), tp.dark);
          const isz = Math.max(1, Math.floor(H * 0.6 / 16));
          S.icon('ball', x + 10, Math.round(H / 2 - 8 * isz), isz);
          textFit(c, line, x + w / 2 + 8 * isz, H / 2, w - 40 - 16 * isz, H * 0.6, PAL.white, { italic: T.italic });
        });
      }
      return;
    }
    const tall = shape === 'tall';
    const m = margin(W, H);
    if (t < GOAL_T.card) {
      const pulse = 0.82 + 0.18 * Math.abs(Math.sin(t * Math.PI * 4));
      T.burst(S, 0, 0, W, H, t, lerpRGB(0, tp.main, pulse), lerpRGB(0, tp.glow, pulse * 0.85));
      if (tall) {
        const words = title.replace(/!$/, '!').split(' ');
        const letters = words.length === 1 ? [...title] : words;
        const lh = (H - 2 * m) / letters.length;
        letters.forEach((ch, i) => {
          const appear = GOAL_T.flash + i * 0.05;
          if (t >= appear) textFit(c, ch, W / 2, m + lh * (i + 0.5), W - 2 * m, lh * 0.82, strobe && t < 0.8 ? tp.hot : PAL.white, { shadow: tp.dark });
        });
        return;
      }
      const base = fitScale(DISPLAY, title, W * 0.84, H * 0.5, 0, T.italic);
      const land = smooth(GOAL_T.flash, GOAL_T.slam, t);
      const s = Math.max(1, Math.round(base * (1.3 - 0.3 * land)));
      const col = t < 0.8 && strobe ? tp.hot : PAL.white;
      const bandH = Math.round(DISPLAY.h * base * 1.3);
      S.rect(0, Math.round(H / 2 - bandH / 2), W, bandH, lerpRGB(tp.dark, 0, 0.3), 0.85);
      const ch = Math.round(bandH * 0.8), sh = Math.max(2, Math.round(H / 40));
      const step = Math.max(8, Math.round(W * 0.045));
      const off = Math.floor(t * 120) % step;
      for (let k = -1; k < 3; k++) {
        const dx = k * step + off;
        chevron(c, dx, Math.round(H / 2 - ch / 2), ch, sh, 1, k === 1 ? tp.hot : tp.glow);
        chevron(c, W - 1 - dx, Math.round(H / 2 - ch / 2), ch, sh, -1, k === 1 ? tp.hot : tp.glow);
      }
      S.text(DISPLAY, title, W / 2, Math.round(H / 2 - DISPLAY.h * s / 2), { scale: s, color: col, align: 'center', italic: T.italic, shadow: tp.dark });
      if (T.mascot && t > GOAL_T.slam) T.mascot(S, W - m - H * 0.13, H - m - H * 0.13, H * 0.1, t, 'cheer');
      confetti(c, t, (W * H) / 1400, [pal.gold, PAL.white, tp.light]);
      return;
    }
    // scorer card
    const ct = t - GOAL_T.card;
    S.vgrad(0, 0, W, H, tp.main, tp.dark);
    stripes(c, tp.dark, lerpRGB(tp.dark, tp.main, 0.35), Math.max(10, Math.round(Math.min(W, H) / 5)), 30, t, 0, Math.round(H * 0.72), W, H - Math.round(H * 0.72));
    if (tall) {
      textFit(c, d.ownGoal ? 'OWN' : 'GOAL', W / 2, H * 0.12, W - 2 * m, H * 0.07, PAL.white);
      const isz = Math.max(1, Math.floor((W - 2 * m) / 16 * 0.7));
      S.icon('ball', Math.round(W / 2 - 8 * isz), Math.round(H * 0.25), isz);
      textFit(c, String(d.speed), W / 2, H * 0.62, W - 2 * m, H * 0.12, PAL.white);
      textFit(c, 'KM/H', W / 2, H * 0.74, W - 2 * m, H * 0.05, tp.hot);
      textFit(c, who, W / 2, H * 0.88, W - 2 * m, H * 0.05, PAL.white, { font: SMALL });
    } else {
      const hdr = d.ownGoal ? title : d.tag ? title : 'GOAL SCORED BY';
      const hw = Math.round(W * 0.56), hh = Math.round(H * 0.11);
      tab(c, W / 2 - hw / 2, m, hw, hh, d.tag ? pal.gold : pal.paper);
      textFit(c, hdr, W / 2, m + hh / 2, hw * 0.78, hh * 0.66, pal.paperInk, { italic: T.italic });
      textFit(c, who, W / 2, H * 0.36, W - 2 * m, H * 0.2, PAL.white, { italic: T.italic, shadow: tp.dark });
      if (d.assist && !d.ownGoal) textFit(c, `ASSIST  ${up(d.assist)}`, W / 2, H * 0.52, W * 0.7, H * 0.07, PAL.warm);
      const isz = Math.max(1, Math.floor(H * 0.18 / 16));
      const sp = `${d.speed}`;
      const ss = fitScale(DISPLAY, sp, W * 0.3, H * 0.18);
      const us = Math.max(1, Math.round(ss / 2));
      const sw = textWidth(DISPLAY, sp, ss) + 16 * isz + 3 * m + textWidth(SMALL, 'KM/H', us);
      let x = Math.round(W / 2 - sw / 2);
      const yc = Math.round(H * 0.69);
      S.icon('ball', x, yc - 8 * isz, isz);
      x += 16 * isz + m;
      S.text(DISPLAY, sp, x, yc - Math.round(DISPLAY.h * ss / 2), { scale: ss, color: PAL.white });
      x += textWidth(DISPLAY, sp, ss) + m;
      S.text(SMALL, 'KM/H', x, yc + Math.round(DISPLAY.h * ss / 2) - SMALL.h * us, { scale: us, color: tp.hot });
      // the score now
      const bh = Math.round(H * 0.1), bw = Math.round(W * 0.4), by = H - m - bh;
      S.rect(W / 2 - bw / 2, by, bw, bh, pal.paper);
      textFit(c, `${PAL.team[0].name} ${d.scores[0]} - ${d.scores[1]} ${PAL.team[1].name}`, W / 2, by + bh / 2, bw * 0.9, bh * 0.62, pal.paperInk);
    }
    wipe(c, ct, 0.2, tp.hot);
  },
};

function confetti(c, t, n, cols) {
  const f = frameNo(t * 0.5);
  for (let i = 0; i < n; i++) c.S.rect(Math.floor(hash(i, 7, f) * c.W), Math.floor(hash(i, 8, f) * c.H), 2, 2, cols[i % cols.length]);
}

// ------------------------------------------------------------------ replay
// presented by the theme's replay sponsor: board panels all show its ad (a bowl takeover)
P.replay = {
  fx(kind, st, T) {
    if (kind === 'board' && tieIn(T, 'replay')) return { key: `rp|b|${adFrame(st.t)}`, same: true, split: false, scroll: 0, gain: 0.95 };
    return { key: `rp|${st.data.team}|${frameNo(st.t * 0.5)}`, same: true, split: false, scroll: LOOP_KINDS[kind] ? 90 : 0, gain: 0.9 };
  },
  draw(c) {
    const { S, W, H, kind, t, d, T } = c;
    const pal = T.pal;
    const tp = teamPal(d.team);
    const dot = (t % 1) < 0.6;
    const who = up(d.scorer || tp.name);
    const sp = tieIn(T, 'replay');
    const shape = shapeOf(kind, W, H);
    if (shape === 'strip') {
      if (sp) { drawAd(c, sp, 0, 0, W, H, t); return; }
    }
    if (shape === 'loop' || shape === 'strip') {
      S.clear(tp.dark);
      eachUnit(c, Math.max(H * 8, 300), (x, w, i) => {
        if (sp && i % 3 === 2) { logoUnit(c, sp, x, 0, w, H); return; }
        const r = Math.max(2, Math.round(H * 0.18));
        if (dot) S.disc(x + 6 + r, H / 2, r, pal.red);
        textFit(c, i % 3 === 1 ? who : pick(T, 'replay'), x + w / 2 + r, H / 2, w - 4 * r - 12, H * 0.55, i % 3 === 1 ? tp.hot : PAL.white, { italic: T.italic });
      });
      return;
    }
    const tall = shape === 'tall';
    const m = margin(W, H);
    S.vgrad(0, 0, W, H, pal.bg2, pal.bg);
    S.vgrad(0, Math.round(H * 0.55), W, H - Math.round(H * 0.55), pal.bg, tp.dark);
    S.frame(0, 0, W, H, Math.max(2, Math.round(Math.min(W, H) * 0.02)), tp.main);
    const bh = Math.max(7, Math.round(H * (tall ? 0.04 : 0.09)));
    if (dot) S.disc(m + bh / 2, m + bh / 2, bh / 2, pal.red);
    S.text(bh >= 16 ? DISPLAY : SMALL, 'REPLAY', m + bh + Math.round(bh * 0.4), m, { scale: Math.max(1, Math.floor(bh / (bh >= 16 ? 8 : 7))), color: PAL.white });
    if (tall) {
      const top = m * 2 + bh, len = H * (sp ? 0.53 : 0.9) - top;
      textUp(c, pick(T, 'replay'), W * 0.38, top + len / 2, len, W * 0.46, PAL.white, { italic: T.italic, shadow: tp.dark });
      textUp(c, who, W * 0.78, top + len / 2, len * 0.9, W * 0.26, tp.hot);
      if (sp) {
        const L = W - 2 * m;
        S.rect(0, Math.round(H * 0.55), W, H, sp.bg);
        sp.logo(S, m, Math.round(H * 0.6), L, t);
        textFit(c, sp.name.split(' ')[0], W / 2, H * 0.6 + L + H * 0.06, W - 2 * m, H * 0.04, sp.fg);
      }
      return;
    }
    textFit(c, pick(T, 'replay'), W / 2, H * 0.38, W * 0.6, H * 0.24, PAL.white, { italic: T.italic, shadow: tp.dark });
    const ch = Math.round(H * 0.2), sh = Math.max(2, Math.round(H / 50));
    const off = Math.floor(t * 40) % Math.max(8, Math.round(W * 0.04));
    for (let k = 0; k < 2; k++) {
      chevron(c, Math.round(W * 0.12) - off - k * Math.round(W * 0.04), Math.round(H * 0.38 - ch / 2), ch, sh, -1, tp.light);
      chevron(c, Math.round(W * 0.88) + off + k * Math.round(W * 0.04), Math.round(H * 0.38 - ch / 2), ch, sh, 1, tp.light);
    }
    textFit(c, `${d.ownGoal ? 'OWN GOAL' : 'GOAL'}  ${who}  ${d.speed} KM/H`, W / 2, H * 0.58, W - 4 * m, H * 0.07, tp.hot);
    if (sp) presentedBy(c, sp, m);
  },
};

// "presented by" strip along the bottom of a jumbo
function presentedBy(c, sp, m) {
  const { W, H, T } = c;
  const lh = Math.round(H * 0.15), ly = H - lh - Math.round(m * 0.5), lw = W - 2 * m;
  c.S.rect(m, ly, lw, lh, T.pal.paper);
  textFit(c, 'PRESENTED BY', m + lw * 0.17, ly + lh / 2, lw * 0.28, lh * 0.42, T.pal.paperInk);
  logoUnit(c, sp, m + Math.round(lw * 0.34), ly, lw - Math.round(lw * 0.34), lh);
}

// ------------------------------------------------------------------ event cards
// One card layout per shape, filled from a spec:
//   { icon, iconTint, title, sub, big (number line), bigUnit, bg, fg, accent, strobe, tie (sponsor),
//     mood (mascot mood on the jumbo), art(c) (extra effects) }
function card(c, spec) {
  const { S, W, H, kind, t, T } = c;
  const { icon, iconTint, title, sub, big, bigUnit, bg, fg, accent, strobe, tie, mood } = spec;
  const shape = shapeOf(kind, W, H);
  const m = margin(W, H);
  if (shape === 'loop') {
    S.clear(bg);
    eachUnit(c, Math.max(H * 5, 300), (x, w, i) => {
      if (tie && i % 3 === 2) { logoUnit(c, tie, x, 0, w, H); return; }
      const isz = Math.max(1, Math.floor(H * 0.7 / 16));
      S.icon(icon, x + 6, Math.round(H / 2 - 8 * isz), isz, iconTint);
      const txt = i % 3 === 1 && (sub || big) ? (big ? `${big} ${bigUnit || ''}`.trim() : sub) : title;
      textFit(c, txt, x + w / 2 + 8 * isz, H / 2, w - 24 * isz - 12, H * 0.62, strobe && i % 3 === 0 ? accent : fg, { italic: T.italic });
    });
    return;
  }
  if (shape === 'strip') {
    S.clear(bg);
    stripes(c, bg, lerpRGB(bg, accent, 0.18), Math.max(8, H), 40, t);
    const isz = Math.max(1, Math.floor(H * 0.8 / 16));
    S.icon(icon, Math.round(H * 0.3), Math.round(H / 2 - 8 * isz), isz, iconTint);
    const tieW = tie ? Math.round(H * 1.1) : 0;
    const x0 = Math.round(H * 0.3) + 16 * isz + Math.round(H * 0.3);
    const avail = W - x0 - tieW - Math.round(H * 0.4);
    const second = big ? `${big} ${bigUnit || ''}`.trim() : sub;
    const tw = second ? avail * 0.58 : avail;
    textFit(c, title, x0 + tw / 2, H / 2, tw, H * 0.66, strobe ? accent : fg, { italic: T.italic, shadow: lerpRGB(bg, 0x000000, 0.5) });
    if (second) textFit(c, second, x0 + tw + (avail - tw) / 2, H / 2, avail - tw - H * 0.2, H * 0.44, accent, { italic: T.italic });
    if (tie) {
      S.rect(W - tieW, 0, tieW, H, tie.bg);
      tie.logo(S, W - tieW + Math.round(H * 0.1), Math.round(H * 0.05), Math.round(H * 0.9), Infinity);
    }
    wipe(c, t, 0.18, accent);
    return;
  }
  S.clear(bg);
  if (spec.burst && T.burst) T.burst(S, 0, 0, W, H, t, bg, lerpRGB(bg, accent, 0.22));
  S.frame(0, 0, W, H, Math.max(2, Math.round(Math.min(W, H) * 0.025)), strobe ? accent : lerpRGB(bg, accent, 0.5));
  if (shape === 'tall') {
    const isz = Math.max(1, Math.floor((W - 2 * m) / 16));
    S.icon(icon, Math.round(W / 2 - 8 * isz), Math.round(H * 0.05), isz, iconTint);
    const tieL = tie ? Math.round(W * 0.6) : 0;
    const top = Math.round(H * 0.05) + 16 * isz + m, bot = H - m - (tie ? tieL + m * 2 : 0);
    const len = bot - top;
    const second = big ? `${big} ${bigUnit || ''}`.trim() : sub;
    textUp(c, title, W * (second ? 0.4 : 0.5), top + len / 2, len, W * (second ? 0.5 : 0.7), fg, { italic: T.italic, shadow: lerpRGB(bg, 0x000000, 0.6) });
    if (second) textUp(c, second, W * 0.8, top + len / 2, len * 0.9, W * 0.24, accent);
    if (tie) {
      S.rect(m, H - m - tieL - Math.round(m * 1.5), W - 2 * m, tieL + Math.round(m * 1.5), tie.bg);
      tie.logo(S, Math.round(W / 2 - tieL / 2), H - m - tieL - Math.round(m * 0.75), tieL, Infinity);
    }
  } else {
    const bodyH = tie ? H * 0.8 : H;
    let tx = m * 2;
    if (mood && T.mascot) {
      const r = bodyH * 0.18;
      T.mascot(S, tx + r * 1.4, bodyH * 0.45, r, t, mood);
      tx += r * 2.9;
    } else {
      const isz = Math.max(1, Math.floor(bodyH * 0.42 / 16));
      S.icon(icon, tx, Math.round(bodyH * 0.42 - 8 * isz), isz, iconTint);
      tx += 16 * isz + m * 2;
    }
    const tw = W - tx - m * 2;
    textFit(c, title, tx + tw / 2, bodyH * (big ? 0.3 : 0.4), tw, bodyH * 0.28, fg, { italic: T.italic, shadow: lerpRGB(bg, 0x000000, 0.6) });
    if (big) {
      const r = textFit(c, big, tx + tw / 2 - tw * 0.08, bodyH * 0.66, tw * 0.6, bodyH * 0.28, accent, { italic: T.italic });
      if (bigUnit) c.S.text(SMALL, bigUnit, Math.round(tx + tw / 2 - tw * 0.08 + r.w / 2 + m), Math.round(bodyH * 0.66 + r.h / 2 - SMALL.h * Math.max(1, Math.round(r.s / 2))), { scale: Math.max(1, Math.round(r.s / 2)), color: fg });
      if (sub) textFit(c, sub, tx + tw / 2, bodyH * 0.88, tw, bodyH * 0.07, fg);
    } else if (sub) textFit(c, sub, tx + tw / 2, bodyH * 0.7, tw, bodyH * 0.1, accent);
    if (tie) presentedBy(c, tie, m);
  }
  if (spec.art) spec.art(c);
  wipe(c, t, 0.18, accent);
}

// card program from a spec function; dur/strobe rate per card, the theme's tie-in sponsor by name
function cardProgram(name, { scroll = 120, flash = 0.25, gain = 1.15, spec }) {
  return {
    fx(kind, st) {
      return { key: `${name}|${st.data.team ?? ''}|${frameNo(st.t * 0.5)}`, same: true, split: false, scroll: LOOP_KINDS[kind] ? scroll : 0, flash: Math.max(0, flash - st.t * 1.5), gain };
    },
    draw(c) { card(c, { tie: tieIn(c.T, name), ...spec(c) }); },
  };
}
const teamTone = (c) => { const tp = teamPal(c.d.team); return { bg: tp.dark, fg: PAL.white, accent: tp.hot, iconTint: tp.light }; };
const name = (c) => up(c.d.name);

P.save = cardProgram('save', { spec: (c) => ({ ...teamTone(c), icon: 'shield', title: pick(c.T, 'save', c.e), sub: name(c), strobe: Math.floor(c.t * 6) % 2 && c.t < 0.8 }) });
P.epicSave = cardProgram('epicSave', {
  flash: 0.45, gain: 1.3, scroll: 160,
  spec: (c) => {
    const tp = teamPal(c.d.team), s = Math.floor(c.t * 8) % 2;
    return {
      icon: 'shield', iconTint: s ? c.T.pal.gold : tp.light, title: pick(c.T, 'epicSave', c.e), sub: name(c), bg: s && c.t < 1.2 ? tp.main : tp.dark, fg: s ? c.T.pal.gold : PAL.white,
      accent: c.T.pal.gold, strobe: s, burst: true, mood: 'shock',
      art: (cc) => { if (!LOOP_KINDS[cc.kind]) { const f = frameNo(cc.t * 0.5); for (let i = 0; i < 40; i++) cc.S.rect(Math.floor(hash(i, 1, f) * cc.W), Math.floor(hash(i, 2, f) * cc.H), 2, 2, cc.T.pal.gold); } },
    };
  },
});
P.demo = cardProgram('demo', {
  flash: 0.3, scroll: 150,
  spec: (c) => {
    const s = Math.floor(c.t * 10) % 2 && c.t < 0.6;
    const sub = c.d.attacker && c.d.victim ? `${up(c.d.attacker)} > ${up(c.d.victim)}` : up(c.d.attacker || '');
    const title = c.d.streak > 1 ? `${['', '', 'DOUBLE', 'TRIPLE'][Math.min(3, c.d.streak)] || 'MULTI'} DEMO!` : pick(c.T, 'demo', c.e);
    return {
      icon: 'skull', iconTint: PAL.white, title: c.kind === 'tower' ? 'DEMO!' : title, sub, bg: s ? 0x6a0a06 : 0x2a0503, fg: s ? PAL.white : c.T.pal.red, accent: teamPal(c.d.team).hot, strobe: s,
      art: (cc) => { if (!LOOP_KINDS[cc.kind] && cc.t < 1.2) { const f = frameNo(cc.t * 0.5), n = Math.round(120 * (1 - cc.t / 1.2)); for (let i = 0; i < n; i++) cc.S.rect(Math.floor(hash(i, 3, f) * cc.W), Math.floor(hash(i, 4, f) * cc.H), 2, 2, cc.T.pal.red); } },
    };
  },
});
P.lastMinute = cardProgram('lastMinute', {
  flash: 0, gain: 1.1, scroll: 100,
  spec: (c) => { const s = Math.floor(c.t * 4) % 2; return { icon: 'flame', iconTint: PAL.white, title: c.kind === 'tower' ? '1:00' : pick(c.T, 'lastMinute', c.e), sub: c.kind === 'tower' ? 'LEFT' : '1:00 TO GO', bg: s ? 0x5a2400 : 0x2c1200, fg: s ? c.T.pal.gold : PAL.white, accent: 0xff9a2a, strobe: s }; },
});
P.shot = cardProgram('shot', { flash: 0.12, gain: 1.1, spec: (c) => ({ ...teamTone(c), icon: 'ball', iconTint: PAL.white, title: pick(c.T, 'shot', c.e), sub: name(c), strobe: Math.floor(c.t * 6) % 2 && c.t < 0.5 }) });
P.aerial = cardProgram('aerial', {
  flash: 0.12, gain: 1.15, scroll: 140,
  spec: (c) => ({ ...teamTone(c), bg: lerpRGB(teamPal(c.d.team).dark, c.T.pal.sky ?? c.T.pal.bg2, 0.45), icon: 'boost', title: pick(c.T, 'aerial', c.e), sub: name(c), strobe: Math.floor(c.t * 6) % 2 && c.t < 0.5, burst: true }),
});
P.clear = cardProgram('clear', { flash: 0, gain: 1.05, spec: (c) => ({ ...teamTone(c), icon: 'chevron', title: pick(c.T, 'clear', c.e), sub: name(c) }) });
P.centre = cardProgram('centre', { flash: 0, gain: 1.05, spec: (c) => ({ ...teamTone(c), icon: 'ball', iconTint: PAL.white, title: pick(c.T, 'centre', c.e), sub: name(c) }) });
P.firstTouch = cardProgram('firstTouch', { flash: 0, gain: 1.05, spec: (c) => ({ ...teamTone(c), icon: 'ball', iconTint: PAL.white, title: pick(c.T, 'firstTouch', c.e), sub: name(c) }) });
P.bigHit = cardProgram('bigHit', {
  flash: 0.2, gain: 1.2, scroll: 200,
  spec: (c) => {
    const s = Math.floor(c.t * 8) % 2 && c.t < 0.8;
    return {
      icon: 'flame', iconTint: c.T.pal.gold, title: pick(c.T, 'bigHit', c.e), big: String(c.d.speed), bigUnit: 'KM/H',
      sub: c.d.record ? `FASTEST TODAY  ${name(c)}` : name(c), bg: s ? 0x5a1a00 : 0x2a0c00, fg: PAL.white, accent: c.T.pal.gold, strobe: s,
      art: (cc) => {
        // speed lines streaming left
        if (LOOP_KINDS[cc.kind]) return;
        const f = frameNo(cc.t);
        for (let i = 0; i < 24; i++) {
          const y = Math.floor(hash(i, 9, 0) * cc.H), L = cc.W * (0.05 + hash(i, 10, 0) * 0.1);
          const x = cc.W - ((f * 18 + hash(i, 11, 0) * cc.W * 2) % (cc.W + L));
          cc.S.rect(x, y, L, Math.max(1, Math.round(cc.H / 120)), 0xffd08a, 0.7);
        }
      },
    };
  },
});
P.nearMiss = cardProgram('nearMiss', {
  flash: 0.2, gain: 1.15, scroll: 140,
  spec: (c) => {
    const s = Math.floor(c.t * 8) % 2 && c.t < 0.8;
    const title = c.d.what === 'bar' ? pick(c.T, 'bar', c.e) : c.d.what === 'post' ? pick(c.T, 'post', c.e) : pick(c.T, 'nearMiss', c.e);
    return { ...teamTone(c), icon: 'ball', iconTint: PAL.white, title, sub: c.d.name ? name(c) : pick(c.T, 'nearMiss', c.e + 1), strobe: s, mood: 'shock' };
  },
});
P.feat = cardProgram('feat', {
  flash: 0.35, gain: 1.25, scroll: 160,
  spec: (c) => {
    const s = Math.floor(c.t * 6) % 2;
    return { icon: c.d.kind === 'extermination' ? 'skull' : 'crown', iconTint: c.T.pal.gold, title: pick(c.T, c.d.kind || 'savior', c.e), sub: name(c), bg: teamPal(c.d.team).dark, fg: s ? c.T.pal.gold : PAL.white, accent: c.T.pal.gold, strobe: s, burst: true, mood: 'cheer' };
  },
});

// ------------------------------------------------------------------ match end
// 16-s loop: WINNER (0-4) -> MVP (4-8) -> FINAL SCORE (8-12) -> THANKS (12-16)
P.matchEnd = {
  fx(kind, st) {
    const seg = Math.floor(st.t / 4) % 4;
    return { key: `me|${st.data.winner}|${seg}|${frameNo(st.t * 0.5)}`, same: true, split: false, scroll: LOOP_KINDS[kind] ? 70 : 0, flash: st.t < 0.15 ? 0.6 : 0, gain: 1.15 };
  },
  draw(c) {
    const { S, W, H, kind, t, d, T } = c;
    const pal = T.pal;
    const win = d.winner;
    const tp = teamPal(win ?? 0);
    const seg = Math.floor(t / 4) % 4, ts = t % 4;
    const f = frameNo(t * 0.5);
    const title = win == null ? 'MATCH OVER' : `${tp.name} WINS!`;
    const shape = shapeOf(kind, W, H);
    if (shape === 'loop' || shape === 'strip') {
      S.clear(win == null ? pal.bg : tp.dark);
      const items = [title, d.mvp ? `MVP ${up(d.mvp)}` : 'GG', `${d.scores[0]} - ${d.scores[1]}`, T.brand.venue ? `THANKS FOR COMING` : 'GG'];
      eachUnit(c, shape === 'strip' ? W : Math.max(H * 5, 300), (x, w, i) => {
        const isz = Math.max(1, Math.floor(H * 0.6 / 16));
        const k = shape === 'strip' ? seg : (i + seg) % 4;
        S.icon(k === 1 ? 'crown' : 'star', x + 6, Math.round(H / 2 - 8 * isz), isz, pal.gold);
        textFit(c, items[k], x + w / 2 + 8 * isz, H / 2, w - 24 * isz - 12, H * 0.6, k === 1 ? pal.gold : PAL.white, { italic: T.italic });
      });
      for (let i = 0; i < W / 12; i++) S.px(Math.floor(hash(i, 5, f) * W), Math.floor(hash(i, 6, f) * H), PAL.white);
      return;
    }
    const tall = shape === 'tall';
    const m = margin(W, H);
    if (seg === 0) {
      if (win != null) T.burst(S, 0, 0, W, H, t, tp.main, tp.light); else S.vgrad(0, 0, W, H, PAL.dim, pal.bg);
      const isz = Math.max(1, Math.floor(Math.min(W * 0.3, H * 0.3) / 16));
      if (win != null) S.icon('crown', Math.round(W / 2 - 8 * isz), m, isz);
      if (tall) {
        const top = m + 16 * isz + m, len = H - top - m;
        textUp(c, win == null ? 'GG' : tp.name, W * 0.36, top + len / 2, len, W * 0.46, PAL.white, { shadow: tp.dark });
        if (win != null) textUp(c, 'WINS!', W * 0.76, top + len / 2, len * 0.8, W * 0.3, pal.gold, { shadow: tp.dark });
      } else textFit(c, title, W / 2, H * 0.62, W - 2 * m, H * 0.3, PAL.white, { italic: T.italic, shadow: tp.dark });
    } else if (seg === 1) {
      S.vgrad(0, 0, W, H, 0x3a2a00, pal.bg);
      const isz = Math.max(1, Math.floor(Math.min(W * 0.3, H * 0.28) / 16));
      S.icon('crown', Math.round(W / 2 - 8 * isz), m, isz);
      textFit(c, 'MVP', W / 2, H * (tall ? 0.42 : 0.5), W - 2 * m, H * (tall ? 0.08 : 0.16), pal.gold);
      textFit(c, up(d.mvp || '-'), W / 2, H * (tall ? 0.6 : 0.75), W - 2 * m, H * (tall ? 0.05 : 0.18), d.mvp ? teamPal(d.mvpTeam).light : PAL.white, { italic: tall ? 0 : T.italic });
    } else if (seg === 2) {
      S.vgrad(0, 0, W, H, pal.bg2, pal.bg);
      textFit(c, 'FINAL', W / 2, m + H * 0.07, W * 0.5, H * 0.1, pal.inkDim);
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
    } else {
      // thanks for coming: the mascot waves goodbye
      S.vgrad(0, 0, W, H, pal.sky ?? pal.bg2, pal.bg);
      const r = tall ? W * 0.3 : H * 0.24;
      if (T.mascot) T.mascot(S, tall ? W / 2 : m + r * 1.5, tall ? H * 0.2 : H * 0.5, r, t, win != null ? 'cheer' : 'idle');
      if (tall) {
        const top = H * 0.2 + r * 1.6, len = H - top - m;
        textUp(c, 'THANKS FOR COMING!', W * 0.4, top + len / 2, len, W * 0.46, pal.gold, { shadow: pal.bg });
        if (T.brand.venue) textUp(c, T.brand.venue, W * 0.8, top + len / 2, len * 0.9, W * 0.24, PAL.white);
        confetti(c, t, (W * H) / 900, [pal.gold, PAL.white, tp.light]);
        return;
      }
      const tx = !T.mascot ? m : m + r * 3, tw = W - tx - m;
      textFit(c, 'THANKS FOR', tx + tw / 2, H * (tall ? 0.45 : 0.32), tw, H * (tall ? 0.05 : 0.12), PAL.white, { italic: tall ? 0 : T.italic });
      textFit(c, 'COMING!', tx + tw / 2, H * (tall ? 0.53 : 0.5), tw, H * (tall ? 0.06 : 0.16), pal.gold, { italic: tall ? 0 : T.italic, shadow: pal.bg });
      if (T.brand.venue) textFit(c, T.brand.venue, tx + tw / 2, H * (tall ? 0.65 : 0.72), tw, H * (tall ? 0.035 : 0.08), pal.ink);
    }
    confetti(c, t, (W * H) / 900, [pal.gold, PAL.white, tp.light]);
    wipe(c, ts, 0.25, pal.gold);
  },
};

export const PROGRAMS = P;
