// Rocket League's Soccar arena as a triangle soup (Unreal units, Z up), assembled from the game's
// own collision mesh pieces exactly the way RLUtilities' Field::initialize_soccar() does it
// (src/simulation/field.cc, GPL-3.0): the corner piece mirrored into all four corners, the goal piece
// translated to y = -5120 and mirrored in y for the other end, the lower and upper side ramps
// mirrored in x, plus four planes: floor (z = 0), ceiling (z = 2048) and the two side walls
// (x = ±4096). Every triangle's normal (cross(p1 - p0, p2 - p0)) points into the field.
//
// One addition: RLUtilities makes the floor a finite quad that ends at the goal line (|y| = 5120),
// and the goal piece has no floor for its first ~230 uu (y 5128..5355), so RLUtilities' field has a
// hole in each goal's floor. In the game (and in RocketSim, which loads the same pieces) the floor is
// an infinite plane. Here a floor patch fills just that hole (|x| < 893, 5120 < |y| < 5360); the
// floor is not extended anywhere else, because under the back walls it would be a false surface
// inside solid wall.
//
// soccarTriangles() -> Float64Array, 9 numbers (p0, p1, p2) per triangle, in the same order as
// RLUtilities. Used by the collision SDF (sim/arena.js), the render shell and the Blender build.
import { SOCCAR_PIECES } from './soccarMesh.js';

function b64bytes(s) {
  const bin = atob(s);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u.buffer;
}

function piece(name) {
  const p = SOCCAR_PIECES[name];
  return { v: Array.from(new Float32Array(b64bytes(p.v))), ids: Array.from(new Uint16Array(b64bytes(p.i))) };
}

// mesh::transform(A) for a diagonal A: scale the vertices; a mirror (det < 0) swaps ids 0 and 1 of
// every triangle so the winding (and the normal) stays pointing into the field
function transform(m, sx, sy, sz) {
  const v = m.v.slice();
  for (let i = 0; i < v.length; i += 3) { v[i] *= sx; v[i + 1] *= sy; v[i + 2] *= sz; }
  let ids = m.ids;
  if (sx * sy * sz < 0) {
    ids = m.ids.slice();
    for (let i = 0; i < ids.length; i += 3) { ids[i] = m.ids[i + 1]; ids[i + 1] = m.ids[i]; }
  }
  return { v, ids };
}
function translate(m, tx, ty, tz) {
  const v = m.v.slice();
  for (let i = 0; i < v.length; i += 3) { v[i] += tx; v[i + 1] += ty; v[i + 2] += tz; }
  return { v, ids: m.ids };
}
// quad(p, e1, e2): vertices p+e1+e2, p-e1+e2, p-e1-e2, p+e1-e2; triangles (0,1,3), (1,2,3)
function quad(p, e1, e2) {
  const v = [];
  for (const [a, b] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) for (let k = 0; k < 3; k++) v.push(p[k] + a * e1[k] + b * e2[k]);
  return { v, ids: [0, 1, 3, 1, 2, 3] };
}

export const SOCCAR_CEILING = 2048;
const GOAL_FLOOR = { hx: 893, y0: 5120, y1: 5360 };

let cached = null;
export function soccarPieces() {
  if (cached) return cached;
  const corner = piece('corner'), goal = piece('goal'), ramps0 = piece('ramps_0'), ramps1 = piece('ramps_1');
  const goalB = translate(goal, 0, -5120, 0);
  cached = [
    ['corner', corner], ['corner', transform(corner, -1, 1, 1)], ['corner', transform(corner, 1, -1, 1)], ['corner', transform(corner, -1, -1, 1)],
    ['goal', goalB], ['goal', transform(goalB, 1, -1, 1)],
    ['ramps_0', ramps0], ['ramps_0', transform(ramps0, -1, 1, 1)],
    ['ramps_1', ramps1], ['ramps_1', transform(ramps1, -1, 1, 1)],
    ['floor', quad([0, 0, 0], [4096, 0, 0], [0, 5120, 0])],
    ['ceiling', quad([0, 0, SOCCAR_CEILING], [-4096, 0, 0], [0, 5120, 0])],
    ['side_wall', quad([4096, 0, 1024], [0, -5120, 0], [0, 0, 1024])],
    ['side_wall', quad([-4096, 0, 1024], [0, 5120, 0], [0, 0, 1024])],
    ...[-1, 1].map((s) => ['goal_floor', quad([0, s * (GOAL_FLOOR.y0 + GOAL_FLOOR.y1) / 2, 0], [GOAL_FLOOR.hx, 0, 0], [0, (GOAL_FLOOR.y1 - GOAL_FLOOR.y0) / 2, 0])]),
  ].map(([name, m]) => ({ name, v: m.v, ids: m.ids }));
  return cached;
}

export function soccarTriangles() {
  const pieces = soccarPieces();
  let n = 0;
  for (const p of pieces) n += p.ids.length / 3;
  const out = new Float64Array(n * 9);
  let o = 0;
  for (const p of pieces) {
    for (let t = 0; t < p.ids.length; t++) {
      const id = p.ids[t] * 3;
      out[o++] = p.v[id]; out[o++] = p.v[id + 1]; out[o++] = p.v[id + 2];
    }
  }
  return out;
}
