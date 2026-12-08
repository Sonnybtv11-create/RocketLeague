// Light the screens give off (MANUAL.md §6). The colour of each light comes from the average
// linear colour of what its displays show right now (computed on the CPU from native-resolution
// content, content.js), times the displays' area, brightness and flashes.
//
//   Low     emissive only, no lights
//   Medium  one point light per jumbo (at most 2): the big boards tint the stands they face
//   High    + the ring: ribbons, boards and towers as two hemisphere lights (ends and sides)
//   Ultra   jumbos split into 2 zone lights each (left/right half, at most 4) + the ring
//
// Jumbo lights are virtual point sources BEHIND each jumbo. The arena glass faces the pitch, so it
// faces away from them and never mirrors them as a bright spot, and the stands below a jumbo are
// ~0.6 widths from the source, so they get no inverse-square hot spot.
// The ring (long bands all round the bowl) is a broad, wrap-around source. Any point light inside
// the glass box shows up as bright specular spots in the glossy glass and frames, so the ring lights
// as two hemisphere lights instead: diffuse only, one along the pitch (orange end / blue end) and one
// across it (the two sides). A surface facing the orange end takes the orange end's colour, the turf
// takes the mix of all four.
//
// The number and kind of lights only change with the quality level (changing them recompiles every
// lit material). Light colour follows content smoothly (fast attack, slower release); deliberate
// flashes pass straight through.
import * as THREE from 'three';
import { mountBasis } from './led.js';

const PLAN = {
  low: { jumboZones: 0, maxJumbos: 0, ring: false },
  medium: { jumboZones: 1, maxJumbos: 2, ring: false },
  high: { jumboZones: 1, maxJumbos: 2, ring: true },
  ultra: { jumboZones: 2, maxJumbos: 2, ring: true },
};
// Light per m^2 of display per unit of linear content colour, as received at the arena centre.
// Jumbo point lights are scaled by (distance to the centre / REF_DIST)^2, so wherever a map puts its
// jumbos the pitch gets the same tint. Tuned so a goal flood visibly tints stands and turf without
// washing out the arena's own key light.
const K_JUMBO = 0.62, REF_DIST = 40;
const K_RING = 0.0006;      // hemisphere irradiance per m^2 per unit colour
const ATTACK = 0.05, RELEASE = 0.22;

const _a = [0, 0, 0], _b = [0, 0, 0];

export function createEmission(ctx, root, displays) {
  const group = new THREE.Group();
  group.name = 'screens.lights';
  root.add(group);
  const emissive = ctx.lighting?.emissive ?? 1;
  // a channel is one smoothed colour: { src: [{ disp, zone, w }], cur: [r,g,b], set(r,g,b) }
  let lights = [], channels = [];

  // per-display geometry for sweep coverage and split fractions
  for (const d of displays) {
    const { n, up, right } = mountBasis(d.mount);
    const c = new THREE.Vector3(...d.mount.center);
    d._c = c; d._n = n; d._right = right; d._up = up;
    d.area = d.mount.width * d.mount.height;
    const e0 = c.clone().addScaledVector(right, -d.mount.width / 2), e1 = c.clone().addScaledVector(right, d.mount.width / 2);
    d._ends = [e0, e1];
    // fraction of the display in the orange half (z > 0), for loop kinds that split by half
    if (Math.sign(e0.z) === Math.sign(e1.z)) d.fOrange = e0.z > 0 ? 1 : 0;
    else d.fOrange = Math.max(e0.z, e1.z) / Math.abs(e1.z - e0.z);
  }

  // intensity scale so the arena centre receives the same light from wherever the source sits
  const norm = (p) => p.lengthSq() / (REF_DIST * REF_DIST);

  function clear() {
    for (const l of lights) group.remove(l);
    lights = []; channels = [];
  }

  function setQuality(name) {
    clear();
    const plan = PLAN[name] || PLAN.high;
    // jumbos: biggest first
    const jumbos = displays.filter((d) => d.kindDef.light === 'jumbo').sort((a, b) => b.area - a.area).slice(0, plan.maxJumbos);
    for (const d of jumbos) {
      const zones = plan.jumboZones > 1 ? d.kindDef.zones : 1;   // light zones = the content's colour zones
      for (let z = 0; z < zones; z++) {
        const off = zones === 1 ? 0 : (z - (zones - 1) / 2) * d.mount.width / zones;
        const p = d._c.clone().addScaledVector(d._right, off).addScaledVector(d._n, -d.mount.width * 0.6).addScaledVector(d._up, -d.mount.height * 0.1);
        const light = new THREE.PointLight(0x000000, 0, 0, 2);
        light.position.copy(p);
        light.name = 'screens.jumbo';
        group.add(light); lights.push(light);
        channels.push({
          src: [{ disp: d, zone: zones === 1 ? -1 : z, w: d.area / zones * K_JUMBO * norm(p) }], cur: [0, 0, 0],
          set(r, g, b) {
            const m = Math.max(r, g, b, 1e-6);
            light.color.setRGB(r / m, g / m, b / m, THREE.LinearSRGBColorSpace);
            light.intensity = m;
          },
        });
      }
    }
    if (plan.ring) {
      const ring = displays.filter((d) => d.kindDef.light === 'ring');
      // a display facing -z (at the orange end) lights surfaces facing +z: the sky side of the
      // along-pitch hemisphere. Corner pieces split between the two by their facing.
      for (const axis of ['z', 'x']) {
        const sky = [], ground = [];
        for (const d of ring) {
          const f = d._n[axis];
          if (Math.abs(f) < 0.05) continue;
          (f < 0 ? sky : ground).push({ disp: d, zone: -1, w: d.area * Math.abs(f) * K_RING });
        }
        if (!sky.length && !ground.length) continue;
        const light = new THREE.HemisphereLight(0x000000, 0x000000, 1);
        light.position.set(axis === 'x' ? 1 : 0, 0, axis === 'z' ? 1 : 0);
        light.name = 'screens.ring.' + axis;
        group.add(light); lights.push(light);
        channels.push({ src: sky, cur: [0, 0, 0], set(r, g, b) { light.color.setRGB(r, g, b, THREE.LinearSRGBColorSpace); } });
        channels.push({ src: ground, cur: [0, 0, 0], set(r, g, b) { light.groundColor.setRGB(r, g, b, THREE.LinearSRGBColorSpace); } });
      }
    }
  }

  // colour a display is emitting now (linear, before area weighting)
  function displayColour(d, zone, out) {
    const cs = d.surface.content, fx = cs.fx || {};
    const gain = (fx.gain ?? 1) * d.kindDef.gain * emissive;
    if (d.kindDef.loop) {
      if (fx.split) {
        cs.mean(0, _a); cs.mean(1, _b);
        const f = d.fOrange;
        out[0] = _a[0] * (1 - f) + _b[0] * f; out[1] = _a[1] * (1 - f) + _b[1] * f; out[2] = _a[2] * (1 - f) + _b[2] * f;
      } else cs.mean(0, out);
    } else if (zone >= 0) {
      const a = cs.avg[d.variant][zone]; out[0] = a[0]; out[1] = a[1]; out[2] = a[2];
    } else cs.mean(d.variant, out);
    // goal sweep: the share of this display already behind the front shows the team colour
    const sw = d.surface.sweep;
    if (sw && sw.mix > 0 && d.kindDef.light === 'ring') {
      const ang = (p) => Math.acos(Math.max(-1, Math.min(1, (p.x * sw.dir[0] + p.z * sw.dir[1]) / (Math.hypot(p.x, p.z) || 1))));
      const a0 = ang(d._ends[0]), a1 = ang(d._ends[1]);
      const lo = Math.min(a0, a1), hi = Math.max(a0, a1);
      const cov = hi - lo < 1e-3 ? (sw.front >= lo ? 1 : 0) : Math.max(0, Math.min(1, (sw.front - lo) / (hi - lo)));
      const k = cov * sw.mix;
      for (let i = 0; i < 3; i++) out[i] += (sw.col[i] - out[i]) * k;
    }
    const fl = Math.min(1, fx.flash || 0);
    for (let i = 0; i < 3; i++) out[i] = (out[i] + (1 - out[i]) * fl) * gain;
    return out;
  }

  const col = [0, 0, 0], tgt = [0, 0, 0];
  function update(dt) {
    for (const C of channels) {
      let flash = 0;
      tgt[0] = tgt[1] = tgt[2] = 0;
      for (const s of C.src) {
        displayColour(s.disp, s.zone, col);
        tgt[0] += col[0] * s.w; tgt[1] += col[1] * s.w; tgt[2] += col[2] * s.w;
        flash = Math.max(flash, s.disp.surface.content.fx?.flash || 0);
      }
      const tau0 = flash > 0.3 ? 0 : -1;
      for (let i = 0; i < 3; i++) {
        const tau = tau0 === 0 ? 0 : (tgt[i] > C.cur[i] ? ATTACK : RELEASE);
        C.cur[i] = tau <= 0 ? tgt[i] : C.cur[i] + (tgt[i] - C.cur[i]) * (1 - Math.exp(-dt / tau));
      }
      C.set(C.cur[0], C.cur[1], C.cur[2]);
    }
  }

  return {
    setQuality, update,
    get lights() { return lights.slice(); },
    dispose() { clear(); root.remove(group); },
  };
}
