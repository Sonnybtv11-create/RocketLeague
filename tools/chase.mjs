// Close-up visual QA: loads src/dev.html, drives the player's car with scripted input, and renders
// every frame from a camera fixed to that car, so moving parts (kart rig, jeep driver) can be checked.
// Usage:
//   node tools/chase.mjs [options] [out_prefix]
//     --body=jeep|kart|...      car body (dev override, no unlock needed)          default jeep
//     --drive=idle|circle|brake|jump|wall   scripted input (wall: from beside the orange goal
//                                straight up its back wall, boosting)              default idle
//     --cam=fwd,up,right         camera offset in car model space, metres           default 0.55,0.5,-0.95
//                                (car is ~1.2 m long; negative right = driver's/left side)
//     --frames=6 --first=4000 --step=1300   screenshots: count, ms before the first, ms between
//     --demo=N                   demolish the car right after frame N (tests the demo sequence)
//     --match=goal|win|lose      fake the match view: a goal by the player's team / match won / lost
//     --scene=freeplay           any ?scene= value (freeplay, kickoff, spectate)
//     --q=high --extra=grass=0      quality level and extra query parameters
//     --gpu                      real GPU (Mac: Metal) instead of SwiftShader
// Writes <out_prefix>-<i>.png (default shots/chase) and prints each frame's part angles and the fps.
// Headless rendering runs at ~5 fps, so the sim runs slower than real time: allow for it in --step.
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { extname, join, dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('/opt/node-tools/node_modules/playwright')); }

const args = process.argv.slice(2);
const opt = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => { const i = a.indexOf('='); return i < 0 ? [a.slice(2), true] : [a.slice(2, i), a.slice(i + 1)]; }));
const OUT = args.find((a) => !a.startsWith('--')) || 'shots/chase';
const BODY = opt.body || 'jeep', DRIVE = opt.drive || 'idle', SCENE = opt.scene || 'freeplay';
const CAM = (opt.cam || '0.55,0.5,-0.95').split(',').map(Number);
const FRAMES = Number(opt.frames || 6), FIRST = Number(opt.first || 4000), STEP = Number(opt.step || 1300);
const DEMO = opt.demo != null ? Number(opt.demo) : -1;

const root = resolve('.');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.png': 'image/png', '.css': 'text/css' };
const server = createServer((req, res) => {
  const f = join(root, decodeURIComponent(req.url.split('?')[0]));
  if (!f.startsWith(root) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': types[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, r));
// --gpu: real GPU (macOS Metal via ANGLE) for real-time speed; default SwiftShader
const browser = await chromium.launch({ args: opt.gpu ? ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
page.setDefaultTimeout(240000);
const logs = [];
page.on('console', (m) => logs.push(m.text()));
page.on('pageerror', (e) => logs.push('ERR ' + e.message));
await page.goto(`http://127.0.0.1:${server.address().port}/src/dev.html?shot=1&scene=${SCENE}&q=${opt.q || 'high'}&body=${BODY}&cardebug=1&${opt.extra || ''}`);
await page.waitForFunction(() => window.__ready === true, null, { timeout: 240000 });

await page.evaluate(([body, drive, cam, match]) => {
  // scripted input
  const inp = __api.getInput(), sample = inp.sampleTick.bind(inp);
  let n = 0;
  inp.sampleTick = () => {
    const c = sample(); n++;
    if (drive === 'circle') { c.throttle = 1; c.steer = Math.sin(n / 90) * 0.8; c.boost = (n % 400) < 120; }
    else if (drive === 'brake') { c.throttle = (n % 360) < 240 ? 1 : -1; c.steer = 0; c.boost = (n % 360) < 150; }
    else if (drive === 'jump') { c.throttle = 1; c.steer = 0.3; c.jump = (n % 300) < 10; }
    else if (drive === 'wall') {
      if (n === 1) __game.world.cars[0].setSpawn(-1900, 2600, 17, Math.PI / 2, 100);
      c.throttle = 1; c.steer = 0; c.boost = true;
    }
    return c;
  };
  document.querySelector('#ui-root').style.display = 'none';
  // fake match states for the driver's animations
  if (match) {
    const m = __game.match, view = m.getView.bind(m);
    let goal = null;
    m.getView = () => {
      const v = view();
      if (match === 'goal') { v.state = 'goal'; goal = goal || { team: 0 }; v.lastGoal = goal; }
      else if (match === 'win' || match === 'lose') { v.state = 'ended'; v.winner = match === 'win' ? 0 : 1; }
      return v;
    };
  }
  // camera fixed to the car (model axes: x forward, y up, z right)
  const R = window.__render;
  const model = window.__carsDebug.models.filter((x) => x.bodyId === body).pop();
  window.__chaseModel = model;
  const render = R.renderer.render.bind(R.renderer);
  R.renderer.render = (s, c) => {
    if (c === R.camera && model) {
      model.carG.updateMatrixWorld();
      const e = model.carG.matrixWorld.elements;
      c.position.set(e[12] + e[0] * cam[0] + e[4] * cam[1] + e[8] * cam[2], e[13] + e[1] * cam[0] + e[5] * cam[1] + e[9] * cam[2], e[14] + e[2] * cam[0] + e[6] * cam[1] + e[10] * cam[2]);
      c.lookAt(e[12], e[13] + 0.3, e[14]);
      c.updateMatrixWorld();
    }
    return render(s, c);
  };
}, [BODY, DRIVE, CAM, opt.match || null]);

mkdirSync(dirname(OUT), { recursive: true });
for (let i = 0; i < FRAMES; i++) {
  await page.waitForTimeout(i === 0 ? FIRST : STEP);
  const info = await page.evaluate(() => {
    const out = {};
    const m = window.__chaseModel;
    if (m) m.root.traverse((g) => { if (g.name && g.name.startsWith('part:')) { const q = g.quaternion; out[g.name.slice(5)] = +(2 * Math.acos(Math.min(1, Math.abs(q.w))) * 57.3).toFixed(1); } });
    return { parts: out, fps: window.__game && window.__game.fps && +window.__game.fps.toFixed(1) };
  });
  console.log(i, JSON.stringify(info));
  await page.screenshot({ path: `${OUT}-${i}.png` });
  if (i === DEMO) {
    // demolish inside a sim tick so the DEMO event reaches audio / VFX like a real one
    await page.evaluate(() => { const w = __game.world, step = w.step.bind(w); let once = true; w.step = (...a) => { const r = step(...a); if (once) { once = false; w.demolish(w.cars[0], null); } return r; }; });
  }
}
const errs = logs.filter((l) => /ERR|error/i.test(l));
if (errs.length) console.log(errs.slice(0, 10).join('\n'));
console.log(`saved ${OUT}-0..${FRAMES - 1}.png`);
await browser.close();
server.close();
