// In-arena screens: LED video boards (jumbo), ribbons, pitch-side boards and towers.
//
//   createScreens(ctx, mounts, { theme }) -> { object3d, update(dt, matchView, events), setQuality(name), lights, dispose() }
//
// mounts come from the arena module (docs/arena-screens-contract.md §1); `theme` names the arena's
// screen theme (themes/index.js: its look, sponsors, copy and display build). Every arena's screens
// follow the same state machine: the rules are in MANUAL.md next to this file.
//
// Pipeline per frame:
//   director (director.js)  match view + events -> ONE active program for the whole arena
//   content (content.js)    each content surface runs the program at native LED resolution
//                           (redrawn only when its picture changes, at most 30 Hz)
//   upload                  changed surfaces go to the GPU within a per-frame byte budget
//   LED shader (led.js)     one draw call per surface; dots, sweep, split, flash, haze
//   emission (emission.js)  lights coloured by the content (per quality level)
//
// Dev: ?screens=goal:1@1.2 (program[:team][@frozen time]) forces a program; ?screentheme=<id>
// overrides the theme; window.__screens.
import * as THREE from 'three';
import { KINDS, LOOP_WIDTH, BAND_MAX_WIDTH, PANEL_CLUSTER_RATIO, PANEL_SLOTS, kindFor } from './kinds.js';
import { resolveTheme } from './themes/index.js';
import { createDirector } from './director.js';
import { ContentSurface } from './content.js';
import { createLedMaterial, buildDisplayGeometry, emitterShape, mountBasis, MAX_TILE } from './led.js';
import { createEmission } from './emission.js';
import { PAL } from './palette.js';

// per-frame texture upload budget (bytes) by quality: a surface over budget waits a frame
const UPLOAD_BUDGET = { low: 600e3, medium: 900e3, high: 2e6, ultra: 3e6 };
// anisotropic filtering: sharp text at grazing angles. Fixed (a render target's sampler is set
// once); its cost on a handful of surfaces is negligible at every level.
const ANISO = 8;
// content animation rate cap per quality (Hz): the weakest machines animate at half rate
const CONTENT_FPS = { low: 15, medium: 30, high: 30, ultra: 30 };

// Content phase for loop displays: displays that continue one another (the end of one meets the
// start of the next, as seen from the front) get consecutive phases, so tickers flow across seams.
function chainPhases(displays, loopW) {
  const ends = displays.map((d) => {
    const { right } = mountBasis(d.mount);
    const c = new THREE.Vector3(...d.mount.center);
    return { d, left: c.clone().addScaledVector(right, -d.mount.width / 2), right: c.clone().addScaledVector(right, d.mount.width / 2) };
  });
  const prev = new Map();
  for (const a of ends) for (const b of ends) if (a !== b && a.right.distanceTo(b.left) < 0.6) prev.set(b, a);
  const done = new Set();
  let seed = 0;
  for (const e of ends) {
    // walk back to the start of this run (or round a closed ring)
    let s = e;
    const seen = new Set([s]);
    while (prev.has(s) && !seen.has(prev.get(s))) { s = prev.get(s); seen.add(s); }
    if (done.has(s.d)) continue;
    let phase = (seed++ * 389) % loopW;
    let cur = s;
    const run = new Set();
    while (cur && !run.has(cur)) {
      run.add(cur);
      if (!done.has(cur.d)) { cur.d.phase = phase; done.add(cur.d); }
      phase = (phase + cur.d.W) % loopW;
      cur = ends.find((x) => prev.get(x) === cur);
    }
  }
}

// GPU decode pass: raw sRGB bytes -> linear -> the sRGB render target (hardware re-encodes on write)
const DECODE_FRAG = `
uniform sampler2D uSrc;
void main() {
  vec3 c = texelFetch(uSrc, ivec2(gl_FragCoord.xy), 0).rgb;
  gl_FragColor = vec4(mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)), 1.0);
}`;
function createDecoder(renderer) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uSrc: { value: null } },
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: DECODE_FRAG, depthTest: false, depthWrite: false, toneMapped: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  return {
    run(src, target) {
      const prev = renderer.getRenderTarget(), ac = renderer.autoClear;
      renderer.autoClear = false;
      mat.uniforms.uSrc.value = src;
      renderer.setRenderTarget(target);
      renderer.render(scene, cam);     // uploads `src` if needed; builds the target's mipmaps
      renderer.setRenderTarget(prev);
      renderer.autoClear = ac;
    },
    dispose() { geo.dispose(); mat.dispose(); },
  };
}

export function createScreens(ctx, mounts = [], opts = {}) {
  const root = new THREE.Group();
  root.name = 'screens';
  const preset = ctx.lighting || {};
  const emissive = preset.emissive ?? 1;
  const maxAniso = ctx.renderer?.capabilities?.getMaxAnisotropy?.() || 1;
  const qs = typeof location !== 'undefined' ? new URLSearchParams(location.search) : null;
  const theme = resolveTheme((qs && qs.get('screentheme')) || opts.theme);

  // ---------------------------------------------------------------- displays -> surfaces
  const groups = new Map();
  const displays = [];
  const panels = [];
  for (const mt of mounts) {
    if (!KINDS[mt.kind] || mt.kind === 'band') { console.warn('[screens] unknown kind', mt.kind, mt.id); continue; }
    // short board chords follow a curved wall: one continuous band, not ad panels
    const kind = mt.kind === 'board' && mt.width < BAND_MAX_WIDTH ? 'band' : mt.kind;
    const kd = kindFor(kind, theme);
    const W = Math.max(1, Math.round(mt.width / kd.pitch)), H = Math.max(1, Math.round(mt.height / kd.pitch));
    // 1:1 displays show the variant of the end/half they stand in (|z| < 1 m: variant 0)
    const z = mt.center[2];
    const variant = kd.loop ? -1 : (z > 1 ? 1 : 0);
    const d = { mount: mt, kind, kindDef: kd, W, H, phase: 0, variant, slot: 0, row: variant, scale: 1 };
    displays.push(d);
    if (kind === 'board') { panels.push(d); continue; }
    const key = kd.loop ? `${kind}:h${H}` : `${kind}:${W}x${H}`;
    if (!groups.has(key)) groups.set(key, { key, kind, kindDef: kd, displays: [], slots: 1 });
    groups.get(key).displays.push(d);
  }
  // board panels: panels of similar width share one surface. Each panel's LEDs are spaced to fit
  // the cluster's width (within PANEL_CLUSTER_RATIO), so every panel shows exactly one whole ad;
  // neighbours along the wall alternate between ad slots.
  const byWidth = [...panels].sort((p, q) => p.W - q.W);
  const clusters = [];
  for (const d of byWidth) {
    const c = clusters[clusters.length - 1];
    if (c && d.W / c[0].W <= PANEL_CLUSTER_RATIO && d.H === c[0].H) c.push(d); else clusters.push([d]);
  }
  for (const c of clusters) {
    const U = c[Math.floor(c.length / 2)].W;
    const key = `board:${U}x${c[0].H}`;
    const g = { key, kind: 'board', kindDef: c[0].kindDef, displays: [], slots: PANEL_SLOTS };
    for (const d of panels) if (c.includes(d)) {   // mount order = order along the wall
      d.W = U;
      d.slot = g.displays.length % PANEL_SLOTS;
      d.row = d.slot * 2 + d.variant;
      g.displays.push(d);
    }
    groups.set(key, g);
  }

  const decoder = ctx.renderer ? createDecoder(ctx.renderer) : null;
  const decode = (s) => { s.raw.needsUpdate = true; decoder.run(s.raw, s.rt); };
  const surfaces = [];
  for (const g of groups.values()) {
    const kd = g.kindDef;
    let SW, SH;
    if (kd.loop) {
      // one loop row: displays chained along a wall continue each other, so even short ones
      // (bands) get the full loop rather than a short repeat
      SW = LOOP_WIDTH;
      SH = g.displays[0].H;
      chainPhases(g.displays, SW);
    } else {
      const d0 = g.displays[0];
      // beyond a 1024-LED surface a 1:1 display shows its content at an integer LED scale
      const scale = Math.max(1, Math.ceil(Math.max(d0.W, d0.H) / MAX_TILE));
      for (const d of g.displays) d.scale = scale;
      SW = Math.ceil(d0.W / scale); SH = Math.ceil(d0.H / scale);
    }
    const content = new ContentSurface(g.kind, SW, SH, { zones: kd.zones, slots: g.slots, theme });
    const rows = content.rows;
    // Content upload path (MANUAL.md §7). Uploading straight into an sRGB texture is ~15x slower
    // than into a plain one (ANGLE converts on the CPU: 4.7 ms vs 0.3 ms for an 800x900 surface on
    // the dev Mac). So the pixels go raw into a plain texture, and a one-triangle GPU pass decodes
    // them into an sRGB render target, whose mipmaps the GPU then builds in linear light (far screens
    // average like real LEDs, without darkening).
    const raw = new THREE.DataTexture(content.S.data, SW, SH * rows, THREE.RGBAFormat, THREE.UnsignedByteType);
    raw.flipY = false;
    raw.name = `screens.${g.key}.raw`;
    let tex, rt = null;
    const wrapS = kd.loop ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    if (ctx.renderer) {
      raw.colorSpace = THREE.NoColorSpace;
      raw.magFilter = raw.minFilter = THREE.NearestFilter;
      raw.generateMipmaps = false;
      rt = new THREE.WebGLRenderTarget(SW, SH * rows, {
        colorSpace: THREE.SRGBColorSpace, depthBuffer: false, stencilBuffer: false,
        generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.NearestFilter,
        wrapS, wrapT: THREE.ClampToEdgeWrapping, anisotropy: Math.min(maxAniso, ANISO),
      });
      tex = rt.texture;
    } else {
      // no renderer (tools): sample the upload directly
      raw.colorSpace = THREE.SRGBColorSpace;
      raw.magFilter = THREE.NearestFilter;
      raw.minFilter = THREE.LinearMipmapLinearFilter;
      raw.generateMipmaps = true;
      raw.wrapS = wrapS;
      raw.anisotropy = Math.min(maxAniso, ANISO);
      tex = raw;
    }
    tex.name = `screens.${g.key}`;
    raw.needsUpdate = true;
    const mat = createLedMaterial({ texture: tex, texW: SW, texH: SH * rows, rowH: SH, emitter: emitterShape(kd.fill, kd.round) });
    // the dark LED face picks up a little of the arena's ambient light
    if (preset.ambient) mat.uniforms.uPanel.value.set(preset.ambient.sky).multiplyScalar(0.012 * (preset.ambient.intensity ?? 1)).addScalar(0.002);
    const geo = buildDisplayGeometry(g.displays);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = `screens.${g.key}`;
    mesh.renderOrder = 1;
    root.add(mesh);
    const s = { key: g.key, kind: g.kind, kindDef: kd, content, raw, rt, tex, mat, mesh, geo, displays: g.displays, scroll: 0, bytes: SW * SH * rows * 4, sweep: null };
    if (rt) decode(s);
    for (const d of g.displays) d.surface = s;
    surfaces.push(s);
  }
  surfaces.sort((a, b) => a.kindDef.order - b.kindDef.order);

  // ---------------------------------------------------------------- director, emission
  const director = createDirector();
  if (qs && qs.get('screens')) director.force(qs.get('screens'));
  const emission = createEmission(ctx, root, displays);
  let qName = 'high';
  const stats = { uploads: 0, uploadBytes: 0, draws: 0, frame: 0, lastUploadBytes: 0 };
  const sweepCol = new THREE.Color();

  function update(dt, matchView, events) {
    dt = Math.max(0, Math.min(dt || 0, 0.1));
    const st = director.update(dt, matchView, events);
    stats.frame++;
    // 1) content
    for (const s of surfaces) {
      if (s.content.step(st, dt, st.changed)) stats.draws++;
      const fx = s.content.fx || {};
      const u = s.mat.uniforms;
      if (s.kindDef.loop) {
        s.scroll = (s.scroll + (fx.scroll || 0) * dt) % s.content.W;
        u.uScroll.value = Math.floor(s.scroll);
        u.uSplit.value = fx.split ? 1 : 0;
      }
      u.uFlash.value = Math.min(1, fx.flash || 0);
      u.uGain.value = s.kindDef.gain * (fx.gain ?? 1) * emissive;
      if (fx.sweep && fx.sweep.mix > 0 && s.kind !== 'jumbo') {
        const dirZ = fx.sweep.team === 0 ? 1 : -1;            // blue scores in the orange (+z) goal
        const front = fx.sweep.progress * (Math.PI + 0.35);
        sweepCol.set(PAL.team[fx.sweep.team === 1 ? 1 : 0].main);  // sRGB hex -> linear
        u.uSweep.value.set(0, dirZ, front, fx.sweep.mix);
        u.uSweepCol.value.copy(sweepCol);
        s.sweep = { dir: [0, dirZ], front, mix: fx.sweep.mix, col: [sweepCol.r, sweepCol.g, sweepCol.b] };
      } else { u.uSweep.value.w = 0; s.sweep = null; }
    }
    // 2) uploads within the budget (jumbos first; at least one per frame so nothing starves)
    let budget = UPLOAD_BUDGET[qName] ?? UPLOAD_BUDGET.high, n = 0, bytes = 0;
    for (const s of surfaces) {
      if (!s.content.dirty) continue;
      if (n > 0 && s.bytes > budget) continue;
      if (s.rt) decode(s); else s.raw.needsUpdate = true;
      s.content.dirty = false;
      budget -= s.bytes; bytes += s.bytes; n++;
    }
    stats.uploads += n; stats.uploadBytes += bytes; stats.lastUploadBytes = bytes;
    // 3) light
    emission.update(dt);
  }

  function setQuality(name) {
    qName = name in UPLOAD_BUDGET ? name : 'high';
    for (const s of surfaces) s.content.fps = CONTENT_FPS[qName];
    emission.setQuality(qName);
  }

  const api = {
    object3d: root,
    update,
    setQuality,
    // the lights the screens give off now (the arena evaluates them on its baked parts)
    get lights() { return emission.lights; },
    dispose() {
      emission.dispose();
      for (const s of surfaces) { s.raw.dispose(); if (s.rt) s.rt.dispose(); s.mat.dispose(); s.geo.dispose(); }
      if (decoder) decoder.dispose();
      if (typeof window !== 'undefined' && window.__screens === dbg) delete window.__screens;
    },
  };
  // dev / test hook
  const dbg = {
    force: (spec) => director.force(spec),
    get state() { return director.state; },
    surfaces, displays, stats,
    get lights() { return emission.lights; },
    theme: theme.id,
  };
  if (typeof window !== 'undefined') window.__screens = dbg;
  return api;
}
