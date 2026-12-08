// Arena collision (Unreal Units, Z up): the signed distance to Rocket League's real Soccar collision
// mesh. sdf(x,y,z) > 0 in free space, = distance to the nearest solid surface.
//
// The mesh is the game's own (RLUtilities' Soccar pieces, assembled in sim/soccarField.js); its
// distance field is baked into a grid when first used (sim/arenaGrid.js). So the goals have their
// real curved sides and roof (a car can drive up a goal wall and round onto its ceiling), and the
// corners, ramps and ceiling fillets have their real profiles. The render shell is built from the
// same triangles, so visuals and collision agree.
import { ARENA } from '../contracts.js';
import { gridSDF, gridNormal, arenaGrid } from './arenaGrid.js';

// Legacy analytic shape constants, still used by parts of the renderer (pitch texture layout).
const X = ARENA.EXTENT_X, Y = ARENA.EXTENT_Y, H = ARENA.HEIGHT, C = ARENA.CORNER_CATHETUS;
const RF = ARENA.FLOOR_FILLET, RCG = ARENA.CEIL_FILLET, RC = ARENA.CORNER_ROUND;
const GW = ARENA.GOAL_HALF_WIDTH, GH = ARENA.GOAL_HEIGHT, GD = ARENA.GOAL_DEPTH_Y;
const SQ2 = Math.SQRT2;
const DIAG = X + Y - C; // corner plane: |x| + |y| = DIAG

export const arenaSDF = gridSDF;
export function arenaNormal(x, y, z, out) { return gridNormal(x, y, z, out); }
export { arenaGrid };

// Ray vs arena: sphere tracing. Returns hit distance t (or -1) and fills normal.
export function arenaRaycast(ox, oy, oz, dx, dy, dz, maxLen, outNormal) {
  let t = 0;
  let d = arenaSDF(ox, oy, oz);
  if (d <= 0) {
    // started inside solid: treat as immediate hit
    if (outNormal) arenaNormal(ox, oy, oz, outNormal);
    return 0;
  }
  let converged = false;
  for (let i = 0; i < 96; i++) {
    if (d < 0.02) { converged = true; break; }
    const prevT = t;
    t += Math.max(d * 0.95, 0.05);
    if (t > maxLen) return -1;
    d = arenaSDF(ox + dx * t, oy + dy * t, oz + dz * t);
    if (d < 0) {
      // overshoot: bisect between the previous free point and here
      let lo = prevT, hi = t;
      for (let k = 0; k < 18; k++) {
        const mid = (lo + hi) * 0.5;
        if (arenaSDF(ox + dx * mid, oy + dy * mid, oz + dz * mid) > 0) lo = mid; else hi = mid;
      }
      t = hi;
      converged = true;
      break;
    }
  }
  if (!converged || t > maxLen) return -1;
  if (outNormal) arenaNormal(ox + dx * t, oy + dy * t, oz + dz * t, outNormal);
  return t;
}

// ---- Helpers for building a matching render mesh -----------------------------
// The wall surface is the set of points at horizontal inside-distance u from the
// footprint where profileDist(u, z) == 0. arenaProfile() returns that (u, z)
// curve from the floor up to the ceiling; arenaRing(u) returns the closed 2D
// ring (counter-clockwise, first point at +X axis) of points with footprint
// inside distance exactly u (ignoring the goal hole).
export function arenaProfile(stepsPerArc = 12) {
  const pts = [];
  // floor fillet: centre (RF, RF), from (RF,0) to (0,RF)
  for (let i = 0; i <= stepsPerArc; i++) {
    const a = -Math.PI / 2 - (i / stepsPerArc) * (Math.PI / 2);
    pts.push({ u: RF + RF * Math.cos(a), z: RF + RF * Math.sin(a) });
  }
  // ceiling fillet: centre (RCG, H-RCG), from (0, H-RCG) to (RCG, H)
  for (let i = 0; i <= stepsPerArc; i++) {
    const a = Math.PI + (i / stepsPerArc) * (Math.PI / 2);
    pts.push({ u: RCG + RCG * Math.cos(a), z: H - RCG - RCG * Math.sin(a) });
  }
  return pts; // u from RF down to 0 then back up to RCG; z from 0 to H
}

export function arenaRing(u, cornerSegs = 8) {
  // offset octagon by u, corner radius max(RC-u, 0)
  const r = Math.max(RC - u, 0);
  const ex = X - u - r, ey = Y - u - r, ed = DIAG - (u + r) * SQ2;
  // eroded (by u+r) vertices in first quadrant
  const A = [ex, ed - ex], B = [ed - ey, ey];
  const quad = [];
  // start on +X side wall at y=0 going CCW (towards +y)
  quad.push([ex + r, 0]);
  // arc around A from angle 0 to 45°
  for (let i = 0; i <= cornerSegs; i++) {
    const a = (i / cornerSegs) * (Math.PI / 4);
    quad.push([A[0] + r * Math.cos(a), A[1] + r * Math.sin(a)]);
  }
  // arc around B from 45° to 90°
  for (let i = 0; i <= cornerSegs; i++) {
    const a = Math.PI / 4 + (i / cornerSegs) * (Math.PI / 4);
    quad.push([B[0] + r * Math.cos(a), B[1] + r * Math.sin(a)]);
  }
  quad.push([0, ey + r]);
  // mirror into the other quadrants (CCW)
  const ring = [];
  for (const p of quad) ring.push([p[0], p[1]]);
  for (let i = quad.length - 2; i >= 1; i--) ring.push([-quad[i][0], quad[i][1]]);
  for (let i = 0; i < quad.length; i++) ring.push([-quad[i][0], -quad[i][1]]);
  for (let i = quad.length - 2; i >= 1; i--) ring.push([quad[i][0], -quad[i][1]]);
  // dedupe consecutive duplicates
  const out = [];
  for (const p of ring) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6) out.push(p);
  }
  return out;
}

export const ARENA_PARAMS = { X, Y, H, C, RF, RCG, RC, GW, GH, GD, DIAG };
