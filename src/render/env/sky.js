// Procedural sky dome driven by the arena's lighting preset (render/lighting/presets.js `sky`):
// zenith/horizon gradient, glow and disc around the sun (or moon), drifting cumulus, stars and city
// light pollution for night skies. (The land and city round the stadium are env/scenery.js.)
import * as THREE from 'three';
import { rng } from './textures.js';

const SKY_VERT = /* glsl */`
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww; // at the far plane
}`;

const SKY_FRAG = /* glsl */`
uniform vec3 uSunDir;
uniform float uTime;
uniform float uCloudDetail;
uniform vec3 uZenith, uMid, uHorizon, uBelow, uGlow, uCloudLit, uCloudShade, uCityGlow;
uniform float uGlowSize, uGlowStrength, uDisc, uDiscSize, uCloudCover, uCloudSpeed, uStars, uCityGlowStrength;
varying vec3 vDir;

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float hash3(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 6; i++) {
    if (float(i) >= uCloudDetail) break;
    v += a * noise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5;
  }
  return v;
}

void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  vec3 col = h > 0.0
    ? mix(mix(uHorizon, uMid, smoothstep(0.0, 0.22, h)), uZenith, smoothstep(0.18, 0.85, h))
    : mix(uHorizon, uBelow, smoothstep(0.0, -0.15, h));
  // light pollution / afterglow hugging the horizon
  col += uCityGlow * uCityGlowStrength * exp(-max(h, 0.0) * 10.0) * smoothstep(-0.08, 0.0, h);
  float sd = max(dot(d, uSunDir), 0.0);
  col += uGlow * uGlowStrength * (pow(sd, uGlowSize) + pow(sd, uGlowSize * 8.0) * 1.3) * (0.6 + 0.4 * (1.0 - abs(h)));
  // stars (night): one candidate per small cell of the sky sphere
  if (uStars > 0.0 && h > 0.02) {
    vec3 sp = d * 260.0;
    vec3 cell = floor(sp);
    float r = hash3(cell);
    vec3 off = vec3(hash3(cell + 7.1), hash3(cell + 3.7), hash3(cell + 1.3)) * 0.6 + 0.2;
    float dist = length(fract(sp) - off);
    float star = step(1.0 - 0.06 * uStars, r) * smoothstep(0.32, 0.0, dist);
    star *= 0.4 + 1.6 * hash3(cell + 9.9);
    col += vec3(0.85, 0.9, 1.0) * star * smoothstep(0.02, 0.3, h);
  }
  // clouds (planar projection)
  if (h > 0.0 && uCloudCover > 0.0) {
    vec2 uv = d.xz / (h + 0.12) * 1.6 + vec2(uTime * 0.004, uTime * 0.0015) * uCloudSpeed;
    float n = fbm(uv);
    float thr = 0.78 - 0.66 * uCloudCover;
    float cov = smoothstep(thr, thr + 0.28, n);
    float thick = smoothstep(thr, thr + 0.45, n);
    float lit = clamp(0.55 + 0.45 * (fbm(uv + uSunDir.xz * 0.06) - n) * 6.0, 0.0, 1.0);
    vec3 cc = mix(uCloudShade, uCloudLit, lit) + uGlow * pow(sd, 8.0) * 0.6 * uGlowStrength;
    float fade = smoothstep(0.02, 0.25, h);
    col = mix(col, cc, cov * fade * (0.55 + 0.45 * thick));
  }
  // sun / moon disc
  col += mix(uGlow, vec3(1.0), 0.6) * smoothstep(uDiscSize, uDiscSize + (1.0 - uDiscSize) * 0.6, sd) * uDisc;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// preset: the full lighting preset; sunDir: three-space unit vector to the disc/glow
export function createSky(preset, sunDir, radius = 1800) {
  const s = preset.sky;
  const C = (hex) => new THREE.Color(hex);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: sunDir.clone() }, uTime: { value: 0 }, uCloudDetail: { value: 6 },
      uZenith: { value: C(s.zenith) }, uMid: { value: C(s.mid) }, uHorizon: { value: C(s.horizon) }, uBelow: { value: C(s.below) },
      uGlow: { value: C(s.glow) }, uGlowSize: { value: s.glowSize }, uGlowStrength: { value: s.glowStrength },
      uDisc: { value: s.disc }, uDiscSize: { value: s.discSize },
      uCloudCover: { value: s.clouds?.cover ?? 0 }, uCloudLit: { value: C(s.clouds?.lit ?? 0xffffff) }, uCloudShade: { value: C(s.clouds?.shade ?? 0x888888) },
      uCloudSpeed: { value: s.clouds?.speed ?? 1 },
      uStars: { value: s.stars || 0 }, uCityGlow: { value: C(s.cityGlow ?? 0) }, uCityGlowStrength: { value: s.cityGlowStrength || 0 },
    },
    vertexShader: SKY_VERT, fragmentShader: SKY_FRAG,
    side: THREE.BackSide, depthWrite: false, depthTest: true, fog: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 48, 24), mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 100; // after the other opaques: early-z skips covered pixels
  mesh.name = 'sky';
  return mesh;
}

