// The DFH-style stadium round the Soccar field, modelled in Blender (tools/blender/arena_build.py ->
// stadiumMesh.js): two-tier stand bowl with section-coloured seats, roof canopy on white trusses
// with floodlight banks and an LED edge, end podiums and goal housings, feather flags along the
// stand front, display housings for the screens system (screenMounts), and the crowd: one person
// per seat, lit by the sun / sky visibility baked per seat in Blender, cheering on goals.
//
// createStadium(ctx) -> { object3d, screenMounts, update(view, dt, camera), setCrowd(q), setDetail(level),
//                        setScreenLights(fn), dispose() }
// Static parts use the baked lightmap when stadiumMaps.js has one (tools/blender/arena_build.py --bake).
// From Medium up they also carry photo surface detail (env/detail.js: concrete, painted
// steel, roof sheeting, plastic seats, steel plates) on top of the bake.
import * as THREE from 'three';
import { decodeMesh } from '../meshpack.js';
import { rng } from './textures.js';
import { presetDir } from '../lighting/lighting.js';
import { detailTexture, detailTile, DETAIL_GLSL } from './detail.js';
import { STADIUM_META, STADIUM_B64, CROWD_META, CROWD_B64, FLOODLIGHTS, LIGHTMAP_MAX, LIGHTMAP_WEBP, screenMounts } from './stadiumMesh.js';

// outer footprint of the bowl (uu, rounded rectangle: half extents A, B, corner radius R), for the
// scenery round the stadium
export const BOWL = { A: 8060, B: 10010, R: 5560 };
export { screenMounts };

// ------------------------------------------------------------------ screen light on baked parts
// The stadium is baked, so the screens' real-time lights (render/screens/emission.js: point lights
// behind the jumbos, hemisphere lights for the ribbon ring) would not reach it. setScreenLights hands
// those lights to this module, which evaluates them in the baked materials and the crowd with the
// same maths as three.js (inverse-square point lights, hemisphere mix), from Medium up (SCREEN_LIGHT).
const SCREEN_PTS = 4, SCREEN_HEMIS = 2;
// the stands are rough concrete and seats under a bright sky: they take less of the screens' light
// than the glossy cars and turf the screens' lights were tuned on (a goal tints them, never floods)
const SCREEN_GAIN = 0.4;
const SCREEN_GLSL = /* glsl */`
uniform vec3 uScrPos[${SCREEN_PTS}];
uniform vec3 uScrCol[${SCREEN_PTS}];
uniform vec3 uScrHemi[${SCREEN_HEMIS * 3}];   // per light: direction, sky colour, ground colour
vec3 screenIrradiance(vec3 p, vec3 n) {
  vec3 e = vec3(0.0);
  for (int i = 0; i < ${SCREEN_PTS}; i++) {
    vec3 d = uScrPos[i] - p;
    float d2 = max(dot(d, d), 1.0);
    e += uScrCol[i] * max(dot(n, d * inversesqrt(d2)), 0.0) / d2;
  }
  for (int i = 0; i < ${SCREEN_HEMIS}; i++) e += mix(uScrHemi[i * 3 + 2], uScrHemi[i * 3 + 1], 0.5 * dot(n, uScrHemi[i * 3]) + 0.5);
  return e;
}`;
function makeScreenUniforms() {
  return {
    uScrPos: { value: Array.from({ length: SCREEN_PTS }, () => new THREE.Vector3()) },
    uScrCol: { value: Array.from({ length: SCREEN_PTS }, () => new THREE.Vector3()) },
    uScrHemi: { value: Array.from({ length: SCREEN_HEMIS * 3 }, () => new THREE.Vector3()) },
  };
}
const _wp = new THREE.Vector3();
function syncScreenUniforms(u, lights) {
  let ip = 0, ih = 0;
  for (const l of lights) {
    if (l.isPointLight && ip < SCREEN_PTS) {
      l.getWorldPosition(_wp);
      u.uScrPos.value[ip].copy(_wp);
      u.uScrCol.value[ip++].set(l.color.r, l.color.g, l.color.b).multiplyScalar(l.intensity * SCREEN_GAIN);
    } else if (l.isHemisphereLight && ih < SCREEN_HEMIS) {
      const k = l.intensity * SCREEN_GAIN;
      u.uScrHemi.value[ih * 3].copy(l.position).normalize();
      u.uScrHemi.value[ih * 3 + 1].set(l.color.r, l.color.g, l.color.b).multiplyScalar(k);
      u.uScrHemi.value[ih * 3 + 2].set(l.groundColor.r, l.groundColor.g, l.groundColor.b).multiplyScalar(k);
      ih++;
    }
  }
  for (; ip < SCREEN_PTS; ip++) u.uScrCol.value[ip].set(0, 0, 0);
  for (; ih < SCREEN_HEMIS; ih++) { u.uScrHemi.value[ih * 3 + 1].set(0, 0, 0); u.uScrHemi.value[ih * 3 + 2].set(0, 0, 0); }
}

// ------------------------------------------------------------------ crowd
const CROWD_VERT = /* glsl */`
attribute vec3 iPos;
attribute vec3 iCol;
attribute vec4 iRnd;
attribute vec2 iLight;          // baked: sun visibility, sky visibility
uniform float uTime;
uniform float uExcite;
uniform vec3 uSun, uSky, uSunDir;
#ifdef SCREEN_LIGHT
${SCREEN_GLSL}
#endif
varying vec2 vL;
varying vec3 vCol;
varying vec4 vRnd;
varying vec2 vSize;
varying vec3 vLight;
#include <fog_pars_vertex>
void main() {
  vec3 toCam = cameraPosition - iPos;
  vec2 dir = normalize(toCam.xz + vec2(1e-4));
  vec3 right = vec3(dir.y, 0.0, -dir.x);
  float h = 1.0 * (0.88 + 0.24 * iRnd.y);
  float w = 0.6 * (0.9 + 0.2 * iRnd.y);
  float hop = max(0.0, sin(uTime * (6.0 + iRnd.x * 3.0) + iRnd.x * 40.0));
  float bob = hop * hop * uExcite * (0.22 + 0.2 * iRnd.w) + sin(uTime * (1.1 + iRnd.y) + iRnd.x * 30.0) * 0.02;
  vec3 p = iPos + right * (position.x * w) + vec3(0.0, position.y * h + bob, 0.0);
  vL = vec2(position.x * w, position.y * h);
  vSize = vec2(w, h);
  vCol = iCol;
  vRnd = iRnd;
  // the person faces the pitch: sun from the front lights them fully, from behind only the rim
  vec2 face = normalize(-iPos.xz + vec2(1e-4));
  float front = 0.35 + 0.65 * max(0.0, dot(face, normalize(uSunDir.xz)));
  vLight = uSun * iLight.x * front * max(0.0, uSunDir.y) + uSky * (0.25 + 0.75 * iLight.y);
  #ifdef SCREEN_LIGHT
  vLight += screenIrradiance(iPos + vec3(0.0, 0.8, 0.0), vec3(face.x, 0.0, face.y)) * (0.4 + 0.6 * iLight.y) * 0.3183099;
  #endif
  vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;
const CROWD_FRAG = /* glsl */`
uniform float uExcite;
uniform float uTime;
varying vec2 vL;
varying vec3 vCol;
varying vec4 vRnd;
varying vec2 vSize;
varying vec3 vLight;
#include <fog_pars_fragment>
float sdBox(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
void main() {
  float h = vSize.y;
  vec2 p = vL;
  float head = length(p - vec2(0.0, h - 0.15)) - 0.12;
  float body = sdBox(p - vec2(0.0, (h - 0.27) * 0.5), vec2(0.21, (h - 0.27) * 0.5), 0.09);
  float d = min(head, body);
  float arms = 1e3;
  if (vRnd.w * uExcite > 0.3) {
    float wave = sin(uTime * 7.0 + vRnd.x * 20.0) * 0.05;
    arms = min(sdBox(p - vec2(-0.24 + wave, h - 0.12), vec2(0.045, 0.2), 0.04), sdBox(p - vec2(0.24 + wave, h - 0.12), vec2(0.045, 0.2), 0.04));
    d = min(d, arms);
  }
  // far away a person is a few pixels: the silhouettes melt into a soft band of colour
  float far = smoothstep(0.03, 0.09, fwidth(vL.y));
  float cov = clamp(0.5 - d / max(fwidth(d), 1e-4), 0.0, 1.0);
  if (cov <= 0.0) discard;
  vec3 skin = pow(mix(vec3(0.95, 0.72, 0.55), vec3(0.35, 0.22, 0.14), vRnd.z), vec3(2.2));
  vec3 c = (head < 0.0 || arms < 0.0 && p.y > h - 0.1) ? skin : vCol;
  if (head < 0.0 && p.y > h - 0.1 && vRnd.y > 0.45) c = pow(vec3(0.12, 0.08, 0.05) + vRnd.z * 0.15, vec3(2.2));
  float shade = 0.6 + 0.4 * smoothstep(0.0, h, p.y);
  shade *= 0.85 + 0.3 * fract(vRnd.x * 13.7);
  vec3 col = c * vLight * shade;
  col = mix(col, mix(col, vec3(dot(col, vec3(0.3, 0.5, 0.2))), 0.35) * 0.85, far);
  gl_FragColor = vec4(col, cov);
  #include <fog_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function buildCrowd(preset, screenU) {
  const R = rng(2024);
  const n = CROWD_META.n, q = CROWD_META.q;
  const bin = Uint8Array.from(atob(CROWD_B64), (c) => c.charCodeAt(0)).buffer;
  const P = new Int16Array(bin, 0, n * 3), A8 = new Uint8Array(bin, CROWD_META.attrOff, n * 4);
  const palette = [0xc8c8c8, 0x2a2a2e, 0xb83a34, 0xd8b040, 0x3d8a4e, 0x6e4f9a, 0x3a8f9c, 0xc06a98, 0x5e4a3a, 0x4060b8, 0xd88040, 0x8a9098]
    .map((h) => new THREE.Color(h));
  const blue = [0x1f6bff, 0x2f8cff, 0x103a9a, 0xe8eef8].map((h) => new THREE.Color(h));
  const orange = [0xff7a14, 0xffa040, 0xc75008, 0xf8f0e8].map((h) => new THREE.Color(h));
  const order = [];
  for (let i = 0; i < n; i++) if (R() < 0.93) order.push(i);   // a few empty seats
  // shuffle so that reducing the instance count thins the crowd evenly
  for (let i = order.length - 1; i > 0; i--) { const j = (R() * (i + 1)) | 0; const t = order[i]; order[i] = order[j]; order[j] = t; }
  const m = order.length;
  const iPos = new Float32Array(m * 3), iCol = new Float32Array(m * 3), iRnd = new Float32Array(m * 4), iLight = new Float32Array(m * 2);
  for (let k = 0; k < m; k++) {
    const i = order[k];
    // Blender (x, y, z) -> three (x, z, -y); the seat point is on the tread: stand people 5 cm up
    const bx = P[i * 3] / q, by = P[i * 3 + 1] / q, bz = P[i * 3 + 2] / q;
    iPos[k * 3] = bx + (R() - 0.5) * 0.12; iPos[k * 3 + 1] = bz + 0.05; iPos[k * 3 + 2] = -by + (R() - 0.5) * 0.12;
    const side = (A8[i * 4 + 3] >> 1) & 3;   // 1 orange end, 2 blue end
    const r = R();
    let c;
    if (side === 2 && r < 0.72) c = blue[(R() * 4) | 0];
    else if (side === 1 && r < 0.72) c = orange[(R() * 4) | 0];
    else if (r < 0.4) c = (R() < 0.5 ? orange : blue)[(R() * 3) | 0];
    else c = palette[(R() * palette.length) | 0];
    c = c.clone().multiplyScalar(0.8 + 0.25 * R());
    iCol[k * 3] = c.r; iCol[k * 3 + 1] = c.g; iCol[k * 3 + 2] = c.b;
    iRnd[k * 4] = R(); iRnd[k * 4 + 1] = R(); iRnd[k * 4 + 2] = R(); iRnd[k * 4 + 3] = R();
    iLight[k * 2] = A8[i * 4 + 1] / 255; iLight[k * 2 + 1] = A8[i * 4 + 2] / 255;
  }
  const quad = new THREE.PlaneGeometry(1, 1);
  quad.translate(0, 0.5, 0);
  const g = new THREE.InstancedBufferGeometry();
  g.index = quad.index;
  g.setAttribute('position', quad.attributes.position);
  g.setAttribute('iPos', new THREE.InstancedBufferAttribute(iPos, 3));
  g.setAttribute('iCol', new THREE.InstancedBufferAttribute(iCol, 3));
  g.setAttribute('iRnd', new THREE.InstancedBufferAttribute(iRnd, 4));
  g.setAttribute('iLight', new THREE.InstancedBufferAttribute(iLight, 2));
  g.userData.total = m;
  g.instanceCount = m;
  quad.dispose();
  // sun / sky light on the crowd from the preset (the key light and the hemisphere's sky colour)
  const key = preset.key, el = THREE.MathUtils.degToRad(key.elevation), az = THREE.MathUtils.degToRad(key.azimuth);
  const sunDir = new THREE.Vector3(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az));
  const crowdTint = new THREE.Color(preset.crowd.light);
  const sun = new THREE.Color(key.color).multiplyScalar(key.intensity * 0.55).multiply(crowdTint);
  const sky = new THREE.Color(preset.ambient.sky).multiplyScalar(preset.ambient.intensity * 1.3).multiply(crowdTint);
  const mat = new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
      uTime: { value: 0 }, uExcite: { value: 0.1 }, uSun: { value: sun }, uSky: { value: sky }, uSunDir: { value: sunDir },
    }]),
    vertexShader: CROWD_VERT, fragmentShader: CROWD_FRAG, fog: true, alphaToCoverage: true,
  });
  Object.assign(mat.uniforms, screenU);   // shared objects: one update feeds every material
  const mesh = new THREE.Mesh(g, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;   // before the seats: discard kills early-z for later draws on tile GPUs
  mesh.name = 'crowd';
  return mesh;
}

// ------------------------------------------------------------------ floodlight glow sprites
const GLOW_VERT = /* glsl */`
uniform float uScale;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = 9.0 * uScale / max(-mv.z, 1.0);
  gl_Position = projectionMatrix * mv;
}`;
const GLOW_FRAG = /* glsl */`
uniform vec3 uColor;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float r = dot(c, c);
  if (r > 1.0) discard;
  float a = exp(-r * 5.0) * 0.9 + exp(-r * 40.0) * 0.6;
  gl_FragColor = vec4(uColor * a, 1.0);
  #include <colorspace_fragment>
}`;

// ------------------------------------------------------------------ stadium
export function createStadium(ctx) {
  const renderer = ctx.renderer;
  const L = ctx.lighting;
  const group = new THREE.Group();
  group.name = 'stadium';
  const disposables = [];
  const track = (o) => { disposables.push(o); return o; };

  const geo = decodeMesh(STADIUM_META, STADIUM_B64, { scale: 1 });
  for (const g of Object.values(geo)) track(g);
  const E = L.emissive ?? 1;
  // Static, baked-lit parts (Blender Cycles lightmap: sun, sky, bounce light, ambient occlusion): unlit
  // materials, albedo (vertex colour) x lightmap. No real-time lights touch them, so they cost one
  // texture read per pixel on every quality level.
  const lightMap = LIGHTMAP_WEBP ? track(new THREE.TextureLoader().load('data:image/webp;base64,' + LIGHTMAP_WEBP)) : null;
  if (lightMap) {
    lightMap.channel = 1; lightMap.flipY = false; lightMap.colorSpace = THREE.SRGBColorSpace;
    lightMap.anisotropy = 4;
  }
  const baked = (o) => track(lightMap
    ? new THREE.MeshBasicMaterial({ vertexColors: true, lightMap, lightMapIntensity: LIGHTMAP_MAX * Math.PI, ...o })
    : new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, ...o }));
  const std = (o) => track(new THREE.MeshStandardMaterial({ vertexColors: true, ...o }));
  // screen light (setScreenLights): added to the lightmap's irradiance, normal from screen derivatives.
  // Photo detail (DETAIL, Medium+): albedo grain and stains, and a normal-mapped relief that shades
  // the baked light by the sun direction (the bake has no direction of its own).
  const screenU = makeScreenUniforms();
  let screenLights = null;
  const sunL = { value: presetDir(L.key.azimuth, L.key.elevation) };
  const bakedLit = (m, det = null) => {
    if (!m.isMeshBasicMaterial) return m;
    const u = { ...screenU, uSunL: sunL };
    const mode = det?.mode ?? 0;
    if (det) {
      u.uDet = { value: detailTexture(det.tex) };
      u.uDetP = { value: new THREE.Vector4(detailTile(det.tex) * (det.scale ?? 1), 1, det.amount ?? 0.8, det.bump ?? 1) };
      m.userData.detail = true;
    }
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\n#if defined(SCREEN_LIGHT) || defined(DETAIL)\nvarying vec3 vScrW;\n#endif')
        .replace('#include <fog_vertex>', '#include <fog_vertex>\n#if defined(SCREEN_LIGHT) || defined(DETAIL)\nvScrW = (modelMatrix * vec4(transformed, 1.0)).xyz;\n#endif');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
          #if defined(SCREEN_LIGHT) || defined(DETAIL)
          varying vec3 vScrW;
          #endif
          #ifdef SCREEN_LIGHT
          ${SCREEN_GLSL}
          #endif
          #ifdef DETAIL
          uniform sampler2D uDet; uniform vec4 uDetP; uniform vec3 uSunL;
          ${DETAIL_GLSL}
          #endif`)
        .replace('#include <color_fragment>', `#include <color_fragment>
          #ifdef DETAIL
          vec3 bkN = normalize(cross(dFdx(vScrW), dFdy(vScrW)));
          if (dot(bkN, cameraPosition - vScrW) < 0.0) bkN = -bkN;
          vec4 dt = detailSample(uDet, vScrW, bkN, uDetP.x, ${mode});
          // weathering: the same photo far larger, streaked down vertical faces
          float stain = texture2D(uDet, vec2(dot(vScrW.xz, vec2(0.7071)) / (uDetP.x * 7.0), vScrW.y / (uDetP.x * 28.0))).r * 2.0;
          diffuseColor.rgb *= mix(1.0, dt.x, uDetP.z) * mix(1.0, stain, uDetP.z * 0.55 * (1.0 - abs(bkN.y)));
          vec3 bkNp = normalize(bkN + dt.yzw * uDetP.w);
          // relief lit by the sun on top and by light bounced off the sunlit pitch underneath
          vec3 detL = bkN.y < -0.3 ? normalize(vec3(uSunL.x, -0.7, uSunL.z)) : uSunL;
          float detBump = (max(dot(bkNp, detL), 0.0) + 0.45) / (max(dot(bkN, detL), 0.0) + 0.45);
          #endif`)
        .replace('#include <aomap_fragment>', `#ifdef DETAIL
          reflectedLight.indirectDiffuse *= detBump;
          #endif
          #ifdef SCREEN_LIGHT
          vec3 scrN = normalize(cross(dFdx(vScrW), dFdy(vScrW)));
          if (dot(scrN, cameraPosition - vScrW) < 0.0) scrN = -scrN;   // face the viewer (double-sided roof)
          reflectedLight.indirectDiffuse += screenIrradiance(vScrW, scrN) * RECIPROCAL_PI;
          #endif
          #include <aomap_fragment>`);
    };
    m.customProgramCacheKey = () => 'tp-baked-' + (det ? det.tex + mode : 'plain');
    return m;
  };
  const mats = {
    concrete: bakedLit(baked({}), { tex: 'concrete', amount: 1.0, bump: 1.4 }),
    seat: bakedLit(baked({}), { tex: 'seat', amount: 0.6, bump: 0.6 }),
    roof: bakedLit(baked({ side: THREE.DoubleSide }), { tex: 'roof', mode: 1, scale: 2, amount: 1.0, bump: 1.6 }),
    dark: bakedLit(baked({}), { tex: 'plates', amount: 0.8, bump: 1.0 }),
    steel: bakedLit(baked({}), { tex: 'steel', amount: 0.6, bump: 0.8 }),
    steel_rt: std({ roughness: 0.4, metalness: 0.6 }),
    dark_rt: std({ roughness: 0.45, metalness: 0.4 }),
    glow: track(new THREE.MeshBasicMaterial({ vertexColors: true, color: new THREE.Color().setScalar(3.2 * E) })),
    lamp: track(new THREE.MeshBasicMaterial({ vertexColors: true, color: new THREE.Color(L.floodlights.color).multiplyScalar(L.floodlights.intensity * 0.9) })),
    flag: std({ roughness: 0.7, side: THREE.DoubleSide }),
  };
  // feather flags wave: the blade swings round its pole, more towards the free edge (uv.x) and top
  const flagTime = { value: 0 };
  mats.flag.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = flagTime;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        float ph = uTime * 2.3 + position.x * 0.37 + position.z * 0.21;
        float amt = uv.x * (0.35 + 0.65 * uv.y);
        transformed.x += sin(ph) * 0.22 * amt;
        transformed.z += cos(ph * 1.3) * 0.22 * amt;`);
  };
  mats.flag.customProgramCacheKey = () => 'tp-flag';
  const meshes = {};
  for (const [slot, g] of Object.entries(geo)) {
    const m = new THREE.Mesh(g, mats[slot] || mats.concrete);
    m.name = 'stadium.' + slot;
    m.receiveShadow = false; m.castShadow = false;
    meshes[slot] = m;
    group.add(m);
  }

  // floodlight halos
  const lampPos = new Float32Array(FLOODLIGHTS.length * 3);
  FLOODLIGHTS.forEach((f, i) => { lampPos[i * 3] = f[0] + f[3] * 0.3; lampPos[i * 3 + 1] = f[1] + f[4] * 0.3; lampPos[i * 3 + 2] = f[2] + f[5] * 0.3; });
  const lampGeo = track(new THREE.BufferGeometry());
  lampGeo.setAttribute('position', new THREE.BufferAttribute(lampPos, 3));
  const haloSize = L.floodlights.haloSize || 1;
  const glowMat = track(new THREE.ShaderMaterial({
    uniforms: { uScale: { value: 1 }, uColor: { value: new THREE.Color(L.floodlights.color).multiplyScalar(L.floodlights.halo) } },
    vertexShader: GLOW_VERT, fragmentShader: GLOW_FRAG, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true,
  }));
  const glows = new THREE.Points(lampGeo, glowMat);
  glows.name = 'floodlightGlow'; glows.frustumCulled = false;
  group.add(glows);

  const crowd = buildCrowd(L, screenU);
  const screenMats = [...['concrete', 'seat', 'roof', 'dark', 'steel'].map((k) => mats[k]).filter((m) => m.isMeshBasicMaterial), crowd.material];
  function setDefine(name, on, list) {
    for (const m of list) {
      if (!!m.defines?.[name] === on) continue;
      m.defines = m.defines || {};
      if (on) m.defines[name] = ''; else delete m.defines[name];
      m.needsUpdate = true;
    }
  }
  const setScreenLightDefine = (on) => setDefine('SCREEN_LIGHT', on, screenMats);
  const detailMats = Object.values(mats).filter((m) => m.userData.detail);
  track(crowd.geometry); track(crowd.material);
  group.add(crowd);

  let time = 0, excite = 0.1;
  return {
    object3d: group,
    screenMounts,
    materials: mats,
    update(view, dt, camera) {
      time += dt;
      const m = view && view.match;
      const target = m && (m.state === 'goal' || m.state === 'ended') ? 1.0 : (m && m.state === 'countdown' ? 0.35 : 0.12);
      excite += (target - excite) * Math.min(1, dt * 2.5);
      crowd.material.uniforms.uTime.value = time;
      crowd.material.uniforms.uExcite.value = excite;
      flagTime.value = time;
      const h = renderer.domElement.height;
      const fov = camera ? camera.fov : 70;
      glowMat.uniforms.uScale.value = h / (2 * Math.tan(THREE.MathUtils.degToRad(fov) / 2)) * haloSize;
      if (screenLights) syncScreenUniforms(screenU, screenLights());
    },
    // fn() -> the screens' current lights (screens.lights); evaluated on the baked parts from Medium up
    setScreenLights(fn) { screenLights = fn; },
    setCrowd(q) { crowd.geometry.instanceCount = Math.round(crowd.geometry.userData.total * q); crowd.visible = q > 0; },
    setDetail(level) {
      glows.visible = level > 0;
      setScreenLightDefine(level > 0);
      setDefine('DETAIL', level > 0, detailMats);
      if (meshes.flag) meshes.flag.visible = level > 0;
    },
    dispose() { for (const d of disposables) d.dispose && d.dispose(); },
  };
}
