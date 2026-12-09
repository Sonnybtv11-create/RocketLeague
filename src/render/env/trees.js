// The trees round the stadium: impostors of full 3D models (tools/blender/tree_impostors.py ->
// treeImpostors.js: the Italian cypress), placed by tools/blender/scenery_build.py (sceneryMesh.js
// TREES: the cypresses round the plaza whose tops a camera can see between the stands and the roof).
//
// Every tree is one instanced card that turns about its trunk to face the camera and shows the
// rendered view of the model nearest the camera's direction round the tree (8 views, a short
// cross-fade between neighbours). The cell's view-space normals light it with the preset's sun and
// sky (sun-facing sides bright, the far side dim, a little light through the foliage against the
// sun), and the treetops sway in the wind. All trees are one draw call.
//
// createTrees(ctx, preset, haze) -> { object3d, update(dt), dispose() }
import * as THREE from 'three';
import { TREES } from './sceneryMesh.js';
import { TREE_ATLAS, TREE_ALBEDO_WEBP, TREE_NORMAL_WEBP } from './treeImpostors.js';
import { presetDir } from '../lighting/lighting.js';

const VERT = /* glsl */`
uniform vec4 uCell[NSPECIES];      // per species: cell w, cell h (uv), band top (uv from the top), cols
uniform vec4 uFrame[NSPECIES];     // per species: aspect (w / h), top (tree height / frame height), views, -
uniform float uTime;
attribute vec3 iPos;
attribute vec4 iPar;        // species, height, yaw, tint
varying vec2 vUv0, vUv1;
varying float vBlend, vTint;
varying vec3 vRight, vFwd, vW;
#include <common>
#include <logdepthbuf_pars_vertex>
vec2 cellUv(int s, float k, vec2 q) {
  vec4 c = uCell[s];
  float col = mod(k, c.w), row = floor(k / c.w);
  float top = c.z + row * c.y;                       // cell top, from the atlas top
  return vec2((col + q.x) * c.x, 1.0 - (top + c.y) + q.y * c.y);
}
void main() {
  int s = int(iPar.x + 0.5);
  vec4 fr = uFrame[s];
  vec3 toCam = cameraPosition - iPos;
  vec2 tc = normalize(toCam.xz + vec2(1e-5, 0.0));
  vec3 right = vec3(tc.y, 0.0, -tc.x);
  float H = iPar.y / fr.y, W = H * fr.x;
  // wind: the crown sways, more towards the top
  float sway = (sin(uTime * 1.3 + iPos.x * 0.11 + iPos.z * 0.07) + 0.5 * sin(uTime * 2.7 + iPos.z * 0.2)) * 0.012 * iPar.y;
  vec3 p = iPos + right * (position.x * W + sway * position.y * position.y) + vec3(0.0, position.y * H, 0.0);
  // view: camera azimuth round the tree in the model frame (Blender x, y = three x, -z)
  float az = atan(-tc.y, tc.x) - iPar.z;
  float f = fract(az / 6.2831853) * fr.z;
  float k0 = floor(f), k1 = mod(k0 + 1.0, fr.z);
  vBlend = smoothstep(0.3, 0.7, f - k0);
  vec2 q = vec2(position.x + 0.5, position.y);
  vUv0 = cellUv(s, k0, q); vUv1 = cellUv(s, k1, q);
  vTint = iPar.w;
  vRight = right; vFwd = vec3(tc.x, 0.0, tc.y);
  vW = p;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  #include <logdepthbuf_vertex>
}`;

const FRAG = /* glsl */`
uniform sampler2D uAlb, uNrm;
uniform vec3 uSunDir, uSun, uSky, uGround;
uniform vec3 uHaze; uniform vec2 uHazeD;
varying vec2 vUv0, vUv1;
varying float vBlend, vTint;
varying vec3 vRight, vFwd, vW;
#include <common>
#include <logdepthbuf_pars_fragment>
void main() {
  #include <logdepthbuf_fragment>
  vec4 a0 = texture2D(uAlb, vUv0), a1 = texture2D(uAlb, vUv1);
  vec4 alb = mix(a0, a1, vBlend);
  if (alb.a < 0.5) discard;
  vec3 n = mix(texture2D(uNrm, vUv0).rgb, texture2D(uNrm, vUv1).rgb, vBlend) * 2.0 - 1.0;
  vec3 N = normalize(vRight * n.x + vec3(0.0, n.y, 0.0) + vFwd * n.z);
  float ndl = dot(N, uSunDir);
  // the albedo cell was rendered under an even white sky: it already holds the crown's occlusion
  vec3 light = mix(uGround, uSky, N.y * 0.5 + 0.5) + uSun * (max(ndl, 0.0) + 0.22 * max(-ndl, 0.0));
  vec3 col = alb.rgb * light * mix(vec3(0.92, 1.0, 0.9), vec3(1.08, 1.02, 0.86), vTint);
  float hd = length(vW - cameraPosition);
  float hf = 1.0 - exp(-max(hd - uHazeD.x, 0.0) / uHazeD.y);
  gl_FragColor = vec4(mix(col, uHaze, hf), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export function createTrees(ctx, preset, haze) {
  const loader = new THREE.TextureLoader();
  const alb = loader.load('data:image/webp;base64,' + TREE_ALBEDO_WEBP);
  const nrm = loader.load('data:image/webp;base64,' + TREE_NORMAL_WEBP);
  alb.colorSpace = THREE.SRGBColorSpace; nrm.colorSpace = THREE.SRGBColorSpace;   // normals were written through the sRGB curve
  for (const t of [alb, nrm]) { t.anisotropy = 4; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; }

  const A = TREE_ATLAS;
  const cell = A.species.map((s) => new THREE.Vector4(s.cw / A.w, s.ch / A.h, s.y / A.h, s.cols));
  const frame = A.species.map((s) => new THREE.Vector4(s.aspect, s.top, s.views, 0));

  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  const n = TREES.length;
  const ip = new Float32Array(n * 3), ipar = new Float32Array(n * 4);
  TREES.forEach((t, i) => {
    ip.set([t[0], t[1] - 0.3, t[2]], i * 3);                 // sink the base a little into the ground
    const h = Math.sin(i * 12.9898) * 43758.5453;
    ipar.set([t[3], t[4], t[5], h - Math.floor(h)], i * 4);
  });
  geo.setAttribute('iPos', new THREE.InstancedBufferAttribute(ip, 3));
  geo.setAttribute('iPar', new THREE.InstancedBufferAttribute(ipar, 4));
  geo.instanceCount = n;
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2000);

  const L = preset;
  const sunCol = new THREE.Color(L.key.color).multiplyScalar(L.key.intensity / Math.PI);
  const amb = L.ambient || { sky: 0x9fc4ff, ground: 0x47583a, intensity: 0.55 };
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uAlb: { value: alb }, uNrm: { value: nrm }, uCell: { value: cell }, uFrame: { value: frame }, uTime: { value: 0 },
      uSunDir: { value: presetDir(L.key.azimuth, L.key.elevation) }, uSun: { value: sunCol },
      uSky: { value: new THREE.Color(amb.sky).multiplyScalar(amb.intensity * 1.1) },
      uGround: { value: new THREE.Color(amb.ground).multiplyScalar(amb.intensity * 1.1) },
      ...haze,
    },
    defines: { NSPECIES: A.species.length },
    vertexShader: VERT, fragmentShader: FRAG,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'trees';
  mesh.frustumCulled = false;
  return {
    object3d: mesh,
    update(dt) { mat.uniforms.uTime.value += dt; },
    dispose() { geo.dispose(); mat.dispose(); alb.dispose(); nrm.dispose(); },
  };
}
