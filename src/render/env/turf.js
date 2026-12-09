// Pitch turf: the floor's turf shading and the 3D grass (Rocket League-style dense, chunky blades).
//
// One tileable "blade map" drives everything, so the grass looks the same up close and far away:
//   R  blade height at this texel (0 = bare ground, 1 = full grass height). Blades are leaning,
//      tapering spikes stamped into a height field, so a texel is solid from the ground up to R.
//   GB the blade surface's slope normal (tile space, xy * 0.5 + 0.5): tufts lit on the sun side.
//   A  per-blade tint id (some blades yellower or darker).
// It is mipmapped, so at distance the blades average into a smooth mid-tone with no noise.
//
//   * Floor (every quality level, grass on or off): the turf seen from above. Colour = pitch paint
//     (stripes, lines, team tints from the field texture) x a root-to-tip ramp at the blade map's
//     height, lit by a cheap turf-only light model (below). Non-turf parts of the floor (hex aprons,
//     concrete midline, centre platform) keep the full PBR material.
//   * 3D grass (Medium and up, Settings > Graphics > Grass): a stack of thin "shell" layers in a
//     small patch that follows the camera. Each layer keeps the texels whose blade reaches it, drawn
//     top layer first so lower layers and the floor are depth-rejected where blades cover them.
//     Edges are anti-aliased through alpha-to-coverage (MSAA). Blades shrink smoothly into the
//     floor where they would get smaller than about a pixel (measured per pixel from the blade map's
//     screen footprint, so it adapts to resolution and render scale); a shrunken blade keeps its tip
//     colour, which is exactly what the floor shows there, so there is no visible hand-over.
//   * Light model (floor turf and shells alike, so they always match): the scene's directional
//     lights with a wrapped diffuse on the blade normal and the key light's shadow, hemisphere +
//     ambient + the arena environment map's irradiance, back-lit translucency at blade tips, a
//     grazing-angle sheen and the mowing-stripe sheen. No specular BRDF or per-light PBR: grass
//     doesn't need it, and the shells are many layers deep, so each fragment has to be cheap.
// Look parameters (colours, sheen, translucency...) come from the arena's lighting preset
// (preset.turf, see lighting/presets.js).
import * as THREE from 'three';
import { ARENA_PARAMS } from '../../sim/arena.js';
import { rng, STRIPE_W } from './textures.js';

const { X, Y } = ARENA_PARAMS;

export const GRASS_H = 0.065;       // m, full grass height
const BLADE_N = 512;                // blade map texels per side
const BLADE_TILE = 1.0;             // m covered by one blade map tile
const BLADE_ROT = 0.37;             // rad: the tile grid is rotated so it never lines up with the pitch or camera
const MACRO_TILE = 3.7;             // m covered by one tile of the large-scale clump/tint noise
const TEXEL = BLADE_TILE / BLADE_N; // m per blade map texel
// shells shrink into the floor between these blade-map texels-per-pixel (a blade is ~5 texels wide,
// a tuft ~15)
const FADE_TPP = [4.0, 10.0];
// flat floor: the gaps between blades show matted thatch, not bare ground ([with 3D grass, without])
const FLOOR_LIFT = [0.15, 0.4];
// 3D blades: lighter roots, so seen from a chase camera (where you see a lot of blade sides) the 3D
// grass has the same overall tone as the flat floor beyond it and doesn't read as a separate zone
const SHELL_LIFT = 0.2;

// ------------------------------------------------------------------ textures
// Tileable periodic noise: a few cosine waves with integer frequencies over the tile.
function periodicNoise(R, n, fmin, fmax) {
  const waves = [];
  for (let k = 0; k < n; k++) {
    const fx = Math.round(fmin + R() * (fmax - fmin)) * (R() < 0.5 ? -1 : 1), fy = Math.round(fmin + R() * (fmax - fmin));
    waves.push([fx, fy, R() * Math.PI * 2, 0.5 + R()]);
  }
  const norm = waves.reduce((a, w) => a + w[3], 0);
  return (u, v) => { let s = 0; for (const [fx, fy, ph, a] of waves) s += a * Math.cos(2 * Math.PI * (fx * u + fy * v) + ph); return 0.5 + 0.5 * s / norm; };
}

function makeBladeMap() {
  const N = BLADE_N, R = rng(4242);
  const top = new Float32Array(N * N), id = new Float32Array(N * N).fill(0.5);
  const clump = periodicNoise(R, 7, 2, 7);    // patches of taller tufts, ~15-50 cm
  const swirl = periodicNoise(R, 5, 1, 4);    // neighbouring tufts lean the same way
  const HT = GRASS_H / TEXEL;                 // full grass height in texels
  // one blade: a leaning, arching, tapering spike stamped into the height field (solid from the ground up)
  function blade(px, py, hb, ang, lean, w0, bid) {
    const reach = lean * hb * HT;
    const dx = Math.cos(ang) * reach, dy = Math.sin(ang) * reach;
    const steps = Math.max(12, Math.ceil(reach * 1.5));
    for (let k = 0; k <= steps; k++) {
      const s = k / steps;
      const a = Math.pow(s, 1.5);              // blades arch over towards the tip
      const cx = px + dx * a, cy = py + dy * a, z = hb * s;
      // flat-sided blades that only taper near the tip: stacked shells of a cone would show steps
      const r = w0 * (s < 0.55 ? 1 : 1 - 0.85 * Math.pow((s - 0.55) / 0.45, 1.3)) + 0.5;
      const ri = Math.ceil(r);
      for (let oy = -ri; oy <= ri; oy++) for (let ox = -ri; ox <= ri; ox++) {
        const fx = Math.round(cx) + ox, fy = Math.round(cy) + oy;
        const ddx = fx - cx, ddy = fy - cy;
        if (ddx * ddx + ddy * ddy > r * r) continue;
        const i = (((fy % N) + N) % N) * N + (((fx % N) + N) % N);
        if (z > top[i]) { top[i] = z; id[i] = bid; }
      }
    }
  }
  // tufts on a jittered grid: 3-5 chunky blades fanning out from one root, mostly leaning one way
  // (+v, the way the pitch is mown; the shader mirrors the map on alternate stripes)
  const CELL = 9.5;
  const cells = Math.round(N / CELL);
  for (let gy = 0; gy < cells; gy++) for (let gx = 0; gx < cells; gx++) {
    const px = (gx + R()) * (N / cells), py = (gy + R()) * (N / cells);
    const c = clump(px / N, py / N);
    const th = Math.min(1, Math.max(0.3, (0.6 + 0.4 * R()) * (0.6 + 0.55 * c)));
    const tang = Math.PI / 2 + (R() - 0.5) * 2.0 + (swirl(px / N, py / N) - 0.5) * 2.0;
    const tid = R();
    const nb = 5 + Math.floor(R() * 4);
    for (let j = 0; j < nb; j++) {
      const hb = th * (0.6 + 0.4 * R());
      const off = R() * 4, oa = R() * Math.PI * 2;
      blade(px + Math.cos(oa) * off, py + Math.sin(oa) * off, hb, tang + (R() - 0.5) * 2.6, 0.1 + 0.4 * R(),
        1.3 + 1.2 * R(), Math.min(1, Math.max(0, tid + (R() - 0.5) * 0.35)));
    }
  }
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x;
    const hx = (top[y * N + (x + 1) % N] - top[y * N + (x + N - 1) % N]) * HT * 0.5;
    const hy = (top[((y + 1) % N) * N + x] - top[((y + N - 1) % N) * N + x]) * HT * 0.5;
    const l = Math.hypot(hx, hy, 1);
    data[i * 4] = Math.round(top[i] * 255);
    data[i * 4 + 1] = Math.round((-hx / l * 0.5 + 0.5) * 255);
    data[i * 4 + 2] = Math.round((-hy / l * 0.5 + 0.5) * 255);
    data[i * 4 + 3] = Math.round(id[i] * 255);
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// Field-wide turf data at the mask's resolution (16 uu / texel), one fetch for the shells and floor:
//   R  turf amount (from the field texture's turf mask: 0 on aprons, concrete, platform, pad plates)
//   G  large-scale clump height variation, B  large-scale tint variation (breaks up the blade map's
//      repetition; the field is unique, so this never repeats)
//   A  paint-free (from the paint mask: 0 under painted lines and rings). Team-coloured turf is
//      turf, so it grows blades in its own colour.
function makeTurfField(maskCanvas, paintCanvas) {
  const W = maskCanvas.width, H = maskCanvas.height;
  const m = maskCanvas.getContext('2d').getImageData(0, 0, W, H).data;
  const pm = paintCanvas ? paintCanvas.getContext('2d').getImageData(0, 0, W, H).data : null;
  const R = rng(911);
  const a = periodicNoise(R, 9, 2, 9), b = periodicNoise(R, 9, 2, 9);
  const per = MACRO_TILE * 100 / 16;   // noise period in texels
  const data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, j = ((H - 1 - y) * W + x) * 4;   // canvas rows run top-down, uv bottom-up
    data[i] = m[j];
    data[i + 1] = Math.round(a(x / per, y / per) * 255);
    data[i + 2] = Math.round(b(x / per, y / per) * 255);
    data[i + 3] = pm ? pm[j] : 255;
  }
  const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// ------------------------------------------------------------------ GLSL
// Declarations + helpers, inserted before main() of a MeshStandardMaterial fragment shader (after
// three.js's light, shadow and env-map declarations, which turfLight() uses).
const TURF_PARS = /* glsl */`
uniform sampler2D uBlade;
uniform sampler2D uTurfField;
uniform vec3 uTurfRoot;      // linear multipliers on the pitch paint at blade roots / tips
uniform vec3 uTurfTip;
uniform vec3 uTurfSheen;     // grazing-angle sheen colour (times the sky's brightness)
uniform vec4 uTurfA;         // x tint variation, y wrap, z translucency, w mow-stripe sheen
uniform vec4 uTurfB;         // x graze lift, y normal strength, z sheen strength, w paint contrast
uniform float uFloorLift;    // flat floor: thatch level between blades (0 = bare roots)
// 1 on turf, 0 on paint
// (from the field's paint mask, turfField().w: team-coloured turf counts as turf)
// blade height the flat floor shows for a blade-map texel: matted thatch between the blades, and at
// grazing angles the blades in front hide the ground, so you see their upper halves. The 3D grass
// fades into exactly this, so there is no edge where it ends.
float turfFloorH(float r, float clump, vec3 wp) {
  vec3 Vw = normalize(cameraPosition - wp);
  float h = uFloorLift + (1.0 - uFloorLift) * r * mix(0.7, 1.08, clump);
  return mix(h, 0.45 + 0.55 * h, uTurfB.x * pow(1.0 - abs(Vw.y), 2.0));
}
// world xz (m) -> blade map uv; the map is mirrored on alternate mowing stripes (blades lean the other way)
vec2 turfBladeUV(vec2 w, out float sgn) {
  float band = floor(w.y * ${(100 / STRIPE_W).toFixed(6)});
  sgn = mod(band, 2.0) < 0.5 ? 1.0 : -1.0;
  vec2 q = vec2(w.x, w.y * sgn);
  return mat2(${Math.cos(BLADE_ROT).toFixed(6)}, ${Math.sin(BLADE_ROT).toFixed(6)}, ${(-Math.sin(BLADE_ROT)).toFixed(6)}, ${Math.cos(BLADE_ROT).toFixed(6)}) * q * ${(1 / BLADE_TILE).toFixed(4)};
}
// blade map normal (tile space) -> world normal
vec3 turfNormal(vec2 gb, float sgn) {
  vec2 n = gb * 2.0 - 1.0;
  vec2 q = mat2(${Math.cos(BLADE_ROT).toFixed(6)}, ${(-Math.sin(BLADE_ROT)).toFixed(6)}, ${Math.sin(BLADE_ROT).toFixed(6)}, ${Math.cos(BLADE_ROT).toFixed(6)}) * n;
  float nz = sqrt(max(1.0 - dot(n, n), 0.0)) + uTurfB.y;
  return normalize(vec3(q.x, nz, q.y * sgn));
}
vec2 turfFieldUV(vec2 w) { return vec2(w.x * ${(100 / (2 * X)).toFixed(8)} + 0.5, w.y * ${(100 / (2 * Y)).toFixed(8)} + 0.5); }
// anti-aliased coverage of shell layer 'lay' by blade map sample b (heights scaled by hs). The edge
// width is the height field's screen-space change, from the slope stored in the map's normal (so it
// needs no derivatives after a discard): tpx / tpy are the blade map texel steps per pixel.
float turfCover(vec4 b, float hs, float lay, vec2 tpx, vec2 tpy) {
  vec2 g = b.gb * 2.0 - 1.0;
  vec2 slope = g / max(sqrt(max(1.0 - dot(g, g), 0.0)), 0.05) * ${(TEXEL / GRASS_H).toFixed(5)};
  float aa = hs * (abs(dot(slope, tpx)) + abs(dot(slope, tpy))) + 0.01;
  return clamp((b.r * hs - lay) / aa + 0.5, 0.0, 1.0);
}
// x: turf amount (0 off the pitch), y: clump height, z: tint, w: paint-free (0 under painted lines)
vec4 turfField(vec2 fuv) {
  vec4 f = texture2D(uTurfField, fuv);
  f.x = smoothstep(0.1, 0.9, f.x);
  f.w = smoothstep(0.3, 0.7, f.w);
  if (fuv.x <= 0.0 || fuv.x >= 1.0 || fuv.y <= 0.0 || fuv.y >= 1.0) f.x = 0.0;
  return f;
}
// colour of turf at blade height fraction h (0 root .. 1 tip) under pitch paint 'paint'
vec3 turfAlbedo(vec3 paint, float h, float id, float tint, float green) {
  vec3 t = mix(uTurfRoot, uTurfTip, smoothstep(0.0, 0.8, h));
  t *= 1.0 + uTurfA.x * ((id - 0.5) * 1.4 + (tint - 0.5) * 0.8) * (0.4 + 0.6 * h);
  // yellower tips on some blades, bluer roots: the hue shift of real turf
  t *= mix(vec3(1.0), vec3(1.06, 1.0, 0.86), clamp((id - 0.55) * 2.5, 0.0, 1.0) * h * green);
  // painted lines: paint covers the blades, so they keep more of their own colour
  vec3 p = mix(vec3(1.0 - uTurfB.w), vec3(1.0 + uTurfB.w * 0.3), h);
  return paint * mix(p, t, green);
}
// lit turf radiance. nW: world blade normal; h: height fraction (translucency at tips); sgn: mow stripe
vec3 turfLight(vec3 albedo, vec3 nW, float h, float sgn) {
  vec3 nV = normalize((viewMatrix * vec4(nW, 0.0)).xyz);
  vec3 upV = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
  vec3 V = normalize(vViewPosition);
  vec3 irr = getAmbientLightIrradiance(ambientLightColor);
  vec3 trans = vec3(0.0);
  float W = uTurfA.y;
  #if NUM_DIR_LIGHTS > 0
    DirectionalLight dl;
    float sh, above;   // (unrolled loop bodies share one scope: no declarations inside)
    #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
    DirectionalLightShadow dls;
    #endif
    #pragma unroll_loop_start
    for ( int i = 0; i < NUM_DIR_LIGHTS; i ++ ) {
      dl = directionalLights[ i ];
      sh = 1.0;
      #if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS )
      dls = directionalLightShadows[ i ];
      sh = receiveShadow ? getShadow( directionalShadowMap[ i ], dls.shadowMapSize, dls.shadowIntensity, dls.shadowBias, dls.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;
      #endif
      above = smoothstep(-0.05, 0.2, dot(upV, dl.direction));
      irr += dl.color * (sh * above * max((dot(nV, dl.direction) + W) / (1.0 + W), 0.0));
      trans += dl.color * (sh * above * pow(max(dot(-V, dl.direction), 0.0), 4.0));
    }
    #pragma unroll_loop_end
  #endif
  #if NUM_HEMI_LIGHTS > 0
    #pragma unroll_loop_start
    for ( int i = 0; i < NUM_HEMI_LIGHTS; i ++ ) {
      irr += getHemisphereLightIrradiance( hemisphereLights[ i ], nV );
    }
    #pragma unroll_loop_end
  #endif
  #if NUM_POINT_LIGHTS > 0
    IncidentLight pl;
    #pragma unroll_loop_start
    for ( int i = 0; i < NUM_POINT_LIGHTS; i ++ ) {
      getPointLightInfo( pointLights[ i ], -vViewPosition, pl );
      irr += pl.color * max((dot(nV, pl.direction) + W) / (1.0 + W), 0.0);
    }
    #pragma unroll_loop_end
  #endif
  vec3 sky = vec3(0.0);
  #ifdef USE_ENVMAP
    sky = getIBLIrradiance(normalize(nV + upV));
    irr += sky;
  #endif
  vec3 col = albedo * irr * RECIPROCAL_PI;
  // back-lit blade tips glow when looking towards the light
  col += albedo * trans * (uTurfA.z * h * RECIPROCAL_PI);
  // grazing sheen: at low angles you mostly see blade tips catching the sky
  float g = pow(1.0 - clamp(dot(V, upV), 0.0, 1.0), 4.0);
  col += uTurfSheen * (dot(sky, vec3(0.2126, 0.7152, 0.0722)) * uTurfB.z * g * h * RECIPROCAL_PI);
  // mowing stripes: the light stripes' blades catch more light, most of all when you look along
  // the mowing direction and at low angles (sgn is +1 on the light stripes)
  vec3 mow = normalize((viewMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz);
  col *= 1.0 + uTurfA.w * sgn * (0.3 + 0.7 * abs(dot(V, mow)));
  return col;
}
`;

function turfUniforms(preset, blade, field) {
  const t = preset.turf || {};
  const lin = (hex, d) => new THREE.Color(hex ?? d);   // sRGB hex -> linear (ColorManagement)
  const v3 = (a, d) => new THREE.Vector3(...(a || d));
  return {
    uBlade: { value: blade },
    uTurfField: { value: field },
    uTurfRoot: { value: v3(t.root, [0.6, 0.22, 0.42]) },
    uTurfTip: { value: v3(t.tip, [2.1, 1.75, 1.8]) },
    uTurfSheen: { value: lin(t.sheenColor, 0xe8f0d0) },
    uTurfA: { value: new THREE.Vector4(t.variation ?? 0.3, t.wrap ?? 0.4, t.translucency ?? 0.6, t.mowSheen ?? 0.09) },
    uTurfB: { value: new THREE.Vector4(t.grazeLift ?? 0.5, t.normal ?? 0.35, t.sheen ?? 0.5, t.paintContrast ?? 0.35) },
    uFade: { value: new THREE.Vector4(FADE_TPP[0], FADE_TPP[1], 10, 12) },
    uAlphaCut: { value: 0.02 },
    uFloorLift: { value: FLOOR_LIFT[1] },
    uShellLift: { value: SHELL_LIFT },
    uLayerStep: { value: 1 / 8 },
  };
}

// ------------------------------------------------------------------ turf
// createTurf(ctx, { field, preset, floorGeometry }) -> { floor, grass, update(camera), setQuality(name, q), setGrass(on), dispose() }
export function createTurf(ctx, { field, preset, floorGeometry, maxAniso }) {
  const { renderer } = ctx;
  const blade = makeBladeMap();
  const tfield = makeTurfField(field.turfMask, field.paintMask);
  blade.anisotropy = maxAniso;
  const U = turfUniforms(preset, blade, tfield);
  if (typeof window !== 'undefined') window.__turf = U;   // dev hook: live-tune the turf look (window.__turfLayers(n, sub) below)

  // ---------------- floor
  const floorMat = new THREE.MeshStandardMaterial({ map: field.map, bumpMap: field.bumpMap, bumpScale: 3, roughness: 0.93, metalness: 0.0, envMapIntensity: 0.35 });
  floorMat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', TURF_PARS + '\nvoid main() {')
      .replace('#include <map_fragment>', `#include <map_fragment>
      vec2 tW = vec2((vMapUv.x - 0.5) * ${(2 * X / 100).toFixed(4)}, (vMapUv.y - 0.5) * ${(2 * Y / 100).toFixed(4)});
      vec4 tF = turfField(vMapUv);
      float tM = tF.x;
      vec3 tPaint = diffuseColor.rgb;`)
      // the full PBR path only where there is something other than turf (aprons, concrete, platform)
      .replace('#include <lights_physical_fragment>', 'if (tM < 0.999) {\n#include <lights_physical_fragment>')
      .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n}')
      .replace('#include <opaque_fragment>', `
      if (tM > 0.001) {
        float sgn;
        vec2 buv = turfBladeUV(tW, sgn);
        vec4 b = texture2D(uBlade, buv, 1.0);   // one mip blurrier than the shells: no blade-scale sparkle on a flat floor
        float h = turfFloorH(b.r, tF.y, vec3(tW.x, 0.0, tW.y));
        vec3 tc = turfLight(turfAlbedo(tPaint, h, b.a, tF.z, tF.w), turfNormal(b.gb * 0.6 + 0.2, sgn), h, sgn);
        outgoingLight = mix(outgoingLight, tc, tM);
      }
      #include <opaque_fragment>`);
  };
  floorMat.customProgramCacheKey = () => 'tp-turf-floor';
  const floor = new THREE.Mesh(floorGeometry, floorMat);
  floor.receiveShadow = true;
  floor.name = 'pitch';

  // ---------------- 3D grass: shells in a camera-following patch
  const grassMat = new THREE.MeshStandardMaterial({ map: field.map, roughness: 1, metalness: 0, envMapIntensity: 0.35, alphaToCoverage: true });
  grassMat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTurfW;\nvarying float vLayer;')
      .replace('#include <project_vertex>', `#include <project_vertex>
      vTurfW = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
      vLayer = instanceMatrix[3][1] * ${(1 / GRASS_H).toFixed(4)};
      vMapUv = vec2(vTurfW.x * ${(100 / (2 * X)).toFixed(8)} + 0.5, vTurfW.z * ${(100 / (2 * Y)).toFixed(8)} + 0.5);`);
    let fs = sh.fragmentShader
      .replace('void main() {', 'varying vec3 vTurfW;\nvarying float vLayer;\nuniform float uShellLift;\nuniform vec4 uFade;\nuniform float uAlphaCut;\nuniform float uLayerStep;\n' + TURF_PARS + '\nvoid main() {')
      // coverage first, before any other texture fetch: most shell fragments are thrown away
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
      vec4 tF = turfField(vMapUv);
      float sgn;
      vec2 buv = turfBladeUV(vTurfW.xz, sgn);
      // blade footprint on screen: shrink the blades into the floor before they get sub-pixel
      vec2 tp = buv * ${BLADE_N.toFixed(1)};
      vec2 tpx = dFdx(tp), tpy = dFdy(tp);
      float tpp = min(length(tpx), length(tpy));
      float fade = (1.0 - smoothstep(uFade.x, uFade.y, tpp)) * (1.0 - smoothstep(uFade.z, uFade.w, length(vTurfW.xz - cameraPosition.xz)));
      float hs = tF.x * fade * mix(0.7, 1.08, tF.y);
      if (vLayer > hs) discard;   // above the tallest blade here (no derivatives are taken after this)
      vec4 b = texture2D(uBlade, buv);
      float cov = turfCover(b, hs, vLayer, tpx, tpy);
      float lay = vLayer;
      #if TURF_SUB > 0
      if (cov < 0.5) {
        // virtual sub-layers: also test the view ray part-way down to the next shell, so close up the
        // blades look solid instead of a stack of slices (one texture fetch per sub-layer)
        vec3 D = normalize(vTurfW - cameraPosition);
        vec2 stepW = D.xz / max(-D.y, 0.12) * (uLayerStep * ${GRASS_H.toFixed(4)} / float(TURF_SUB + 1));
        for (int k = 1; k <= TURF_SUB; k ++) {
          float lk = vLayer - uLayerStep * float(k) / float(TURF_SUB + 1);
          float sk;
          vec4 bk = texture2D(uBlade, turfBladeUV(vTurfW.xz + stepW * float(k), sk));
          float ck = turfCover(bk, hs, lk, tpx, tpy);
          if (cov < 0.5 && ck > cov) { cov = ck; lay = lk; b = bk; sgn = sk; }
        }
      }
      #endif
      if (cov < uAlphaCut) discard;
      // no blades on painted lines and pad rings, so the paint stays crisp (tested only where a blade
      // covers the pixel: most fragments are gone by now; map_fragment's fetch of the same texel is cached)
      float pf = tF.w;
      if (pf < 0.999) { hs *= pf; cov = turfCover(b, hs, lay, tpx, tpy); if (cov < uAlphaCut) discard; }
      float h = clamp(lay / max(hs, 1e-3), 0.0, 1.0);
      // towards the end of the patch the blades take on the floor's look (tone and softer normals),
      // so the 3D grass dissolves into the floor instead of ending in a visible ring round the camera
      float fb = smoothstep(0.0, 0.75, fade);
      h = mix(turfFloorH(b.r, tF.y, vTurfW), uShellLift + (1.0 - uShellLift) * h, fb);
      vec2 bgb = mix(b.gb * 0.6 + 0.2, b.gb, fb);`)
      .replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.a = cov;`);
    // replace the whole PBR light accumulation with the turf light model
    const a = fs.indexOf('#include <lights_physical_fragment>');
    const bIdx = fs.indexOf('#include <opaque_fragment>');
    fs = fs.slice(0, a) + `
      vec3 outgoingLight = turfLight(turfAlbedo(diffuseColor.rgb, h, b.a, tF.z, tF.w), turfNormal(bgb, sgn), h, sgn);
      ` + fs.slice(bIdx);
    sh.fragmentShader = fs;
  };
  grassMat.defines = { TURF_SUB: 1 };
  grassMat.customProgramCacheKey = () => 'tp-turf-grass';
  const plane = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const MAX_LAYERS = 16;
  const grass = new THREE.InstancedMesh(plane, grassMat, MAX_LAYERS);
  grass.receiveShadow = true;
  grass.frustumCulled = false;
  grass.name = 'grass';
  grass.renderOrder = -1;      // before the floor: the floor is depth-rejected under blades
  let layers = 0, grassOn = true, patchR = 10;
  function setLayers(n, sub) {
    layers = n;
    U.uLayerStep.value = n ? 1 / n : 1;
    if (grassMat.defines.TURF_SUB !== sub) { grassMat.defines.TURF_SUB = sub; grassMat.needsUpdate = true; }
    grass.count = n;
    layoutKey = '';
    syncGrass();
  }
  // Each layer only reaches as far as a blade can still be that tall: the blades shrink with distance
  // (the texels-per-pixel fade), so the upper layers only need a small patch. That keeps the cost of a
  // long reach down. Top layer first: lower layers are depth-rejected under blades above.
  if (typeof window !== 'undefined') window.__turfLayers = (n, sub) => setLayers(n, sub);
  const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
  let layoutKey = '';
  function layoutLayers(ft, pixAt1m) {
    const key = layers + ':' + ft[0] + ':' + ft[1] + ':' + patchR.toFixed(3);
    if (key === layoutKey) return;
    layoutKey = key;
    for (let i = 0; i < layers; i++) {
      const l = (layers - i) / layers;                              // layer height (fraction of GRASS_H)
      const sMax = Math.min(1, Math.max(0, 1 - l / 1.08));          // fade must stay >= l / (tallest clump)
      const x = 0.5 - Math.sin(Math.asin(1 - 2 * sMax) / 3);        // inverse smoothstep
      // tpp grows at least as fast as the face-on value d * pixAt1m / TEXEL, so this radius is safe
      const r = Math.min(patchR, 1.05 * (ft[0] + x * (ft[1] - ft[0])) * TEXEL / pixAt1m);
      grass.setMatrixAt(i, _m4.compose(_p.set(0, GRASS_H * l, 0), _q, _s.set(2 * r, 1, 2 * r)));
    }
    grass.instanceMatrix.needsUpdate = true;
  }
  function syncGrass() {
    grass.visible = grassOn && layers > 0;
    U.uFloorLift.value = FLOOR_LIFT[grass.visible ? 0 : 1];
  }

  const _v = new THREE.Vector3();
  function update(camera) {
    if (!grassOn || !layers) return;
    // the shells end where blades would be smaller than about a pixel even when seen face-on
    const hPx = renderer.getDrawingBufferSize(_v).y || 1080;
    const pixAt1m = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / hPx;
    const ft = (typeof window !== 'undefined' && window.__fadeTpp) || FADE_TPP;   // dev: live-tune the reach
    U.uFade.value.x = ft[0]; U.uFade.value.y = ft[1];
    patchR = Math.min(ft[2] || 24, ft[1] * TEXEL / pixAt1m);
    U.uFade.value.z = patchR * 0.8;
    U.uFade.value.w = patchR * 0.97;
    grass.position.set(camera.position.x, 0, camera.position.z);
    layoutLayers(ft, pixAt1m);
    // no grass when the camera is far above the pitch (aerial views): nothing would be big enough
    grass.visible = grassOn && layers > 0 && camera.position.y < patchR;
  }

  // [shell layers, virtual sub-layers per shell]
  const LAYERS = { low: [0, 0], medium: [6, 1], high: [8, 1], ultra: [10, 2] };
  function setQuality(name) {
    const [n, sub] = LAYERS[name] || LAYERS.high;
    setLayers(n, sub);
    const aniso = name === 'low' ? Math.min(4, maxAniso) : maxAniso;
    if (blade.anisotropy !== aniso) { blade.anisotropy = aniso; blade.needsUpdate = true; }
  }
  function setGrass(on) { grassOn = !!on; syncGrass(); }

  return {
    floor, grass, update, setQuality, setGrass,
    dispose() { blade.dispose(); tfield.dispose(); plane.dispose(); floorMat.dispose(); grassMat.dispose(); },
  };
}
