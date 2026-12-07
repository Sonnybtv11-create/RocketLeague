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
import { makeFieldTextures, makeGrassDetail, makeLowerWallAtlas, makeHexTexture, WALL_TILE, HEX_A, STRIPE_W } from './env/textures.js';
import { setColor, setEmis, vertexEmissive, merge, scaleUV } from './env/matUtil.js';
import { createSky, createScenery } from './env/sky.js';
import { createPads } from './env/pads.js';
import { createGoals } from './env/goals.js';
import { createStadium } from './env/stadium.js';
import { buildWallDetail } from './env/wallDetail.js';
import { createSkyline } from './env/skyline.js';
import { resolvePreset } from './lighting/presets.js';
import { createLighting, presetDir } from './lighting/lighting.js';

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

// Mown-turf sheen: alternate stripes have their blades laid towards +y or -y, so each stripe looks
// lighter when you look along its blades and darker against them; the pattern flips as the camera
// turns round and fades when looking across the stripes. Needs vMapUv / vViewPosition (standard material).
const MOW_SHEEN = `
float mowSheen(vec2 muv) {
  float band = floor((muv.y - 0.5) * ${(2 * Y / STRIPE_W).toFixed(4)});
  float dir = mod(band, 2.0) < 0.5 ? 1.0 : -1.0;
  vec3 mow = normalize((viewMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz);
  vec3 look = normalize(-vViewPosition);
  return 1.0 + 0.24 * dir * dot(look, mow);
}
// Grazing-angle sheen: at a low angle you mostly see blade tips catching the sky and sun, so turf
// gets lighter and greyer with distance (Rocket League: dark green underfoot, pale grey-green far
// away). grassy masks it to grass (not paint, aprons or concrete).
vec3 turfGraze(vec3 c, float grassy) {
  vec3 look = normalize(-vViewPosition);
  vec3 up = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
  float g = pow(1.0 - clamp(dot(look, up), 0.0, 1.0), 3.0) * grassy;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  vec3 tip = mix(vec3(l) * vec3(0.95, 1.0, 1.02), c, 0.5) * 2.1;
  return mix(c, tip, g * 0.62);
}
float turfMask(vec3 c) { return smoothstep(0.02, 0.06, c.g - max(c.r, c.b)); }`;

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

  // pitch
  const field = makeFieldTextures(renderer);
  const detail = makeGrassDetail(renderer);
  track(field.map); track(field.bumpMap); track(detail);
  const floorMat = track(new THREE.MeshStandardMaterial({ map: field.map, bumpMap: field.bumpMap, bumpScale: 3, roughness: 0.93, metalness: 0.0, envMapIntensity: 0.35 }));
  floorMat.onBeforeCompile = (sh) => {
    sh.uniforms.uDetail = { value: detail };
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uDetail;\nfloat gDetailH;\n' + MOW_SHEEN)
      // blade-scale relief from the grass detail texture on top of the field bump map
      .replace('#include <normal_fragment_maps>', `
      #ifdef USE_BUMPMAP
        vec2 dH = dHdxy_fwd() + vec2(dFdx(gDetailH), dFdy(gDetailH)) * 0.9;
        normal = perturbNormalArb( - vViewPosition, normal, dH, faceDirection );
      #endif`)
      .replace('#include <map_fragment>', `#include <map_fragment>
      float gGrassy = turfMask(diffuseColor.rgb);
      diffuseColor.rgb *= mowSheen(vMapUv);
      {
        vec2 duv = vMapUv * vec2(${(2 * X / 95).toFixed(2)}, ${(2 * Y / 95).toFixed(2)});
        float dA = texture2D(uDetail, duv).r;
        float dB = texture2D(uDetail, duv * 0.21 + 0.37).r;
        float dd = dA * 0.6 + dB * 0.4;
        gDetailH = dA;
        diffuseColor.rgb *= 0.6 + 0.8 * dd;   // clumpy turf: light and dark patches at blade-tuft scale
      }
      diffuseColor.rgb = turfGraze(diffuseColor.rgb, gGrassy);`);
  };
  floorMat.customProgramCacheKey = () => 'tp-field';
  const floor = new THREE.Mesh(geos.floor, floorMat);
  floor.receiveShadow = true;
  floor.name = 'pitch';
  root.add(floor);

  // 3D grass: stacked "shell" copies of the pitch a few cm apart; each layer keeps only the parts of
  // blades tall enough to reach it, so the turf looks fuzzy up close. Grows only on grass (not on the
  // painted lines, hex aprons or concrete), fades out with distance, receives shadows. Toggle: Settings ›
  // Graphics › Grass.
  const GRASS_H = 0.05, GRASS_LAYERS = 12;
  const grassMat = track(new THREE.MeshStandardMaterial({ map: field.map, roughness: 0.95, metalness: 0.0, envMapIntensity: 0.3 }));
  grassMat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vShell;\nvarying vec2 vBlade;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
      vShell = instanceMatrix[3][1] / ${GRASS_H.toFixed(3)};
      vBlade = position.xz * 38.0;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
      varying float vShell;
      varying vec2 vBlade;
      float gHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      ${MOW_SHEEN}`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
      float gDist = length(vViewPosition);
      float gReach = 1.0 - smoothstep(9.0, 26.0, gDist);
      if (vShell > gReach) discard;`)
      .replace('#include <map_fragment>', `#include <map_fragment>
      {
        float grassy = turfMask(diffuseColor.rgb);
        vec2 cell = floor(vBlade);
        vec2 f = fract(vBlade) - 0.5 + (vec2(gHash(cell + 3.1), gHash(cell + 7.7)) - 0.5) * 0.35;
        float hgt = (0.35 + 0.65 * gHash(cell)) * grassy * gReach;
        if (vShell > hgt) discard;
        float r = 0.4 * pow(1.0 - vShell / max(hgt, 0.001), 0.8);
        if (dot(f, f) > r * r) discard;
        // dark roots, light tips: the blade-level contrast of Rocket League turf up close
        diffuseColor.rgb *= mix(0.32, 1.4, pow(vShell / max(hgt, 0.001), 0.8)) * mowSheen(vMapUv);
        diffuseColor.rgb = turfGraze(diffuseColor.rgb, grassy);
      }`);
  };
  grassMat.customProgramCacheKey = () => 'tp-grass';
  const grass = new THREE.InstancedMesh(geos.floor, grassMat, GRASS_LAYERS);
  {
    const m4 = new THREE.Matrix4();
    for (let i = 0; i < GRASS_LAYERS; i++) grass.setMatrixAt(i, m4.makeTranslation(0, ((i + 1) / GRASS_LAYERS) * GRASS_H, 0));
  }
  grass.receiveShadow = true;
  grass.frustumCulled = false;
  grass.name = 'grass';
  grass.renderOrder = -1;
  root.add(grass);
  const setGrass = (on) => { grass.visible = !!on; };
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
    update(view, dt) {
      dt = Math.min(dt || 0, 0.1);
      time += dt;
      sky.material.uniforms.uTime.value = time;
      if (view) pads.update(view, dt);
      stadium.update(view, dt, ctx.camera);
      lighting.update(ctx.camera);
    },
    setQuality,
    setGrass,
    dispose() {
      pads.dispose(); goals.dispose(); stadium.dispose(); skyline.dispose();
      for (const d of disposables) d.dispose && d.dispose();
      lighting.dispose();
    },
  };
}
