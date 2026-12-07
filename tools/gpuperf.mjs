// GPU frame-cost benchmark per quality level (real GPU via ANGLE/Metal on the Mac).
// Usage:
//   node tools/gpuperf.mjs [--final] [--q=low,medium,high,ultra] [--reps=200] [--w=1920 --h=1080]
//                          [--query="scene=kickoff&cam=..."] [--extra="light=night"]
// After the scene settles it re-renders the current frame (shadow map + scene + post chain, exactly
// what post.render() does each game frame) `reps` times, each fenced with a 1-pixel readback, and prints the
// median / p90 milliseconds per render. That is GPU time plus three.js's per-draw CPU cost, which is
// what a weak laptop pays too. (EXT_disjoint_timer_query on ANGLE/Metal reports unreliable numbers.)
// The dev Mac's GPU is far faster than a school laptop's Intel UHD: compare levels with each other
// and with earlier runs, not with the 16.7 ms budget directly.
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('/opt/node-tools/node_modules/playwright')); }

const opt = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const i = a.indexOf('='); return i < 0 ? [a.slice(2), true] : [a.slice(2, i), a.slice(i + 1)]; }));
const LEVELS = (opt.q || 'low,medium,high,ultra').split(',');
const REPS = Number(opt.reps || 200), W = Number(opt.w || 1920), H = Number(opt.h || 1080);
const QUERY = opt.query || 'scene=kickoff';
const root = resolve('.');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.png': 'image/png', '.css': 'text/css' };
const server = createServer((req, res) => {
  const f = join(root, decodeURIComponent(req.url.split('?')[0]));
  if (!f.startsWith(root) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': types[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });

for (const lv of LEVELS) {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.goto(`http://127.0.0.1:${port}/${opt.final ? 'index.html' : 'src/dev.html'}?${QUERY}&q=${lv}&${opt.extra || ''}`);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 120000 });
  await page.waitForTimeout(3500);   // shader compile, env-map build, settle
  const s = [];
  let info = null;
  for (let done = 0; done < REPS; done += 20) {
    const r = await page.evaluate((n) => {
      const { renderer, post } = window.__render;
      const gl = renderer.getContext();
      const px = new Uint8Array(4);
      // a 1-pixel readback from the canvas blocks until the GPU has finished the frame
      const fence = () => { renderer.setRenderTarget(null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
      renderer.info.autoReset = false;
      fence();
      const out = [];
      for (let i = 0; i < n; i++) {
        const t0 = performance.now();
        post.render();
        fence();
        out.push(performance.now() - t0);
      }
      renderer.info.autoReset = true;
      return { out, calls: renderer.info.render.calls, tris: renderer.info.render.triangles, px: [renderer.domElement.width, renderer.domElement.height] };
    }, 20);
    s.push(...r.out); info = r;
    await page.waitForTimeout(30);
  }
  s.sort((a, b) => a - b);
  const pct = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
  console.log(`${lv.padEnd(7)} canvas ${info.px.join('x')}  median ${pct(0.5).toFixed(2)} ms  p90 ${pct(0.9).toFixed(2)} ms  draw calls ${info.calls}  tris ${info.tris}`);
  await page.close();
}
await browser.close();
server.close();
