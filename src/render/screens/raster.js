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

  // ---------------------------------------------------------------- shapes (logos, art)
  // Everything is sampled at LED centres (x + 0.5, y + 0.5), so shapes are crisp LED art at any size.

  // filled polygon (even-odd), pts = [x0, y0, x1, y1, ...] in view coordinates (floats allowed)
  poly(pts, c, a = 1) {
    const n = pts.length >> 1;
    if (n < 3) return;
    let ymin = Infinity, ymax = -Infinity;
    for (let i = 1; i < pts.length; i += 2) { ymin = Math.min(ymin, pts[i]); ymax = Math.max(ymax, pts[i]); }
    const xs = [];
    for (let y = Math.floor(ymin); y <= Math.ceil(ymax); y++) {
      const sy = y + 0.5;
      xs.length = 0;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const yi = pts[i * 2 + 1], yj = pts[j * 2 + 1];
        if ((yi > sy) !== (yj > sy)) xs.push(pts[i * 2] + (sy - yi) / (yj - yi) * (pts[j * 2] - pts[i * 2]));
      }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const x0 = Math.ceil(xs[k] - 0.5), x1 = Math.ceil(xs[k + 1] - 0.5);
        if (x1 > x0) this.rect(x0, y, x1 - x0, 1, c, a);
      }
    }
  }

  // filled ellipse / circle
  ellipse(cx, cy, rx, ry, c, a = 1) {
    if (rx <= 0 || ry <= 0) return;
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
      const dy = (y + 0.5 - cy) / ry;
      if (dy * dy > 1) continue;
      const hw = rx * Math.sqrt(1 - dy * dy);
      const x0 = Math.ceil(cx - hw - 0.5), x1 = Math.ceil(cx + hw - 0.5);
      if (x1 > x0) this.rect(x0, y, x1 - x0, 1, c, a);
    }
  }
  disc(cx, cy, r, c, a = 1) { this.ellipse(cx, cy, r, r, c, a); }

  // ring between radii r0 < r1, optionally only the arc a0..a1 (radians, 0 = right, clockwise on screen)
  ring(cx, cy, r0, r1, c, a0 = 0, a1 = Math.PI * 2) {
    const full = a1 - a0 >= Math.PI * 2 - 1e-6;
    for (let y = Math.floor(cy - r1); y <= Math.ceil(cy + r1); y++) {
      for (let x = Math.floor(cx - r1); x <= Math.ceil(cx + r1); x++) {
        const dx = x + 0.5 - cx, dy = y + 0.5 - cy, d2 = dx * dx + dy * dy;
        if (d2 > r1 * r1 || d2 < r0 * r0) continue;
        if (!full) {
          let ang = Math.atan2(dy, dx); if (ang < a0) ang += Math.PI * 2;
          if (ang < a0 || ang > a1) continue;
        }
        this.rect(x, y, 1, 1, c);
      }
    }
  }

  // thick line (a quad), w in LEDs
  line(x0, y0, x1, y1, w, c, a = 1) {
    const dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy) || 1;
    const nx = -dy / L * w / 2, ny = dx / L * w / 2;
    this.poly([x0 + nx, y0 + ny, x1 + nx, y1 + ny, x1 - nx, y1 - ny, x0 - nx, y0 - ny], c, a);
  }

  // diagonal highlight band (a glint over lit LEDs): LEDs brighter than `min` inside the band at
  // position `pos` (view x of the band's centre at y = 0) move towards white by k
  glint(x, y, w, h, pos, width, k = 0.6, min = 0x30) {
    const d = this.data;
    for (let yy = 0; yy < h; yy++) {
      const cx = pos + yy * 0.6;
      const xa = Math.max(x, Math.floor(cx - width / 2)), xb = Math.min(x + w, Math.ceil(cx + width / 2));
      const py = y + yy + this.oy;
      if (py < this.cy0 || py >= this.cy1) continue;
      for (let xx = xa; xx < xb; xx++) {
        const px = xx + this.ox;
        if (px < this.cx0 || px >= this.cx1) continue;
        const i = (py * this.w + px) * 4;
        if (Math.max(d[i], d[i + 1], d[i + 2]) < min) continue;
        d[i] += (255 - d[i]) * k; d[i + 1] += (255 - d[i + 1]) * k; d[i + 2] += (255 - d[i + 2]) * k;
      }
    }
  }

  // draw with fn(tmp) into a temporary w x h surface, then copy it here turned 90 degrees
  // anticlockwise (it reads bottom to top), its top-left corner at (x, y): h wide, w tall. LEDs the
  // drawing left at `key` stay as they were here.
  rotated(w, h, x, y, fn, key = 0xff00fe) {
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    const T = new Surface(w, h);
    T.clear(key);
    fn(T);
    const kp = (key >> 16 & 255) | (key & 0xff00) | ((key & 255) << 16);
    for (let ty = 0; ty < h; ty++) for (let tx = 0; tx < w; tx++) {
      const i = (ty * w + tx) * 4, d = T.data;
      if (((d[i]) | (d[i + 1] << 8) | (d[i + 2] << 16)) === kp) continue;
      this.px(x + ty, y + (w - 1 - tx), (d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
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
