// Goals: the goal structure is modelled in Blender after the DFH Stadium goal (tools/blender/
// arena_assets.py -> arenaAssets.js): a gunmetal rounded-rectangle ring with team LED lines, a back
// ring and top rails, wings sloping down the back wall, lanterns on the top corners and slatted grate
// walls with team light strips. Here: that model placed at both ends, plus the ramp end caps (exact
// SDF surfaces from arenaMesh) and the team-lit goal floors.
import * as THREE from 'three';
import { ARENA_PARAMS } from '../../sim/arena.js';
import { TEAM_COLORS } from '../../contracts.js';
import { makeGoalFloorTexture } from './textures.js';
import { setColor, setEmis, vertexEmissive, merge, scaleUV } from './matUtil.js';
import { decodeMesh } from '../meshpack.js';
import { GOAL_META, GOAL_B64 } from './arenaAssets.js';

const { Y, GW, GH, GD } = ARENA_PARAMS;
const S = 0.01;

// keep only position/normal/uv (+ index) so differently-built parts can be merged
function clean(g) {
  const out = new THREE.BufferGeometry();
  if (!g.attributes.normal) g.computeVertexNormals();
  out.setAttribute('position', g.attributes.position.clone());
  out.setAttribute('normal', g.attributes.normal.clone());
  out.setAttribute('uv', g.attributes.uv ? g.attributes.uv.clone() : new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  if (g.index) out.setIndex(g.index.clone());
  return out;
}

export function createGoals(ctx) {
  const renderer = ctx.renderer;
  const group = new THREE.Group();
  group.name = 'goals';
  const disposables = [];
  const track = (o) => { disposables.push(o); return o; };

  // --- modelled goal structure, one per end (the model's +y runs into the goal: the blue goal uses
  // it as decoded, the orange one turned round)
  const geo = decodeMesh(GOAL_META, GOAL_B64, { scale: S });
  for (const g of Object.values(geo)) track(g);
  const shared = {
    metal: track(new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.5, roughness: 0.35, name: 'goal.metal' })),
    dark: track(new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.35, roughness: 0.55, name: 'goal.dark' })),
    light: track(new THREE.MeshBasicMaterial({ vertexColors: true, name: 'goal.light' })),
  };
  for (const team of [0, 1]) {
    const tc = TEAM_COLORS[team];
    const mats = {
      ...shared,
      // orange reads much brighter than blue at equal intensity: balance the two
      glow: track(new THREE.MeshBasicMaterial({ vertexColors: true, color: new THREE.Color(tc.glow).multiplyScalar((team ? 2.6 : 4.0) * (ctx.lighting?.emissive ?? 1)), name: 'goal.glow' + team })),
    };
    const model = new THREE.Group();
    model.name = 'goalModel' + team;
    for (const [slot, g] of Object.entries(geo)) {
      const m = new THREE.Mesh(g, mats[slot] || shared.dark);
      m.castShadow = slot !== 'glow' && slot !== 'light';
      m.receiveShadow = slot !== 'glow' && slot !== 'light';
      model.add(m);
    }
    if (team === 1) model.rotation.y = Math.PI;
    model.position.z = (team ? 1 : -1) * Y * S;
    group.add(model);
  }
  return {
    object3d: group,
    dispose() { for (const d of disposables) d.dispose && d.dispose(); },
  };
}
