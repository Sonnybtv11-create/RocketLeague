// LED display surfaces: geometry (one merged mesh per content surface = one draw call for every
// display that shows it) and the LED shader. MANUAL.md §2-3.
//
// Shader, per fragment:
//   * vLed = position on the display in LED units; each LED samples its native content texel
//     (textureGrad with nearest magnification: exact texel up close, trilinear mipmaps when an LED is
//     smaller than a screen pixel, so far displays never shimmer or show moire)
//   * emitter shape: rounded-square dots with dark gaps, anti-aliased with the screen-space LED size;
//     the dot pattern fades out to a flat, energy-equal fill once an LED is under ~3 screen pixels
//   * team-half split, goal sweep and flash are evaluated at each LED's centre, so they step LED by LED
//   * slight viewing-angle falloff, HDR output (bright content feeds the bloom), arena haze
import * as THREE from 'three';

export const MAX_TILE = 1024;  // LEDs per axis per tile (contract §2)

const VERT = /* glsl */`
attribute vec2 aLed;
attribute vec4 aMap;      // x content phase (LEDs), y content row (-1 = per-LED team split), z display height (LEDs), w content scale
attribute vec3 aOrigin;   // world position of LED (0,0)'s outer corner (bottom left as seen from the front)
attribute vec3 aStepU;    // world step per LED along the display's right
attribute vec3 aStepV;    // world step per LED along the display's up
varying vec2 vLed;
varying vec4 vMap;
varying vec3 vOrigin;
varying vec3 vStepU;
varying vec3 vStepV;
varying vec3 vWorld;
varying vec3 vNormalW;
#include <common>
#include <fog_pars_vertex>
void main() {
  vLed = aLed; vMap = aMap; vOrigin = aOrigin; vStepU = aStepU; vStepV = aStepV;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  vNormalW = normalize(cross(aStepU, aStepV));
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const FRAG = /* glsl */`
uniform sampler2D uTex;
uniform vec2 uTexSize;     // surface size in LEDs (W, rows x row height)
uniform float uRowH;       // LEDs per content row (one row per team variant x ad slot)
uniform float uScroll;     // loop kinds: content offset in LEDs (integer)
uniform float uSplit;      // 1: per-LED team-half variant (loop kinds)
uniform vec4 uSweep;       // xy: direction (render x, z) of the goal scored in; z: front angle (rad); w: mix
uniform vec3 uSweepCol;
uniform float uFlash;
uniform float uGain;
uniform vec3 uPanel;       // linear colour of the dark panel face
uniform vec3 uEmitter;     // x: emitter half-size (LED units), y: corner radius, z: emitter area fraction
varying vec2 vLed;
varying vec4 vMap;
varying vec3 vOrigin;
varying vec3 vStepU;
varying vec3 vStepV;
varying vec3 vWorld;
varying vec3 vNormalW;
#include <common>
#include <fog_pars_fragment>
void main() {
  vec2 cell = floor(vLed);
  // this LED's centre in world space: everything below steps LED by LED
  vec3 cw = vOrigin + vStepU * (cell.x + 0.5) + vStepV * (cell.y + 0.5);
  float variant = vMap.y >= 0.0 ? vMap.y : (uSplit > 0.5 ? step(0.0, cw.z) : 0.0);
  float rowH = uRowH;
  vec2 led = vLed / vMap.w;
  vec2 c = vec2(led.x + vMap.x + uScroll, (vMap.z / vMap.w - led.y) + variant * rowH);
  vec3 col = textureGrad(uTex, c / uTexSize, dFdx(led) / uTexSize, dFdy(led) / uTexSize).rgb;

  // goal sweep: team colour racing round the bowl from the goal that was scored in
  if (uSweep.w > 0.0) {
    vec2 p = normalize(cw.xz + vec2(1e-4, 0.0));
    float a = acos(clamp(dot(p, uSweep.xy), -1.0, 1.0));
    float d = uSweep.z - a;
    float inside = step(0.0, d);
    float edge = inside * (1.0 - smoothstep(0.0, 0.3, d));
    col = mix(col, uSweepCol, uSweep.w * inside);
    col += uSweep.w * edge * vec3(1.0, 0.96, 0.9);
  }
  col = mix(col, vec3(1.0), clamp(uFlash, 0.0, 1.0));

  // emitter dots: LED size on screen (LEDs per pixel) decides dots vs. flat fill
  vec2 fw2 = fwidth(vLed);
  float fw = max(fw2.x, fw2.y);
  vec2 f = vLed - cell - 0.5;
  vec2 q = abs(f) - vec2(uEmitter.x - uEmitter.y);
  float sd = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - uEmitter.y;
  float aa = 0.6 * fw + 1e-4;
  float dotM = 1.0 - smoothstep(-aa, aa, sd);
  float far = smoothstep(0.2, 0.45, fw);
  float lit = mix(dotM / uEmitter.z, 1.0, far);          // same average energy near and far
  float lens = mix(dotM, uEmitter.z, far);               // share of the pixel that is LED lens

  // LED modules: wide but limited viewing angle
  float ndv = abs(dot(vNormalW, normalize(cameraPosition - vWorld)));
  float view = mix(0.45, 1.0, sqrt(ndv));

  vec3 rgb = uPanel * (1.0 + lens) + col * (lit * uGain * view);
  gl_FragColor = vec4(rgb, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

export function createLedMaterial({ texture, texW, texH, rowH = texH / 2, emitter }) {
  const m = new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
      uTex: { value: null },
      uTexSize: { value: new THREE.Vector2(texW, texH) },
      uRowH: { value: rowH },
      uScroll: { value: 0 },
      uSplit: { value: 0 },
      uSweep: { value: new THREE.Vector4(0, 1, 0, 0) },
      uSweepCol: { value: new THREE.Color() },
      uFlash: { value: 0 },
      uGain: { value: 1 },
      uPanel: { value: new THREE.Color(0.004, 0.0045, 0.006) },
      uEmitter: { value: new THREE.Vector3(...emitter) },
    }]),
    vertexShader: VERT,
    fragmentShader: FRAG,
    fog: true,
    side: THREE.FrontSide,
    // The quad sits 1 cm in front of its mount; far across the arena that is below the depth
    // buffer's precision (~1 cm at 125 m with near = 0.1 m), so whatever the map put on the mount
    // would show through in a z-fighting hatch. Bias the display towards the camera instead.
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8,
  });
  m.uniforms.uTex.value = texture;
  m.name = 'screens.led';
  return m;
}

// emitter look per kind: [half size, corner radius, area fraction] in LED units. Fraction is the
// exact area of the rounded square, so near and far brightness match.
export function emitterShape(fill = 0.62, round = 0.5) {
  const h = Math.sqrt(fill) / 2;            // half size of the square before rounding
  const r = h * round;
  const area = (2 * h) * (2 * h) - (4 - Math.PI) * r * r;
  return [h, r, area];
}

// Basis of a mount (contract §1): n out of the display, up, right = up x n.
export function mountBasis(mt) {
  const n = new THREE.Vector3(...mt.normal).normalize();
  const up = new THREE.Vector3(...mt.up);
  up.addScaledVector(n, -up.dot(n)).normalize();
  const right = new THREE.Vector3().crossVectors(up, n).normalize();
  return { n, up, right };
}

// One merged geometry for a list of displays sharing a surface.
//   displays: [{ mount, W, H (LEDs), phase, variant, scale }]
export function buildDisplayGeometry(displays) {
  const pos = [], led = [], map = [], org = [], su = [], sv = [], idx = [];
  const O = new THREE.Vector3(), U = new THREE.Vector3(), V = new THREE.Vector3(), P = new THREE.Vector3();
  for (const d of displays) {
    const { n, up, right } = mountBasis(d.mount);
    const w = d.mount.width, h = d.mount.height;
    // 1 cm in front of the mount plane (contract §1)
    O.fromArray(d.mount.center).addScaledVector(n, 0.01).addScaledVector(right, -w / 2).addScaledVector(up, -h / 2);
    U.copy(right).multiplyScalar(w / d.W);
    V.copy(up).multiplyScalar(h / d.H);
    // tiles of at most MAX_TILE LEDs per axis, rendering as one seamless display
    for (let y0 = 0; y0 < d.H; y0 += MAX_TILE) {
      const y1 = Math.min(d.H, y0 + MAX_TILE);
      for (let x0 = 0; x0 < d.W; x0 += MAX_TILE) {
        const x1 = Math.min(d.W, x0 + MAX_TILE);
        const base = pos.length / 3;
        for (const [lx, ly] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
          P.copy(O).addScaledVector(U, lx).addScaledVector(V, ly);
          pos.push(P.x, P.y, P.z);
          led.push(lx, ly);
          map.push(d.phase, d.row, d.H, d.scale);
          org.push(O.x, O.y, O.z); su.push(U.x, U.y, U.z); sv.push(V.x, V.y, V.z);
        }
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aLed', new THREE.Float32BufferAttribute(led, 2));
  g.setAttribute('aMap', new THREE.Float32BufferAttribute(map, 4));
  g.setAttribute('aOrigin', new THREE.Float32BufferAttribute(org, 3));
  g.setAttribute('aStepU', new THREE.Float32BufferAttribute(su, 3));
  g.setAttribute('aStepV', new THREE.Float32BufferAttribute(sv, 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}
