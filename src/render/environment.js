// OWNER: Arena & environment agent.
// createEnvironment(ctx) -> { object3d, update(view, frameDt), setQuality(name), setGrass(on), dispose() }
//
// Builds the whole stadium: arena shell generated from the collision SDF
// parameters (render/env/arenaMesh.js, verified by render/env/check-sdf.mjs),
// procedural pitch, team-coloured lower walls with ad boards, hex-glass upper
// walls/ceiling with glowing mullions, goals (glowing frames, nets, team-lit
// interiors), two-tier stand bowl with an instanced animated crowd, roof with
// floodlight banks, procedural sky + distant scenery, boost pads from
// view.pads. All scene lighting (key light + shadow, fills, ambient, reflections,
// haze, tone curve) comes from the arena's lighting preset through
// render/lighting/lighting.js.
import * as THREE from 'three';
import { QUALITY, TEAM_COLORS } from '../contracts.js';
import { ARENA_PARAMS } from '../sim/arena.js';
import { buildArenaGeometries, V_LOWER } from './env/arenaMesh.js';
import { makeFieldTextures, makeLowerWallAtlas, makeHexTexture, WALL_TILE, HEX_A } from './env/textures.js';
import { createTurf } from './env/turf.js';
import { setColor, setEmis, vertexEmissive, merge, scaleUV } from './env/matUtil.js';
import { createSky, createScenery } from './env/sky.js';
import { createPads } from './env/pads.js';
import { createGoals } from './env/goals.js';
import { createStadium } from './env/stadium.js';
import { buildWallDetail } from './env/wallDetail.js';
import { createSkyline } from './env/skyline.js';
import { resolvePreset } from './lighting/presets.js';
import { createLighting, presetDir } from './lighting/lighting.js';
import { createScreens } from './screens/screens.js';
// TEMPORARY until the new arena exports its own screenMounts (docs/arena-screens-contract.md §4)
import { tempStadiumMounts, tempStadiumHousings } from './screens/tempStadiumMounts.js';

const S = 0.01;
const { X, Y, H, GW, GD } = ARENA_PARAMS;

// The arena's lighting preset (render/lighting/presets.js). Every arena names one; a future arena
// with its own look adds a preset there and points at it here. Dev override: ?light=day|dusk|night
// (or any preset id).
export const ARENA_LIGHTING = 'stadium_day';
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
  const geos = buildArenaGeometries();
  for (const k of ['lower', 'glass', 'ceiling', 'caps', 'goalFloor', 'goalNet']) geos[k].forEach(track);
  track(geos.floor);

  // pitch: turf floor + 3D grass (render/env/turf.js)
  const field = makeFieldTextures(renderer);
  track(field.map); track(field.bumpMap);
  const turf = createTurf(ctx, { field, preset, floorGeometry: geos.floor, maxAniso });
  root.add(turf.floor, turf.grass);
  const setGrass = (on) => turf.setGrass(on);
  setGrass(!ctx.settings || !ctx.settings.graphics || ctx.settings.graphics.grass !== false);

  // lower walls (solid, team trims + ad boards): both halves in one mesh, the
  // team picks its half of the texture atlas through the uv.
  {
    const tx = makeLowerWallAtlas(renderer);
    track(tx.map); track(tx.emissiveMap); track(tx.bumpMap);
    // the blue half's ring runs the other way round as seen from inside: flip s
    scaleUV(geos.lower[0], -1 / WALL_TILE, 0.5 / V_LOWER, 0, 0);
    scaleUV(geos.lower[1], 1 / WALL_TILE, 0.5 / V_LOWER, 0, 0.5);
    const m = track(new THREE.MeshStandardMaterial({
      map: tx.map, emissive: 0xffffff, emissiveMap: tx.emissiveMap, emissiveIntensity: 1.6 * preset.emissive, bumpMap: tx.bumpMap, bumpScale: 2.5,
      roughness: 0.55, metalness: 0.1, side: THREE.DoubleSide, envMapIntensity: 0.6,
    }));
    // back faces (seen only from outside the arena) are a plain dark structure
    m.onBeforeCompile = (sh) => {
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <map_fragment>', `#include <map_fragment>
          if (!gl_FrontFacing) { // exterior: ribbed structural panels
            float rib = step(0.86, fract(vMapUv.x * 16.0));
            float band = step(0.47, fract(vMapUv.y * 2.0)) * step(fract(vMapUv.y * 2.0), 0.53);
            diffuseColor.rgb = vec3(0.13, 0.14, 0.16) + vec3(0.07) * max(rib, band);
          } else {
            // occlusion where the ramp meets the pitch: darkest at the floor, gone ~1.5 m up
            vec3 wpos = cameraPosition + transpose(mat3(viewMatrix)) * (-vViewPosition);
            diffuseColor.rgb *= mix(0.55, 1.0, smoothstep(0.0, 1.5, wpos.y)) * 0.9;
          }`)
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n if (!gl_FrontFacing) totalEmissiveRadiance = vec3(0.0);');
    };
    m.customProgramCacheKey = () => 'tp-lowerwall';
    const wall = new THREE.Mesh(track(merge([geos.lower[0], geos.lower[1]])), m);
    wall.receiveShadow = true; wall.castShadow = true;
    wall.name = 'lowerWalls';
    root.add(wall);
  }

  // glass upper walls + ceiling (both teams, one transparent mesh): faint hex
  // grid, team tint via vertex colour/alpha, team glow via vertex emissive
  {
    const hex = track(makeHexTexture(renderer));
    const hexW = Math.sqrt(3) * HEX_A, hexH = 3 * HEX_A;
    const parts = [];
    for (const team of [0, 1]) {
      const tc = TEAM_COLORS[team];
      const tint = new THREE.Color(tc.light).lerp(new THREE.Color(0xffffff), 0.5);
      const glow = new THREE.Color(tc.glow);
      parts.push(setEmis(setColor(scaleUV(geos.glass[team], 1 / hexW, 1 / hexH), tint, 0.32), glow, 0.45));
      parts.push(setEmis(setColor(scaleUV(geos.ceiling[team], 1024 / hexW, 1024 / hexH), tint, 0.22), glow, 0.45));
    }
    const gm = track(vertexEmissive(new THREE.MeshStandardMaterial({
      map: hex, emissiveMap: hex, vertexColors: true, transparent: true,
      roughness: 0.15, metalness: 0.0, side: THREE.DoubleSide, depthWrite: false, forceSinglePass: true,
      emissiveIntensity: preset.emissive,
      // mostly reflection + glowing hex lines: a lit diffuse tint would hang over the stands as a
      // coloured veil (very visible against dark night stands)
      color: new THREE.Color().setScalar(0.45),
    }), 'glass'));
    const glass = new THREE.Mesh(track(merge(parts)), gm);
    glass.renderOrder = 3; glass.name = 'glass';
    root.add(glass);
  }

  // physical wall detail: panel ribs, rim beam with LED strip, glass frame (lit metal + unlit glow)
  {
    const wd = buildWallDetail();
    const lit = track(merge([wd.metal, wd.dark].filter(Boolean)));
    const wm = new THREE.Mesh(lit, track(new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.65, roughness: 0.34, envMapIntensity: 0.9 })));
    wm.name = 'wallDetail'; wm.receiveShadow = true; wm.castShadow = true;
    root.add(wm);
    const wg = new THREE.Mesh(track(wd.glow), track(new THREE.MeshBasicMaterial({ vertexColors: true, color: new THREE.Color().setScalar(preset.emissive) })));
    wg.name = 'wallGlow';
    root.add(wg);
    for (const k of ['metal', 'dark']) if (wd[k]) wd[k].dispose();
  }

  // ------------------------------------------------------------ goals, stadium, pads
  const goals = createGoals(ctx, geos);
  root.add(goals.object3d);
  const stadium = createStadium(ctx);
  root.add(stadium.object3d);
  const skyline = createSkyline(preset);
  root.add(skyline.object3d);
  const pads = createPads(ctx);
  root.add(pads.object3d);

  // ------------------------------------------------------------ LED screens (render/screens/MANUAL.md)
  const screens = createScreens(ctx, tempStadiumMounts());
  root.add(screens.object3d);
  const screenHousings = tempStadiumHousings();   // TEMPORARY (the new arena models its own)
  track(screenHousings.geometry); track(screenHousings.material);
  root.add(screenHousings);

  // ------------------------------------------------------------ sky + scenery
  const s = preset.sky;
  const discDir = s.discAzimuth !== undefined ? presetDir(s.discAzimuth, s.discElevation) : presetDir(preset.key.azimuth, preset.key.elevation);
  const sky = createSky(preset, discDir, 1800);
  track(sky.geometry); track(sky.material);
  root.add(sky);
  const scenery = createScenery(preset);
  track(scenery.geometry); track(scenery.material);
  root.add(scenery);

  // ------------------------------------------------------------ lighting (preset driven)
  const lighting = createLighting(ctx, preset, { root, arenaHalfX: X * S, arenaHalfZ: (Y + GD) * S });

  // ------------------------------------------------------------ quality
  // Only touch what changed. The environment map is built lazily a couple of
  // frames after start-up (keeps PMREM work off the critical start-up path).
  let curDetail = -1;
  function setQuality(name) {
    const q = QUALITY[name] || QUALITY.high;
    lighting.setQuality(name, q);
    turf.setQuality(name);
    screens.setQuality(name);
    stadium.setCrowd(q.crowd ?? 1);
    const detailLvl = name === 'low' ? 0 : (name === 'medium' ? 1 : 2);
    if (detailLvl !== curDetail) {
      const wasLow = curDetail === 0;
      curDetail = detailLvl;
      stadium.setDetail(detailLvl);
      skyline.setDetail(detailLvl);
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
      lighting.update(ctx.camera);
      turf.update(ctx.camera);
    },
    setQuality,
    setGrass,
    dispose() {
      pads.dispose(); goals.dispose(); stadium.dispose(); skyline.dispose(); screens.dispose();
      for (const d of disposables) d.dispose && d.dispose();
      turf.dispose();
      lighting.dispose();
    },
  };
}
