// Sponsor ads: lays out one sponsor (themes/*.js) on any display shape, animated. MANUAL.md §9.
//
//   drawAd(c, sp, x, y, w, h, t, opts)   sp = sponsor; t = seconds since this ad came up
//   adFrame(t)                           redraw key part for an ad at time t (see ANIM below)
//   logoUnit(c, sp, x, y, w, h)          small "logo + name" unit (tickers, presented-by strips)
//
// Shapes (by aspect): strip (w >= 4h: boards, ribbon units), tall (w <= 0.6h: towers), box (jumbo).
// Intro over the first INTRO seconds: the sponsor colour wipes in behind a bright edge, the logo
// pops in (its own intro), the wordmark slides in, the tagline types out. After that the sponsor's
// decor keeps the background moving, and a glint crosses the ad every GLINT_EVERY seconds.
// Pure JS (Node-safe).
import { DISPLAY, SMALL, MEDIUM, textWidth } from './fonts.js';
import { lerpRGB } from './raster.js';

export const INTRO = 1.2;          // s of intro animation (full redraw rate)
export const IDLE_FPS = 12;        // redraw rate of the moving background after the intro
export const GLINT_EVERY = 5;      // s between glints
const GLINT_DUR = 0.5;

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

// key part of an ad's picture at time t: every frame during the intro and glints, IDLE_FPS between
export function adFrame(t, fps = 30) {
  if (t < INTRO) return `i${Math.floor(t * fps)}`;
  const g = (t - INTRO) % GLINT_EVERY;
  if (g > GLINT_EVERY - GLINT_DUR) return `g${Math.floor(t * fps)}`;
  return `d${Math.floor(t * IDLE_FPS)}`;
}

function fit(font, str, maxW, maxH, italic = 0) {
  const w1 = textWidth(font, str, 1) + (font.h - 1) * italic;
  return Math.max(1, Math.floor(Math.min(maxW / Math.max(1, w1), maxH / font.h)));
}
// the font for a line at most `h` LEDs tall: DISPLAY once its 2-px strokes fit, else SMALL / MEDIUM
function faceFor(h) { return h >= 16 ? DISPLAY : h >= 14 ? MEDIUM : SMALL; }

// relative luminance of an sRGB colour (0..1), and a readable text colour on `bg`
function lum(c) { return (0.2126 * ((c >> 16) & 255) + 0.7152 * ((c >> 8) & 255) + 0.0722 * (c & 255)) / 255; }
export function readable(bg, prefer) {
  const d = Math.abs(lum(bg) - lum(prefer));
  if (d > 0.4) return prefer;
  return lum(bg) > 0.55 ? 0x111522 : 0xffffff;
}

// text typed out over [t0, t1]
function typed(str, t, t0, t1) { const n = Math.round(str.length * smooth(t0, t1, t)); return str.slice(0, n); }


export function drawAd(c, sp, x, y, w, h, t, opts = {}) {
  const { S } = c;
  const it = opts.italic ?? (c.T ? c.T.italic : 0.2);
  const shape = w >= 4 * h ? 'strip' : w <= 0.6 * h ? 'tall' : 'box';
  // background + decor
  S.rect(x, y, w, h, sp.bg);
  if (sp.decor) sp.decor(S, x, y, w, h, t);
  const tag = sp.tagline || '';
  if (shape === 'strip') {
    const m = Math.max(1, Math.round(h * 0.08));
    const L = Math.round(h * 0.84);
    const lx = x + Math.round(h * 0.3), ly = y + Math.round((h - L) / 2);
    sp.logo(S, lx, ly, L, t);
    const tx = lx + L + Math.round(h * 0.35);
    const avail = x + w - tx - Math.round(h * 0.3);
    const withTag = tag && w >= 7 * h;
    const nameW = withTag ? avail * 0.5 : avail;
    const font = faceFor(h * 0.62);
    const s = fit(font, sp.name, nameW, h * 0.62, it);
    const slide = Math.round((1 - smooth(0.1, 0.5, t)) * w * 0.25);
    const ny = y + Math.round((h - font.h * s) / 2);
    S.text(font, sp.name, tx + slide, ny, { scale: s, color: sp.fg, italic: it, shadow: sp.shadow });
    if (withTag) {
      const nw = textWidth(font, sp.name, s) + Math.round((font.h - 1) * it * s);
      const gx = tx + nw + Math.round(h * 0.5);
      const gw = x + w - gx - Math.round(h * 0.3);
      if (gw > h) {
        // accent rule, then the tagline typed out
        S.rect(gx - Math.round(h * 0.25), y + Math.round(h * 0.22), Math.max(1, m), Math.round(h * 0.56), sp.accent);
        const tf = faceFor(h * 0.34);
        const ts = fit(tf, tag, gw, h * 0.34);
        S.text(tf, typed(tag, t, 0.45, 1.0), gx, y + Math.round((h - tf.h * ts) / 2), { scale: ts, color: lerpRGB(sp.fg, sp.bg, 0.15) });
      }
    }
  } else if (shape === 'box') {
    const m = Math.max(2, Math.round(Math.min(w, h) * 0.06));
    const L = Math.round(Math.min(w * 0.5, h * 0.5));
    sp.logo(S, x + Math.round((w - L) / 2), y + m, L, t);
    const font = DISPLAY;
    const s = fit(font, sp.name, w - 2 * m, h * 0.2, it);
    const ny = y + m + L + Math.round(h * 0.04);
    const slide = Math.round((1 - smooth(0.15, 0.55, t)) * w * 0.5);
    S.text(font, sp.name, x + w / 2 + slide, ny, { scale: s, color: sp.fg, italic: it, shadow: sp.shadow, align: 'center' });
    if (tag) {
      // tagline on an accent band along the bottom
      const bh = Math.round(h * 0.13), by = y + h - bh - Math.round(m * 0.6);
      const bw = Math.round(w * smooth(0.4, 0.7, t));
      S.rect(x + Math.round((w - bw) / 2), by, bw, bh, sp.accent);
      const ts = fit(DISPLAY, tag, w * 0.86, bh * 0.62);
      S.text(DISPLAY, typed(tag, t, 0.6, 1.1), x + w / 2, by + Math.round((bh - DISPLAY.h * ts) / 2), { scale: ts, color: readable(sp.accent, sp.bg), align: 'center' });
    }
  } else {
    const m = Math.max(2, Math.round(w * 0.08));
    const L = w - 2 * m;
    sp.logo(S, x + m, y + Math.round(h * 0.06), L, t);
    // the wordmark runs up the tower (like a vertical banner), the tagline in a column beside it
    const top = y + Math.round(h * 0.06) + L + m * 2;
    const len = y + h - m - top;                       // length along the tower
    const colW = w - 2 * m;
    const nameT = tag ? Math.round(colW * 0.62) : colW, tagT = colW - nameT - m;
    const k = smooth(0.15, 0.55, t);
    const ns = fit(DISPLAY, sp.name, len, nameT * 0.9, it);
    S.rotated(len, nameT, x + m, top, (R) => {
      R.text(DISPLAY, sp.name, len / 2 - (1 - k) * len, Math.round((nameT - DISPLAY.h * ns) / 2), { scale: ns, color: sp.fg, italic: it, shadow: sp.shadow, align: 'center' });
    });
    if (tag && tagT > 6) {
      const tf = faceFor(tagT * 0.6);
      const ts = fit(tf, tag, len, tagT * 0.6);
      S.rect(x + m + nameT + Math.floor(m / 2) - 1, top, Math.max(1, Math.round(m * 0.4)), len, sp.accent);
      S.rotated(len, tagT, x + m + nameT + m, top, (R) => {
        R.text(tf, typed(tag, t, 0.5, 1.1), len / 2, Math.round((tagT - tf.h * ts) / 2), { scale: ts, color: sp.fg, align: 'center' });
      });
    }
  }
  // intro wipe: the ad reveals left to right behind a bright edge
  if (t < 0.3) {
    const fx = x + Math.round(w * smooth(0, 0.3, t));
    S.rect(fx, y, x + w - fx, h, opts.under ?? 0x000000);
    S.rect(fx, y, Math.max(1, Math.round(Math.min(w, h) * 0.06)), h, sp.accent);
  }
  // glint
  if (t >= INTRO) {
    const g = (t - INTRO) % GLINT_EVERY;
    if (g > GLINT_EVERY - GLINT_DUR) {
      const k = (g - (GLINT_EVERY - GLINT_DUR)) / GLINT_DUR;
      S.glint(x, y, w, h, x - h + k * (w + 2 * h), Math.max(3, h * 0.25), 0.55);
    }
  }
}

// compact unit: logo + name on the sponsor colour (tickers, "presented by" strips)
export function logoUnit(c, sp, x, y, w, h, opts = {}) {
  const { S } = c;
  S.rect(x, y, w, h, sp.bg);
  const L = Math.round(h * 0.8);
  const font = faceFor(h * 0.5);
  const s = fit(font, sp.name, w - L - h * 0.9, h * 0.5, opts.italic ?? 0.2);
  const tw = textWidth(font, sp.name, s) + L + Math.round(h * 0.3);
  let lx = x + Math.round((w - tw) / 2);
  sp.logo(S, lx, y + Math.round((h - L) / 2), L, Infinity);
  lx += L + Math.round(h * 0.3);
  S.text(font, sp.name, lx, y + Math.round((h - font.h * s) / 2), { scale: s, color: sp.fg, italic: opts.italic ?? 0.2, shadow: sp.shadow });
}
