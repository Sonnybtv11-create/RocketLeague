// Renders arena-screen content in Node, LED-for-LED, to PNG sheets: no browser needed. For designing
// and reviewing content programs (src/render/screens/programs.js).
//
//   node tools/screens-preview.mjs <program> [--team=0|1] [--t=0,0.2,1] [--dots=3] [--out=shots/screens]
//   node tools/screens-preview.mjs fonts          font + icon sheet
//
// One sheet per program: a row per time, each row shows the jumbo, a tower, a ribbon and a board at
// the temporary stadium sizes (both team variants of the loop kinds). --dots=N draws each LED as an
// N x N cell with a dark gap, like a close-up of the panel.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { ContentSurface } from '../src/render/screens/content.js';
import { sampleData, FORCE_LOOP } from '../src/render/screens/director.js';
import { Surface } from '../src/render/screens/raster.js';
import { SMALL, MEDIUM, LARGE, DISPLAY } from '../src/render/screens/fonts.js';
import { ICONS } from '../src/render/screens/icons.js';

const args = process.argv.slice(2);
const opt = (k, d) => { const a = args.find((x) => x.startsWith(`--${k}=`)); return a ? a.split('=')[1] : d; };
const prog = args.find((a) => !a.startsWith('--')) || 'goal';
const team = Number(opt('team', 0));
const dots = Number(opt('dots', 1));
const outDir = opt('out', 'shots/screens');
fs.mkdirSync(outDir, { recursive: true });

// ---------------------------------------------------------------- PNG
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function writePNG(file, w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; rgba.copy ? rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4) : raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

// ---------------------------------------------------------------- canvas
class Canvas {
  constructor(w, h) { this.w = w; this.h = h; this.d = Buffer.alloc(w * h * 4); for (let i = 3; i < this.d.length; i += 4) this.d[i] = 255; this.fill(0x202430); }
  fill(c) { for (let i = 0; i < this.w * this.h; i++) { this.d[i * 4] = c >> 16; this.d[i * 4 + 1] = (c >> 8) & 255; this.d[i * 4 + 2] = c & 255; } }
  // blit a Surface region, each LED as an n x n cell (n >= 3: dark gaps between LEDs)
  blit(S, sx, sy, sw, sh, dx, dy, n = 1) {
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      const i = ((sy + y) * S.w + sx + x) * 4;
      for (let yy = 0; yy < n; yy++) for (let xx = 0; xx < n; xx++) {
        const gap = n >= 3 && (xx === n - 1 || yy === n - 1);
        const X = dx + x * n + xx, Y = dy + y * n + yy;
        if (X < 0 || Y < 0 || X >= this.w || Y >= this.h) continue;
        const o = (Y * this.w + X) * 4;
        this.d[o] = gap ? 8 : S.data[i]; this.d[o + 1] = gap ? 8 : S.data[i + 1]; this.d[o + 2] = gap ? 10 : S.data[i + 2];
      }
    }
  }
}

// the temporary stadium's native sizes (ribbons: one loop tile of the lower ring)
const SIZES = { jumbo: [800, 450], tower: [120, 450], ribbon: [1024, 60], board: [533, 80] };

if (prog === 'fonts') {
  const S = new Surface(900, 420);
  S.clear(0x000000);
  const line = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789 !?.:-+/%()<>#&';
  let y = 4;
  S.text(SMALL, line, 4, y, { color: 0xffffff }); y += 12;
  S.text(SMALL, line, 4, y, { color: 0xffc83a, scale: 2 }); y += 20;
  S.text(MEDIUM, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789!?', 4, y, { color: 0x6fa8ff }); y += 20;
  S.text(LARGE, 'GOAL! SAVE 123', 4, y, { color: 0xffb067 }); y += 34;
  S.text(DISPLAY, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 4, y, { color: 0xffffff, scale: 3 }); y += 30;
  S.text(DISPLAY, '0123456789 !?-+:.', 4, y, { color: 0xffffff, scale: 3 }); y += 30;
  S.text(DISPLAY, 'GOAL!', 4, y, { color: 0x2a8cff, scale: 10, italic: 0.3 });
  let x = 4;
  for (const name of Object.keys(ICONS)) { S.icon(name, x, 360, 3, 0x1f6bff); x += 54; }
  const C = new Canvas(900 * 2, 420 * 2);
  C.blit(S, 0, 0, 900, 420, 0, 0, 2);
  writePNG(path.join(outDir, 'fonts.png'), C.w, C.h, C.d);
  console.log('wrote', path.join(outDir, 'fonts.png'));
  process.exit(0);
}

const ts = opt('t', null) ? opt('t').split(',').map(Number) : (() => { const L = FORCE_LOOP[prog] || 4; return Array.from({ length: 6 }, (_, i) => +(i * L / 6).toFixed(2)); })();
const dataFn = sampleData(prog, team);
const id = prog === 'freeplay' ? 'attract' : prog;
const surf = Object.fromEntries(Object.entries(SIZES).map(([k, [w, h]]) => [k, new ContentSurface(k, w, h, { zones: k === 'jumbo' ? 2 : 1 })]));

const only = opt('kind', null);
if (only) {
  // grid of frames for one kind (2 columns), both variants stacked
  const [w, h] = SIZES[only];
  const cols = only === 'tower' ? 6 : (w > 700 ? 1 : 2);
  const rows = Math.ceil(ts.length / cols);
  const C2 = new Canvas(cols * (w * dots + 8), rows * (2 * h * dots + 12));
  ts.forEach((t, i) => {
    surf[only].step({ id, t, data: dataFn(t), epoch: i }, 1, true);
    C2.blit(surf[only].S, 0, 0, w, 2 * h, (i % cols) * (w * dots + 8), Math.floor(i / cols) * (2 * h * dots + 12), dots);
  });
  const f2 = path.join(outDir, `${prog}-${only}.png`);
  writePNG(f2, C2.w, C2.h, C2.d);
  console.log('wrote', f2);
  process.exit(0);
}
const n = dots;
const rowH = (400 + 8 + 2 * 50 + 4 + 2 * 80 + 16) * n;
const C = new Canvas((640 + 8 + 100 + 8 + 1024) * n + 16, rowH * ts.length);
ts.forEach((t, r) => {
  const st = { id, t, data: dataFn(t), epoch: r };
  const y0 = r * rowH;
  for (const k of Object.keys(surf)) surf[k].step(st, 1, true);
  C.blit(surf.jumbo.S, 0, 0, 640, 360, 0, y0, n);
  C.blit(surf.jumbo.S, 0, 360, 640, 360, 0, y0 + 360 * n + 4, 1); // orange-end variant, small
  C.blit(surf.tower.S, 0, 0, 100, 400, (640 + 8) * n, y0, n);
  const rx = (640 + 8 + 100 + 8) * n;
  C.blit(surf.ribbon.S, 0, 0, 1024, 100, rx, y0, n);
  C.blit(surf.board.S, 0, 0, 533, 160, rx, y0 + (100 + 8) * n, n);
  C.blit(surf.board.S, 0, 0, 491, 160, rx + 533 * n + 4, y0 + (100 + 8) * n, n); // loop wrap check
  const fx = surf.ribbon.fx;
  console.log(`t=${t}: jumbo key ${surf.jumbo.fx.key}  ribbon scroll ${fx.scroll} split ${fx.split} flash ${(fx.flash || 0).toFixed(2)} sweep ${fx.sweep ? JSON.stringify(fx.sweep) : '-'}  jumbo avg ${surf.jumbo.mean(0).map((v) => v.toFixed(2))}`);
});
const file = path.join(outDir, `${prog}${opt('team', null) !== null ? '-' + team : ''}.png`);
writePNG(file, C.w, C.h, C.d);
console.log('wrote', file);
