// Photo surface detail for the baked stadium (and anything else lit by a lightmap or baked colour):
// tiling ambientCG textures (env/sceneryTextures.js, tools/assets/pack_textures.py) layered on top
// of the baked vertex colours and lightmap. The detail texture is high-passed (0.5 = no change), so
// the model's colours and the bake keep the look from afar and the photo adds grain, stains, seams,
// corrugations and wear up close.
//
// detailTexture(name) -> THREE.Texture (shared, RepeatWrapping, mipmapped)
// DETAIL_GLSL: GLSL for a fragment shader. Needs a world-position varying passed in as `p` and the
//   geometric world normal `n`. detailSample(tex, p, n, tile, mode) returns
//   vec4(albedo factor, perturbed world normal) with modes 0 = triplanar, 1 = radial (roof sheeting:
//   corrugations run towards the middle of the bowl).
import * as THREE from 'three';
import { DETAIL_TEX } from './sceneryTextures.js';

const cache = new Map();
export function detailTexture(name, anisotropy = 8) {
  if (cache.has(name)) return cache.get(name);
  const d = DETAIL_TEX[name];
  if (!d) return null;
  const t = new THREE.TextureLoader().load('data:image/webp;base64,' + d.webp);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.NoColorSpace;
  t.anisotropy = anisotropy;
  t.userData.tile = d.tile;
  cache.set(name, t);
  return t;
}
export function detailTile(name) { return DETAIL_TEX[name]?.tile ?? 1; }

export const DETAIL_GLSL = /* glsl */`
vec3 detN(vec4 t) { vec2 xy = t.gb * 2.0 - 1.0; return vec3(xy, sqrt(max(1.0 - dot(xy, xy), 0.0))); }
// x: albedo factor (1 = unchanged), yzw: world-space normal perturbation (add to n, normalise)
vec4 detailSample(sampler2D tex, vec3 p, vec3 n, float tile, int mode) {
  vec3 an = abs(n);
  if (mode == 1 && an.y > 0.5) {
    // roof sheeting: u across the corrugations (round the bowl), v along them (towards the middle)
    float r = length(p.xz);
    vec2 uv = vec2(atan(p.z, p.x) * 60.0, r) / tile;
    vec4 t = texture2D(tex, uv);
    vec3 tn = detN(t);
    vec3 tu = normalize(vec3(-p.z, 0.0, p.x)), tv = normalize(vec3(p.x, 0.0, p.z));
    return vec4(t.r * 2.0, tu * tn.x + tv * tn.y);
  }
  vec3 w = pow(an, vec3(4.0)); w /= (w.x + w.y + w.z);
  vec4 tx = texture2D(tex, p.zy / tile), ty = texture2D(tex, p.xz / tile), tz = texture2D(tex, p.xy / tile);
  float a = (tx.r * w.x + ty.r * w.y + tz.r * w.z) * 2.0;
  vec3 nx = detN(tx), ny = detN(ty), nz = detN(tz);
  vec3 pert = w.x * vec3(0.0, nx.y, nx.x) + w.y * vec3(ny.x, 0.0, ny.y) + w.z * vec3(nz.x, nz.y, 0.0);
  return vec4(a, pert);
}`;
