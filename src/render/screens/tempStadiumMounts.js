// =============================================================================================
// TEMPORARY: screen mounts for TODAY's stadium (render/env/stadium.js + the arena shell), only until
// the new arena lands with its own `screenMounts` (docs/arena-screens-contract.md §4). Whichever
// branch merges second deletes this file and its two lines in environment.js and passes the arena's
// real mounts to createScreens instead.
//
// Also builds stand-in housings (dark backing plates and frames), because today's stands have none:
// in the new arena the map models them.
// =============================================================================================
import * as THREE from 'three';

const S = 0.01;
// today's stand bowl (env/stadium.js BOWL): rounded rectangle, sim uu
const BOWL = { A: 4800, B: 6550, R: 2600 };

// one flat mount per straight, `segs` flat chords per rounded corner (planes must be flat)
function ringMounts(prefix, offset, yLo, yHi, inset, segs) {
  const out = [];
  const { A, B, R } = BOWL;
  const r = (R + offset) * S, cx = (A - R) * S, cz = (B - R) * S;
  const h = yHi - yLo, yc = (yLo + yHi) / 2;
  const add = (id, p0, p1) => {
    // p0 -> p1 runs left to right as seen from the pitch
    const dx = p1[0] - p0[0], dz = p1[1] - p0[1];
    const len = Math.hypot(dx, dz);
    const nx = -dz / len, nz = dx / len;                 // inward normal (towards the pitch)
    out.push({
      id, kind: 'ribbon', width: len - 0.02, height: h,
      center: [(p0[0] + p1[0]) / 2 + nx * inset, yc, (p0[1] + p1[1]) / 2 + nz * inset],
      normal: [nx, 0, nz], up: [0, 1, 0],
    });
  };
  const corners = [[cx, cz, 0], [-cx, cz, 1], [-cx, -cz, 2], [cx, -cz, 3]];
  const pts = [];
  for (const [ox, oz, k] of corners) {
    const a0 = k * Math.PI / 2;
    for (let i = 0; i <= segs; i++) {
      const a = a0 + (i / segs) * Math.PI / 2;
      pts.push([ox + r * Math.cos(a), oz + r * Math.sin(a), i === 0 ? 'cs' : i === segs ? 'ce' : 'c']);
    }
  }
  // increasing angle (x towards z) runs left -> right for a viewer inside the bowl
  for (let i = 0; i < pts.length; i++) {
    const p0 = pts[i], p1 = pts[(i + 1) % pts.length];
    if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) < 1e-6) continue;
    const straight = p0[2] === 'ce' && p1[2] === 'cs';
    add(`${prefix}_${straight ? 's' : 'c'}${String(i).padStart(2, '0')}`, p0, p1);
  }
  return out;
}

export function tempStadiumMounts() {
  const m = [];
  // jumbos above each end, standing on the mid-tier wall in front of the upper tier, facing down
  // the pitch; towers flanking them
  for (const s of [-1, 1]) {
    const z = s * 87.55;
    m.push({ id: s < 0 ? 'blue_end' : 'orange_end', kind: 'jumbo', center: [0, 26.7, z], normal: [0, 0, -s], up: [0, 1, 0], width: 20, height: 11.25 });
    for (const x of [-12.8, 12.8]) m.push({ id: `${s < 0 ? 'blue' : 'orange'}_tower_${x < 0 ? 'l' : 'r'}`, kind: 'tower', center: [x, 25.5, z], normal: [0, 0, -s], up: [0, 1, 0], width: 2.4, height: 9 });
  }
  // ribbons: lower-tier fascia (1.2 m) and the mid-tier band (1.5 m), in front of the old ribbon
  m.push(...ringMounts('fascia', 0, 5.8, 7.0, 0.1, 6));
  m.push(...ringMounts('midtier', 2250, 21.95, 23.45, 0.1, 8));
  // pitch-side boards on the lower walls' ad band (4.6-6.1 m), 8 m x 1.2 m
  const yb = 5.38;
  for (const sx of [-1, 1]) {
    for (let k = 0; k < 8; k++) {
      const z = -32.9 + k * 9.4;
      m.push({ id: `board_${sx < 0 ? 'w' : 'e'}${k}`, kind: 'board', center: [sx * 40.96, yb, z], normal: [-sx, 0, 0], up: [0, 1, 0], width: 8, height: 1.2 });
    }
  }
  for (const sz of [-1, 1]) {
    for (const x of [-23, -14, 14, 23]) {
      m.push({ id: `board_${sz < 0 ? 'b' : 'o'}${x}`, kind: 'board', center: [x, yb, sz * 51.2], normal: [0, 0, -sz], up: [0, 1, 0], width: 8, height: 1.2 });
    }
  }
  return m;
}

// Stand-in housings: a dark plate behind every ribbon covering today's printed fascia band, and a
// box frame behind jumbos and towers. One merged mesh.
export function tempStadiumHousings() {
  const mounts = tempStadiumMounts();
  const geos = [];
  const tmp = new THREE.Object3D();
  for (const mt of mounts) {
    if (mt.kind === 'board') continue;                       // the wall's own ad band frames them
    const n = new THREE.Vector3(...mt.normal);
    let w = mt.width + 0.02, h = mt.height, d = 0.04;
    if (mt.kind === 'ribbon') h = mt.id.startsWith('fascia') ? 2.5 : 3.1;
    else { w += 0.5; h += 0.5; d = 1.2; }
    const back = d / 2 + 0.003;                              // front face just behind the mount plane
    const g = new THREE.BoxGeometry(w, h, d);
    tmp.position.set(...mt.center).addScaledVector(n, -back);
    if (mt.kind === 'ribbon') tmp.position.y = mt.id.startsWith('fascia') ? 6.4 : 22.7;
    tmp.lookAt(tmp.position.clone().add(n));
    tmp.updateMatrix();
    g.applyMatrix4(tmp.matrix);
    geos.push(g);
  }
  // merge (positions + normals only)
  let nv = 0, ni = 0;
  for (const g of geos) { nv += g.attributes.position.count; ni += g.index.count; }
  const pos = new Float32Array(nv * 3), nrm = new Float32Array(nv * 3), idx = new Uint32Array(ni);
  let vo = 0, io = 0;
  for (const g of geos) {
    pos.set(g.attributes.position.array, vo * 3); nrm.set(g.attributes.normal.array, vo * 3);
    for (let i = 0; i < g.index.count; i++) idx[io + i] = g.index.array[i] + vo;
    vo += g.attributes.position.count; io += g.index.count;
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  const mat = new THREE.MeshStandardMaterial({ color: 0x15171c, roughness: 0.55, metalness: 0.4 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'screens.tempHousings';
  mesh.receiveShadow = true;
  return mesh;
}
