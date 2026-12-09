// OWNER: Arena & environment agent.
// createEnvironment(ctx) -> { object3d, update(view, frameDt), setQuality(name), setGrass(on), dispose() }
//
// Builds the whole arena: the Soccar field shell (env/shell.js: Rocket League's real collision
// surface as render geometry, the same for every map), the pitch turf with its markings (env/turf.js,
// env/textures.js), the goal frames (env/goals.js), the DFH-style stadium modelled in Blender with a
// baked lightmap, crowd and screen mounts (env/stadium.js), boost pads from view.pads, the sky and
// distant scenery. All scene lighting (key light + shadow, fills, ambient, reflections, haze, tone
// curve) comes from the arena's lighting preset through render/lighting/lighting.js.
import * as THREE from 'three';
import { QUALITY, TEAM_COLORS } from '../contracts.js';
import { ARENA_PARAMS } from '../sim/arena.js';
import { createShell } from './env/shell.js';
import { makeFieldTextures } from './env/textures.js';
import { createTurf } from './env/turf.js';
import { createSky } from './env/sky.js';
import { createScenery } from './env/scenery.js';
import { createPads } from './env/pads.js';
import { createGoals } from './env/goals.js';
import { createStadium } from './env/stadium.js';
import { resolvePreset } from './lighting/presets.js';
import { createLighting, presetDir } from './lighting/lighting.js';
import { createScreens } from './screens/screens.js';

const S = 0.01;
const { X, Y, H, GW, GD } = ARENA_PARAMS;

// The arena's lighting preset (render/lighting/presets.js). Every arena names one; a future arena
// with its own look adds a preset there and points at it here. Dev override: ?light=<preset id>.
export const ARENA_LIGHTING = 'dfh_day';
// The arena's screen theme (render/screens/themes/): its screens' look, sponsors and wording.
// Dev override: ?screentheme=<id>.
export const ARENA_SCREENS = 'dfh';
function lightingPresetId(ctx) {
  if (ctx.lightingPreset) return ctx.lightingPreset;
  const m = typeof location !== 'undefined' && /[?&]light=([\w-]+)/.exec(location.search);
  return m ? m[1] : ARENA_LIGHTING;
}

export function createEnvironment(ctx) {
  const { renderer, scene } = ctx;
  const root = new THREE.Group();
  root.name = 'environment';
  const disposables = [];
  const track = (o) => { disposables.push(o); return o; };
  const maxAniso = Math.min(16, renderer.capabilities.getMaxAnisotropy());
  const preset = resolvePreset(lightingPresetId(ctx));
  ctx.lighting = preset;   // read by the post chain (exposure, grade, bloom) and the arena modules

  // ------------------------------------------------------------ arena shell
  // Rocket League's real Soccar surface (env/shell.js): walls, glass, goal interiors, and the pitch
  // floor the turf draws on
  const shell = createShell(ctx, preset);
  root.add(shell.object3d);

  // pitch: turf floor + 3D grass (render/env/turf.js)
  const field = makeFieldTextures(renderer);
  track(field.map); track(field.bumpMap);
  const turf = createTurf(ctx, { field, preset, floorGeometry: shell.floorGeometry, maxAniso });
  root.add(turf.floor, turf.grass);
  const setGrass = (on) => turf.setGrass(on);
  setGrass(!ctx.settings || !ctx.settings.graphics || ctx.settings.graphics.grass !== false);

  // ------------------------------------------------------------ goals, stadium, pads
  const goals = createGoals(ctx);
  root.add(goals.object3d);
  const stadium = createStadium(ctx);
  root.add(stadium.object3d);
  const pads = createPads(ctx);
  root.add(pads.object3d);

  // ------------------------------------------------------------ LED screens (render/screens/MANUAL.md)
  // on the stadium's own mounts (docs/arena-screens-contract.md); the stadium models their housings
  const screens = createScreens(ctx, stadium.screenMounts, { theme: ARENA_SCREENS });
  root.add(screens.object3d);
  stadium.setScreenLights(() => screens.lights);   // the baked stands take the screens' light too

  // ------------------------------------------------------------ sky + scenery
  const s = preset.sky;
  const discDir = s.discAzimuth !== undefined ? presetDir(s.discAzimuth, s.discElevation) : presetDir(preset.key.azimuth, preset.key.elevation);
  const sky = createSky(preset, discDir, 1800);
  track(sky.geometry); track(sky.material);
  root.add(sky);
  const scenery = createScenery(ctx, preset);   // terrain, city (env/scenery.js)
  root.add(scenery.object3d);

  // ------------------------------------------------------------ lighting (preset driven)
  const lighting = createLighting(ctx, preset, { root, arenaHalfX: X * S, arenaHalfZ: (Y + GD) * S });
  ctx.addLocalLight = lighting.addLocalLight;   // real-time light slots for emitters (screens)

  // ------------------------------------------------------------ quality
  // Only touch what changed. The environment map is built lazily a couple of
  // frames after start-up (keeps PMREM work off the critical start-up path).
  let curDetail = -1;
  function setQuality(name) {
    const q = QUALITY[name] || QUALITY.high;
    lighting.setQuality(name, q);
    turf.setQuality(name);
    shell.setQuality(name);
    screens.setQuality(name);
    stadium.setCrowd(q.crowd ?? 1);
    const detailLvl = name === 'low' ? 0 : (name === 'medium' ? 1 : 2);
    if (detailLvl !== curDetail) {
      const wasLow = curDetail === 0;
      curDetail = detailLvl;
      stadium.setDetail(detailLvl);
      pads.setDetail(detailLvl);
      sky.material.uniforms.uCloudDetail.value = detailLvl === 0 ? 4 : 6;
      const aniso = detailLvl === 0 ? Math.min(4, maxAniso) : maxAniso;
      if (field.map.anisotropy !== aniso) { field.map.anisotropy = aniso; if (wasLow || detailLvl === 0) field.map.needsUpdate = true; }
    }
  }
  field.map.anisotropy = maxAniso;
  setQuality(ctx.qualityName || 'high');

  let time = 0;
  return {
    object3d: root,
    lighting,
    update(view, dt, events) {
      dt = Math.min(dt || 0, 0.1);
      time += dt;
      sky.material.uniforms.uTime.value = time;
      if (view) pads.update(view, dt);
      screens.update(dt, view ? view.match : null, events);
      stadium.update(view, dt, ctx.camera);
      scenery.update(dt);
      lighting.update(ctx.camera);
      turf.update(ctx.camera);
    },
    setQuality,
    setGrass,
    dispose() {
      pads.dispose(); goals.dispose(); stadium.dispose(); shell.dispose(); screens.dispose(); scenery.dispose();
      for (const d of disposables) d.dispose && d.dispose();
      turf.dispose();
      lighting.dispose();
    },
  };
}
