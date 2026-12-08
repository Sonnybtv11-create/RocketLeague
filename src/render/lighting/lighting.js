// Arena lighting system: turns a preset (render/lighting/presets.js, pure data) into the scene's
// lights, shadow, reflections, haze and tone curve. Owned by createEnvironment; the post chain reads
// the active preset from ctx.lighting for exposure, grade and bloom.
//
// What every arena gets, whatever its preset (the shared "Rocket League look"):
//   * one shadow-casting key light whose shadow map follows the camera's focus point (crisp contact
//     shadows under cars and ball), plus unshadowed fills and a hemisphere ambient
//   * ONE prefiltered environment map per arena, captured from the real arena (sky, stands, lamps),
//     so car paint, the ball and metal mirror the actual venue; each material keeps its own
//     envMapIntensity (scaled by the preset), cars get their own stronger scale
//   * exponential aerial haze from a start distance (far stands lose contrast, near objects stay crisp)
//   * the shared tone curve + preset grade (tonecurve.js)
//   * optional local lights from the preset, enabled per quality level
//   * runtime local-light slots for emitters such as the screens (addLocalLight below)
//   * static stadium parts carry a baked lightmap (Blender Cycles; env/stadium.js) and are not lit
//     by any real-time light
//
// Runtime local lights: lighting.addLocalLight(def) -> handle | null
//   def      { type: 'point' | 'spot', position: [x, y, z] (render space, metres), color (hex or
//            THREE.Color), intensity (candela, as THREE.PointLight), distance (m, 0 = no cut-off),
//            angle (deg, spot), penumbra (0..1, spot), target: [x, y, z] (spot), priority (higher
//            wins a slot when there are more lights than slots) }
//   handle   { set({ position, color, intensity, target }), dispose() }
// The engine keeps a FIXED number of point and spot light slots per quality level (LIGHT_SLOTS):
// Low 0, Medium 0, High 2 point + 2 spot, Ultra 4 point + 4 spot. They cost nothing until the first
// addLocalLight call; from then on all of the level's slots stay in the scene (unused ones at zero
// intensity), so adding, moving or removing lights never recompiles a material (only a quality change
// does). A light shows while it holds a slot; slots go to the highest priority, then the oldest.
// createEnvironment publishes the function as ctx.addLocalLight, for modules built after it.
// Slot lights reach real-time lit
// surfaces (cars, ball, the Soccar shell walls, the turf's lit floor); the baked stadium ignores them
// (bake a dim neutral glow into the lightmap instead).
import * as THREE from 'three';
import { installToneCurve } from './tonecurve.js';

const S = 0.01;
const QUALITY_RANK = { low: 0, medium: 1, high: 2, ultra: 3 };
export const LIGHT_SLOTS = { low: { point: 0, spot: 0 }, medium: { point: 0, spot: 0 }, high: { point: 2, spot: 2 }, ultra: { point: 4, spot: 4 } };

// Aerial haze. THREE.Fog's near/far are reinterpreted: haze starts at `near` metres and then follows
// 1 - exp(-(d - near) / far), so `far` is the distance over which it reaches 63%. Unlike the stock
// linear fog this never fully hides anything at stadium distances and keeps the pitch crisp.
THREE.ShaderChunk.fog_fragment = /* glsl */`
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
  #else
    float fogFactor = 1.0 - exp( - max( vFogDepth - fogNear, 0.0 ) / fogFar );
  #endif
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
#endif
`;

// azimuth/elevation (deg, sim space) -> unit vector in three space pointing towards the light
export function presetDir(azimuth, elevation, out = new THREE.Vector3()) {
  const a = THREE.MathUtils.degToRad(azimuth), e = THREE.MathUtils.degToRad(elevation);
  const sx = Math.cos(e) * Math.cos(a), sy = Math.cos(e) * Math.sin(a), sz = Math.sin(e);
  return out.set(sx, sz, sy).normalize();
}

export function createLighting(ctx, preset, { root, arenaHalfX, arenaHalfZ }) {
  const { renderer, scene } = ctx;
  const group = new THREE.Group();
  group.name = 'lighting';
  root.add(group);

  installToneCurve(renderer, preset);

  // ------------------------------------------------------------ key light + shadow
  const keyDir = presetDir(preset.key.azimuth, preset.key.elevation);
  const key = new THREE.DirectionalLight(new THREE.Color(preset.key.color), preset.key.intensity);
  key.name = 'key';
  key.castShadow = true;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.025;
  key.shadow.radius = preset.key.shadow?.softness ?? 2.5;
  if ('intensity' in key.shadow) key.shadow.intensity = preset.key.shadow?.intensity ?? 1;
  const target = new THREE.Object3D();
  key.target = target;
  group.add(target, key);
  // The shadow camera follows the view: a SHADOW_HALF-metre square (light space) centred on the point
  // of the pitch the camera looks at, snapped to whole shadow texels so edges don't crawl. Keeps car and
  // ball shadows sharp instead of spreading the map over the whole arena; the depth range reaches the
  // stands, so they still shadow the pitch edges in view.
  const SHADOW_HALF = 28, SHADOW_DIST = 320;
  const cam = key.shadow.camera;
  cam.left = -SHADOW_HALF; cam.right = SHADOW_HALF; cam.bottom = -SHADOW_HALF; cam.top = SHADOW_HALF;
  cam.near = 1; cam.far = SHADOW_DIST + 120;
  cam.updateProjectionMatrix();
  const lightRot = new THREE.Matrix4().lookAt(keyDir, new THREE.Vector3(), new THREE.Vector3(0, 1, 0));
  const lightInv = lightRot.clone().invert();
  const _f = new THREE.Vector3(), _d = new THREE.Vector3(), _ls = new THREE.Vector3();
  const LIM_X = arenaHalfX - 4, LIM_Z = arenaHalfZ - 4;
  function fitShadow(camera) {
    if (!camera) return;
    camera.getWorldPosition(_f); camera.getWorldDirection(_d);
    const t = _d.y < -0.05 ? Math.min(22, -_f.y / _d.y) : 22;
    _f.addScaledVector(_d, t);
    _f.x = Math.max(-LIM_X, Math.min(LIM_X, _f.x)); _f.z = Math.max(-LIM_Z, Math.min(LIM_Z, _f.z)); _f.y = 0;
    const texel = (2 * SHADOW_HALF) / key.shadow.mapSize.x;
    _ls.copy(_f).applyMatrix4(lightInv);
    _ls.x = Math.round(_ls.x / texel) * texel; _ls.y = Math.round(_ls.y / texel) * texel;
    _f.copy(_ls).applyMatrix4(lightRot);
    target.position.copy(_f);
    key.position.copy(keyDir).multiplyScalar(SHADOW_DIST).add(_f);
    target.updateMatrixWorld();
  }
  key.position.copy(keyDir).multiplyScalar(SHADOW_DIST);

  // ------------------------------------------------------------ fills + ambient
  // Every light costs every lit pixel. Low and Medium keep ONE fill: the others' energy is folded into
  // it (and a little into the ambient), so the arena keeps its overall brightness and colour.
  const fills = (preset.fills || []).map((fl) => {
    const l = new THREE.DirectionalLight(new THREE.Color(fl.color), fl.intensity);
    l.position.copy(presetDir(fl.azimuth, fl.elevation)).multiplyScalar(300);
    l.name = 'fill';
    l.userData.base = fl.intensity;
    group.add(l);
    return l;
  });
  const extraFill = fills.slice(1).reduce((a, l) => a + l.userData.base, 0);
  const hemi = new THREE.HemisphereLight(new THREE.Color(preset.ambient.sky), new THREE.Color(preset.ambient.ground), preset.ambient.intensity);
  group.add(hemi);

  // ------------------------------------------------------------ optional local lights
  const locals = [];
  for (const L of preset.lights || []) {
    const col = new THREE.Color(L.color);
    let l;
    if (L.type === 'spot') {
      l = new THREE.SpotLight(col, L.intensity, L.distance || 0, THREE.MathUtils.degToRad(L.angle || 30), L.penumbra ?? 0.4, 2);
      const t = new THREE.Object3D();
      const tg = L.target || [0, 0, 0];
      t.position.set(tg[0] * S, tg[2] * S, tg[1] * S);
      group.add(t); l.target = t;
    } else {
      l = new THREE.PointLight(col, L.intensity, L.distance || 0, 2);
    }
    l.position.set(L.pos[0] * S, L.pos[2] * S, L.pos[1] * S);
    l.userData.minQuality = QUALITY_RANK[L.minQuality || 'low'] ?? 0;
    l.name = 'local';
    group.add(l);
    locals.push(l);
  }

  // ------------------------------------------------------------ runtime local-light slots
  // created once at the most any level uses (4 + 4) and parked dark: the light count never changes,
  // so no shader recompiles; setQuality decides how many slots are live
  const slots = { point: [], spot: [] };
  for (let i = 0; i < LIGHT_SLOTS.ultra.point; i++) {
    const l = new THREE.PointLight(0xffffff, 0, 0, 2); l.name = 'slot.point'; l.visible = false; group.add(l); slots.point.push(l);
  }
  for (let i = 0; i < LIGHT_SLOTS.ultra.spot; i++) {
    const l = new THREE.SpotLight(0xffffff, 0, 0, Math.PI / 6, 0.4, 2); l.name = 'slot.spot'; l.visible = false;
    group.add(l); group.add(l.target); slots.spot.push(l);
  }
  // three.js only counts visible lights when it builds shaders, so the slot count must not depend
  // on how many lights are wanted: once any light was asked for, every slot of the level is visible
  let slotCaps = LIGHT_SLOTS.high, serial = 0, slotsLive = false;
  const wanted = new Set();
  function assignSlots() {
    for (const type of ['point', 'spot']) {
      const list = [...wanted].filter((h) => h.def.type === type).sort((a, b) => (b.def.priority || 0) - (a.def.priority || 0) || a.serial - b.serial);
      slots[type].forEach((l, i) => {
        const live = slotsLive && i < slotCaps[type];
        const h = live ? list[i] || null : null;
        l.visible = live;
        l.userData.owner = h;
        if (h) apply(l, h.def); else l.intensity = 0;
      });
    }
  }
  function apply(l, d) {
    if (d.position) l.position.set(d.position[0], d.position[1], d.position[2]);
    if (d.color !== undefined) l.color.set(d.color);
    l.intensity = d.intensity ?? 0;
    l.distance = d.distance ?? 0;
    if (l.isSpotLight) {
      l.angle = THREE.MathUtils.degToRad(d.angle ?? 30);
      l.penumbra = d.penumbra ?? 0.4;
      if (d.target) l.target.position.set(d.target[0], d.target[1], d.target[2]);
      l.target.updateMatrixWorld();
    }
  }
  function addLocalLight(def) {
    if (def.type !== 'point' && def.type !== 'spot') return null;
    const h = {
      def: { ...def }, serial: serial++,
      set(patch) {
        Object.assign(h.def, patch);
        for (const l of slots[h.def.type]) if (l.userData.owner === h) apply(l, h.def);
      },
      dispose() { wanted.delete(h); assignSlots(); },
    };
    wanted.add(h);
    slotsLive = true;
    assignSlots();
    return h;
  }

  // ------------------------------------------------------------ haze + background
  const prev = { environment: scene.environment, fog: scene.fog, background: scene.background, envInt: scene.environmentIntensity, carEnv: scene.userData.carEnvScale };
  const fogColor = new THREE.Color(preset.fog.color);
  scene.fog = new THREE.Fog(fogColor, preset.fog.start, preset.fog.distance);
  scene.background = fogColor.clone();
  // materials that use scene.environment directly (anything not handed the env map below) get this;
  // car paint, the ball and chrome read scene.userData.carEnvScale (render/cars/materials.js)
  scene.environmentIntensity = preset.env.intensity;
  scene.userData.carEnvScale = preset.env.cars;

  // ------------------------------------------------------------ environment map (reflections / IBL)
  // Capture the real arena from just above the centre spot, so cars and the ball mirror the actual
  // venue (its sky, stands, lamps and emissives). The environment group is borrowed into a capture
  // scene for the six cube renders, then put back.
  const pmrem = new THREE.PMREMGenerator(renderer);
  const captureScene = new THREE.Scene();
  captureScene.background = fogColor.clone();
  let envRT = null, envSize = 0;
  function capture(size) {
    const parent = root.parent;
    try {
      captureScene.add(root);
      captureScene.environment = scene.environment;
      captureScene.environmentIntensity = scene.environmentIntensity;
      captureScene.fog = scene.fog;
      return pmrem.fromScene(captureScene, 0.0, 0.3, 1900, { size, position: new THREE.Vector3(0, 1.6, 0) });
    } catch (e) {
      return null;
    } finally {
      if (parent) parent.add(root); else captureScene.remove(root);
    }
  }
  // hand the env map to every lit arena material so each one's own envMapIntensity counts (three.js
  // otherwise applies scene.environmentIntensity to all materials that rely on scene.environment)
  function assignEnv(tex) {
    root.traverse((o) => {
      const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
      for (const m of mats) {
        if (!m.isMeshStandardMaterial || m.userData.noEnv) continue;
        if (m.userData.envBase === undefined) m.userData.envBase = m.envMapIntensity;
        if (m.envMap !== tex) { const had = !!m.envMap; m.envMap = tex; if (!had) m.needsUpdate = true; }
        m.envMapIntensity = m.userData.envBase * preset.env.intensity;
      }
    });
  }
  function buildEnv(size) {
    if (size === envSize && envRT) return;
    let old = envRT;
    if (!old) {
      // first time: a tiny seed capture (lights only) gives the real capture's metals and glass
      // something to reflect, i.e. one bounce of the arena in its own reflections
      old = capture(32);
      if (old) { scene.environment = old.texture; assignEnv(old.texture); }
    }
    envRT = capture(size);
    if (!envRT) { envRT = old; return; }
    envSize = size;
    scene.environment = envRT.texture;
    assignEnv(envRT.texture);
    if (old) old.dispose();
  }

  // ------------------------------------------------------------ quality
  let envWanted = 128, envDelay = 2, qRank = -1;
  function setQuality(name, q) {
    const sm = q.shadowMap || 2048;
    if (key.shadow.mapSize.x !== sm) {
      key.shadow.mapSize.set(sm, sm);
      if (key.shadow.map) { key.shadow.map.dispose(); key.shadow.map = null; }
    }
    envWanted = [64, 128, 256][Math.max(0, Math.min(2, q.reflections ?? 1))];
    if (envDelay <= 0) buildEnv(envWanted);
    const rank = QUALITY_RANK[name] ?? 2;
    if (rank !== qRank) {
      qRank = rank;
      for (const l of locals) l.visible = rank >= l.userData.minQuality;
      slotCaps = LIGHT_SLOTS[name] || LIGHT_SLOTS.high;
      assignSlots();
      const merge = rank < 2;
      fills.forEach((l, i) => { l.visible = !merge || i === 0; });
      if (fills[0]) fills[0].intensity = fills[0].userData.base + (merge ? extraFill * 0.75 : 0);
      hemi.intensity = preset.ambient.intensity + (merge && fills[0] ? extraFill * 0.12 : 0);
    }
  }

  return {
    preset,
    keyDir,
    key,
    update(camera) {
      // the env map is built a couple of frames after start-up (keeps PMREM work off the start-up path)
      if (envDelay > 0 && --envDelay === 0) buildEnv(envWanted);
      fitShadow(camera);
    },
    setQuality,
    addLocalLight,
    // re-capture reflections (e.g. after the arena's look changed)
    refreshEnv() { const s = envSize || envWanted; envSize = 0; buildEnv(s); },
    dispose() {
      if (envRT) envRT.dispose();
      pmrem.dispose();
      if (key.shadow.map) key.shadow.map.dispose();
      root.remove(group);
      scene.environment = prev.environment; scene.fog = prev.fog; scene.background = prev.background;
      if (prev.envInt !== undefined) scene.environmentIntensity = prev.envInt;
      scene.userData.carEnvScale = prev.carEnv;
    },
  };
}
