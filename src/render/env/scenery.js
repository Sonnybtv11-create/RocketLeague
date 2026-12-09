// What the game cameras can see outside the stadium (tools/blender/scenery_build.py ->
// sceneryMesh.js keeps only that): a downtown of modelled towers to the east whose tops show over the
// roof, with photo facades (ambientCG, sceneryTextures.js) whose glass reflects the sky, and the tall
// cypresses round the plaza whose tops show between the stands and the roof (env/trees.js).
//
// createScenery(ctx, preset) -> { object3d, update(dt), dispose() }
//
// Lighting is real time (the preset's sun, sky and fills, no shadows: it is all far away). The
// arena's own haze is tuned for the stands (gone by ~400 m), so the city has a much longer aerial
// perspective of its own, towards the preset's haze colour.
import * as THREE from 'three';
import { decodeMesh } from '../meshpack.js';
import { SCENERY_META, SCENERY_B64 } from './sceneryMesh.js';
import { FACADE_TEX } from './sceneryTextures.js';
import { createTrees } from './trees.js';

const HAZE_GLSL = /* glsl */`
  uniform vec3 uHaze; uniform vec2 uHazeD;
  varying vec3 vScW;`;
// aerial perspective: starts beyond the stadium, 63% at uHazeD.y further
const HAZE_APPLY = /* glsl */`
  {
    float hd = length(vScW - cameraPosition);
    float hf = 1.0 - exp(-max(hd - uHazeD.x, 0.0) / uHazeD.y);
    hf *= 1.0 - 0.45 * smoothstep(80.0, 500.0, vScW.y);       // thinner higher up
    gl_FragColor.rgb = mix(gl_FragColor.rgb, uHaze, hf);
  }`;

function loadTex(b64, srgb, aniso) {
  const t = new THREE.TextureLoader().load('data:image/webp;base64,' + b64);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = aniso;
  return t;
}

export function createScenery(ctx, preset) {
  const { renderer } = ctx;
  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const group = new THREE.Group();
  group.name = 'scenery';
  const disposables = [];
  const track = (o) => { disposables.push(o); return o; };
  const geo = decodeMesh(SCENERY_META, SCENERY_B64, { scale: 1 });
  for (const g of Object.values(geo)) track(g);

  const haze = {
    uHaze: { value: new THREE.Color(preset.fog?.color ?? 0xb3cde6) },
    uHazeD: { value: new THREE.Vector2(160, 2600) },
  };
  const withHaze = (m, key, extra = (sh) => sh) => {
    m.fog = false;
    const prev = m.onBeforeCompile;
    m.onBeforeCompile = (sh, r) => {
      if (prev) prev(sh, r);
      Object.assign(sh.uniforms, haze);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vScW;')
        .replace('#include <fog_vertex>', '#include <fog_vertex>\nvScW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\n' + HAZE_GLSL)
        .replace('#include <dithering_fragment>', HAZE_APPLY + '\n#include <dithering_fragment>');
      extra(sh);
    };
    m.customProgramCacheKey = () => 'tp-scenery-' + key;
    return track(m);
  };

  // ------------------------------------------------------------ city
  // facades: photo (RGB) + glass mask (A): glass is smooth and reflective, the rest rough render /
  // stone; a little darker at street level (ambient occlusion between the towers)
  const facadeMat = (i) => {
    const f = FACADE_TEX[i];
    const map = track(loadTex(f.webp, true, aniso));
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    const m = new THREE.MeshStandardMaterial({ map, roughness: 0.8, metalness: 0.0, envMapIntensity: 1.0 });
    return withHaze(m, 'facade', (sh) => {
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <map_fragment>', `
          vec4 facTex = texture2D(map, vMapUv);
          diffuseColor.rgb *= facTex.rgb;
          float glassM = facTex.a;
          diffuseColor.rgb *= mix(0.55, 1.0, smoothstep(0.0, 18.0, vScW.y));`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
          roughnessFactor = mix(0.85, 0.12, glassM);`)
        .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
          metalnessFactor = mix(0.0, 0.85, glassM);`);
    });
  };
  const roofMat = (col) => withHaze(new THREE.MeshStandardMaterial({ color: col, roughness: 0.85 }), 'roof', (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      diffuseColor.rgb *= mix(0.6, 1.0, smoothstep(0.0, 18.0, vScW.y));`);
  });
  const mats = {
    facade0: facadeMat(0), facade1: facadeMat(1), facade2: facadeMat(2), facade3: facadeMat(3), glass: facadeMat(4),
    roof: roofMat(0x9a9ea3), roof_top: roofMat(0x5f6266),
  };
  for (const [slot, g] of Object.entries(geo)) {
    const m = new THREE.Mesh(g, mats[slot] || mats.roof);
    m.name = 'scenery.' + slot;
    group.add(m);
  }
  for (const m of group.children) { m.castShadow = false; m.receiveShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); }

  // ------------------------------------------------------------ trees (impostors, env/trees.js)
  const trees = createTrees(ctx, preset, haze);
  group.add(trees.object3d);

  return {
    object3d: group,
    update(dt) { trees.update(dt); },
    dispose() { trees.dispose(); for (const d of disposables) d.dispose && d.dispose(); },
  };
}
