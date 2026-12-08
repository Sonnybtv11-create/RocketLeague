// Frame sequences of the arena screens in the real renderer, tiled into one PNG (one cell per frame,
// labelled with time, program and program time). For checking animation timing and smoothness.
//
//   node tools/screens-seq.mjs out.png --prog=goal:0 --times=0,0.05,0.1 [--cam=x,y,z,tx,ty,tz] [--crop=x,y,w,h]
//   node tools/screens-seq.mjs out.png --real=goal|countdown|end --every=0.1 --n=24 [--cam=...] [--crop=...]
//
//   node tools/screens-seq.mjs out.png --progs=goal:0@1,save@1,demo@0.5   (one cell per forced program)
//   node tools/screens-seq.mjs out.png --dolly=x,y,z,tx,ty,tz:x,y,z,tx,ty,tz --n=24 --query=screens=live   (moving camera)
//   --prog    forces a program at exact times (window.__screens.force('<prog>@<t>'))
//   --real    plays the real thing: 'countdown' (kickoff countdown + GO), 'goal' (puts the ball in the
//             orange goal: GOAL event -> celebration -> replay), 'end' (blue leads 3-2, clock set to --clock, default 0.5 s)
//   --crop    region of the 1920x1080 viewport (CSS px) to keep, default the whole view
//   --fw      width of each cell in the sheet (px), --cols cells per row
//   --q, --gpu (default on), --query extra URL parameters
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { extname, join, dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('/opt/node-tools/node_modules/playwright')); }

const args = process.argv.slice(2);
const out = args.find((a) => !a.startsWith('--')) || 'shots/seq.png';
const opt = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => { const i = a.indexOf('='); return i < 0 ? [a.slice(2), true] : [a.slice(2, i), a.slice(i + 1)]; }));
const W = 1920, H = 1080;
const root = resolve('.');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.png': 'image/png', '.css': 'text/css' };
const server = createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  const f = join(root, p);
  if (!f.startsWith(root) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': types[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;
const q = opt.q || 'high';
const cam = opt.cam ? `&cam=${opt.cam}` : '';
const page0 = opt.final ? 'index.html' : 'src/dev.html';
const url = `http://127.0.0.1:${port}/${page0}?shot=1&scene=kickoff&q=${q}${cam}&${opt.query || ''}`;
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: W, height: H } });
page.setDefaultTimeout(240000);
const logs = [];
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => window.__ready === true && window.__screens, null, { timeout: 240000 });
await page.evaluate(() => { const u = document.querySelector('#ui-root'); if (u) u.style.display = 'none'; });

const crop = (opt.crop || `0,0,${W},${H}`).split(',').map(Number);
const cfg = {
  crop, fw: Number(opt.fw || (crop[2] > 900 ? 480 : 320)), cols: Number(opt.cols || 6),
  times: opt.times ? opt.times.split(',').map(Number) : null, prog: opt.prog || null,
  progs: opt.progs ? opt.progs.split(',') : null,
  dolly: opt.dolly ? opt.dolly.split(':').map((v) => v.split(',').map(Number)) : null,
  real: opt.real || null, clock: opt.clock || null, every: Number(opt.every || 0.1), n: Number(opt.n || 24),
};
if (cfg.real === 'countdown') await page.waitForTimeout(200); else await page.waitForTimeout(Number(opt.wait || 2500));

const dataUrl = await page.evaluate(async (cfg) => {
  const gl = document.getElementById('game-canvas');
  const sc = gl.width / innerWidth;
  const [cx, cy, cw, ch] = cfg.crop;
  const fw = cfg.fw, fh = Math.round(fw * ch / cw), lh = 16;
  const n = cfg.progs ? cfg.progs.length : cfg.times ? cfg.times.length : cfg.n;
  const rows = Math.ceil(n / cfg.cols);
  const outc = document.createElement('canvas');
  outc.width = cfg.cols * (fw + 4); outc.height = rows * (fh + lh + 4);
  const g = outc.getContext('2d');
  g.fillStyle = '#16181d'; g.fillRect(0, 0, outc.width, outc.height);
  g.font = '12px monospace';
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  const cell = (k, label) => {
    const x = (k % cfg.cols) * (fw + 4), y = Math.floor(k / cfg.cols) * (fh + lh + 4);
    g.drawImage(gl, cx * sc, cy * sc, cw * sc, ch * sc, x, y + lh, fw, fh);
    g.fillStyle = '#e8e8e8'; g.fillText(label, x + 2, y + 12);
  };
  const S = window.__screens;
  if (cfg.progs) {
    for (let k = 0; k < n; k++) {
      S.force(cfg.progs[k]);
      for (let i = 0; i < 6; i++) await raf();
      cell(k, cfg.progs[k]);
    }
    return outc.toDataURL('image/png');
  }
  if (cfg.times) {
    for (let k = 0; k < n; k++) {
      S.force(`${cfg.prog}@${cfg.times[k]}`);
      await raf(); await raf(); await raf();
      const st = S.state;
      cell(k, `t=${cfg.times[k].toFixed(2)} ${st.id}`);
    }
    return outc.toDataURL('image/png');
  }
  const G = window.__game;
  if (cfg.real === 'goal') {
    // ball into the orange goal at speed
    const b = G.world.ball.body;
    b.pos.x = 0; b.pos.y = 4700; b.pos.z = 300; b.vel.x = 0; b.vel.y = 2600; b.vel.z = 0;
  } else if (cfg.real === 'end') {
    const sc = G.match.getView().scores;   // the live array: give blue a lead so the match ends
    sc[0] = 3; sc[1] = 2;
    G.match.setClock(Number(cfg.clock || 0.5));
  }
  const t0 = performance.now();
  let k = 0;
  if (cfg.dolly) {
    // camera moves from the first to the second pose over the run (shimmer / moire check)
    const [a, b] = cfg.dolly;
    for (k = 0; k < n; k++) {
      const f = k / Math.max(1, n - 1);
      window.__cam = a.map((v, i) => v + (b[i] - v) * f);
      await raf(); await raf();
      cell(k, `${k} ${S.state.id} cam ${window.__cam.slice(0, 3).map((v) => v.toFixed(0)).join(',')}`);
    }
    return outc.toDataURL('image/png');
  }
  while (k < n) {
    await raf();
    const t = (performance.now() - t0) / 1000;
    if (t + 1e-3 >= k * cfg.every) {
      const st = S.state;
      cell(k, `${t.toFixed(2)}s ${st.id} ${st.t.toFixed(2)}${st.data && st.data.n !== undefined ? ' n' + st.data.n : ''}`);
      k++;
    }
  }
  return outc.toDataURL('image/png');
}, cfg);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, Buffer.from(dataUrl.split(',')[1], 'base64'));
if (logs.length) console.log(logs.slice(0, 20).join('\n'));
console.log('saved', out);
await browser.close();
server.close();
