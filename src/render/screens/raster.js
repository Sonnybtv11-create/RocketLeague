// Native-resolution LED framebuffer: one byte quad per LED, drawn with integer coordinates only
// (no anti-aliasing, no browser text), so what the content programs draw is exactly what each LED
// emits. Pure JS: runs in the browser and in Node (tests, tools/screens-preview.mjs).
//
// Colours are 0xRRGGBB sRGB. Row 0 is the TOP row of the display.
import { glyph, textWidth } from './fonts.js';
import { ICONS } from './icons.js';

const LE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const pack = LE
  ? (c) => (0xff000000 | ((c & 0xff) << 16) | (c & 0xff00) | ((c >> 16) & 0xff)) >>> 0
  : (c) => (((c & 0xffffff) << 8) | 0xff) >>> 0;

// sRGB byte -> linear float (for light emission averages)
const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) { const c = i / 255; LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
export const srgbToLinear = (b) => LIN[b];

export class Surface {
  constructor(w, h) {
    this.w = w; this.h = h;
    this.data = new Uint8Array(w * h * 4);
    this.u32 = new Uint32Array(this.data.buffer);
    this.version = 0;          // bumped on every completed redraw
    // clip rectangle (programs draw variant rows / zones through it)
    this.cx0 = 0; this.cy0 = 0; this.cx1 = w; this.cy1 = h;
    // origin offset (drawing into a sub-rectangle as if it were a whole display)
    this.ox = 0; this.oy = 0;
  }

  // draw into the sub-rectangle (x, y, w, h) as if it were the whole surface
  view(x, y, w, h) { this.ox = x; this.oy = y; this.cx0 = x; this.cy0 = y; this.cx1 = x + w; this.cy1 = y + h; return this; }
  resetView() { this.ox = 0; this.oy = 0; this.cx0 = 0; this.cy0 = 0; this.cx1 = this.w; this.cy1 = this.h; return this; }

  clear(c = 0) { this.rect(-1e5, -1e5, 2e5, 2e5, c); }

  // solid (alpha = 1) or blended rectangle
  rect(x, y, w, h, c, a = 1) {
    x = Math.round(x) + this.ox; y = Math.round(y) + this.oy; w = Math.round(w); h = Math.round(h);
    let x0 = Math.max(this.cx0, x), y0 = Math.max(this.cy0, y);
    const x1 = Math.min(this.cx1, x + w), y1 = Math.min(this.cy1, y + h);
    if (x1 <= x0 || y1 <= y0 || a <= 0) return;
    if (a >= 1) {
      const p = pack(c);
      for (let yy = y0; yy < y1; yy++) this.u32.fill(p, yy * this.w + x0, yy * this.w + x1);
      return;
    }
    const r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255, d = this.data;
    for (let yy = y0; yy < y1; yy++) {
      let i = (yy * this.w + x0) * 4;
      for (let xx = x0; xx < x1; xx++, i += 4) {
        d[i] += (r - d[i]) * a; d[i + 1] += (g - d[i + 1]) * a; d[i + 2] += (b - d[i + 2]) * a;
      }
    }
  }

  // multiply what is already there (fades to black, dimming a layer)
  dim(x, y, w, h, k) {
    x = Math.round(x) + this.ox; y = Math.round(y) + this.oy;
    const x0 = Math.max(this.cx0, x), y0 = Math.max(this.cy0, y);
    const x1 = Math.min(this.cx1, x + Math.round(w)), y1 = Math.min(this.cy1, y + Math.round(h));
    const d = this.data;
    for (let yy = y0; yy < y1; yy++) {
      let i = (yy * this.w + x0) * 4;
      for (let xx = x0; xx < x1; xx++, i += 4) { d[i] *= k; d[i + 1] *= k; d[i + 2] *= k; }
    }
  }

  px(x, y, c) {
    x = Math.round(x) + this.ox; y = Math.round(y) + this.oy;
    if (x < this.cx0 || y < this.cy0 || x >= this.cx1 || y >= this.cy1) return;
    this.u32[y * this.w + x] = pack(c);
  }

  // vertical gradient, one colour per LED row (stepped, like a real panel)
  vgrad(x, y, w, h, c0, c1) {
    for (let i = 0; i < h; i++) this.rect(x, y + i, w, 1, lerpRGB(c0, c1, h > 1 ? i / (h - 1) : 0));
  }
  hgrad(x, y, w, h, c0, c1) {
    for (let i = 0; i < w; i++) this.rect(x + i, y, 1, h, lerpRGB(c0, c1, w > 1 ? i / (w - 1) : 0));
  }

  frame(x, y, w, h, t, c) {
    this.rect(x, y, w, t, c); this.rect(x, y + h - t, w, t, c);
    this.rect(x, y + t, t, h - 2 * t, c); this.rect(x + w - t, y + t, t, h - 2 * t, c);
  }

  // Text. opts: { scale, color, italic (LEDs of shear per glyph row x scale), align: 'left'|'center'|'right',
  // spacing (extra font px between glyphs), shadow (colour drawn 1 LED down-right first) }.
  // y is the top of the cap height. Returns the drawn width.
  text(font, str, x, y, opts = {}) {
    str = String(str);
    const s = Math.max(1, Math.round(opts.scale || 1));
    const sp = opts.spacing || 0;
    // italic shear shifts upper rows right: count it in the width so centring stays true
    const shear = opts.italic ? Math.round((font.h - 1) * opts.italic * s) : 0;
    const w = textWidth(font, str, s, sp) + shear;
    if (opts.align === 'center') x -= Math.floor(w / 2);
    else if (opts.align === 'right') x -= w;
    x = Math.round(x); y = Math.round(y);
    if (opts.shadow !== undefined) this._text(font, str, x + s, y + s, s, sp, opts.shadow, opts.italic || 0);
    this._text(font, str, x, y, s, sp, opts.color ?? 0xffffff, opts.italic || 0);
    return w;
  }
  _text(font, str, x, y, s, sp, color, italic) {
    let cx = x;
    for (const ch of str) {
      if (ch === ' ') { cx += (font.space + font.gap + sp) * s; continue; }
      const g = glyph(font, ch);
      const yo = Math.round((font.h - g.h) * s); // shorter fallback glyphs sit on the baseline
      for (let gy = 0; gy < g.h; gy++) {
        const shear = italic ? Math.round((font.h - 1 - gy) * italic * s) : 0;
        let run = -1;
        for (let gx = 0; gx <= g.w; gx++) {
          const on = gx < g.w && g.bits[gy * g.w + gx];
          if (on && run < 0) run = gx;
          else if (!on && run >= 0) {
            this.rect(cx + run * s + shear, y + yo + gy * s, (gx - run) * s, s, color);
            run = -1;
          }
        }
      }
      cx += (g.w + font.gap + sp) * s;
    }
  }

  // icon: tint colour for '#', light/dark tint derived
  icon(name, x, y, scale = 1, tint = 0xffffff) {
    const ic = ICONS[name];
    if (!ic) return;
    const s = Math.max(1, Math.round(scale));
    const map = {
      '#': tint, l: lerpRGB(tint, 0xffffff, 0.5), d: lerpRGB(0, tint, 0.45),
      w: 0xffffff, g: 0x9aa0ab, k: 0x000000, y: 0xffd23a, o: 0xff8a1f, r: 0xff3a1a,
    };
    for (let iy = 0; iy < ic.h; iy++) for (let ix = 0; ix < ic.w; ix++) {
      const ch = ic.px[iy * ic.w + ix];
      if (ch === '.') continue;
      this.rect(x + ix * s, y + iy * s, s, s, map[ch]);
    }
  }

  // average linear colour of a rectangle, sampled on a stride (cheap: ~1/stride^2 of the LEDs)
  average(x, y, w, h, stride = 4, out = [0, 0, 0]) {
    const d = this.data;
    let r = 0, g = 0, b = 0, n = 0;
    const x1 = Math.min(this.w, x + w), y1 = Math.min(this.h, y + h);
    const off = stride >> 1;
    for (let yy = Math.max(0, y) + Math.min(off, h - 1); yy < y1; yy += stride) {
      let i = (yy * this.w + Math.max(0, x)) * 4;
      for (let xx = Math.max(0, x); xx < x1; xx += stride, i += stride * 4) { r += LIN[d[i]]; g += LIN[d[i + 1]]; b += LIN[d[i + 2]]; n++; }
    }
    out[0] = n ? r / n : 0; out[1] = n ? g / n : 0; out[2] = n ? b / n : 0;
    return out;
  }

  get(x, y) {
    const i = (y * this.w + x) * 4, d = this.data;
    return (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
  }
}

export function lerpRGB(a, b, t) {
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const r = ((a >> 16) & 255) + ((((b >> 16) & 255) - ((a >> 16) & 255)) * t);
  const g = ((a >> 8) & 255) + ((((b >> 8) & 255) - ((a >> 8) & 255)) * t);
  const bl = (a & 255) + (((b & 255) - (a & 255)) * t);
  return (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(bl);
}
