// Signed distance field of Rocket League's real Soccar collision mesh (sim/soccarField.js), baked
// into a regular grid when the game starts and read with trilinear interpolation.
//
// Why a grid: the sim asks "how far is this point from the arena, and which way is out?" a few
// thousand times per 120 Hz tick (car hitbox samples, wheel ray marching, the ball). Exact
// point-to-mesh queries over ~8,000 triangles would cost too much; a grid lookup is 8 reads.
//
// Layout
//   * The arena is mirror-symmetric in x and in y (RLUtilities builds it that way), so only the
//     x >= 0, y >= 0 quadrant is stored; queries use |x|, |y|.
//   * Samples sit at cell centres, h = 32 uu: x = (i + .5) h, y = (j + .5) h, z = Z0 + (k + .5) h.
//     No sample lies on the floor (0), ceiling (2048), side walls (4096) or back walls (5120, 6000).
//   * Within BAND uu of the mesh every sample holds the exact distance to the nearest triangle.
//     Further out a chamfer pass fills in a close approximation (only bots' heuristics and sphere
//     tracing use those values; every contact query is well inside the band).
//   * Sign: free space is everything reachable from the middle of the pitch without a sample-to-
//     sample step crossing a triangle (flood fill). Everything else is solid (negative distance).
//   * Trilinear interpolation reproduces planes exactly, so the floor, walls and ceiling are exact;
//     curved ramps are within ~0.5 uu.
//
// Deterministic: only + - * / and sqrt, so every machine builds the same grid bit for bit.
import { soccarTriangles } from './soccarField.js';

export const GRID_H = 32;
const H = GRID_H, INV_H = 1 / H;
const Z0 = -128;
export const NX = Math.ceil((4096 + 256) / H);        // 136: x up to 4336
export const NY = Math.ceil((6000 + 256) / H);        // 196: y up to 6256
export const NZ = Math.ceil((2048 + 256) / H);        // 72: z -112 .. 2160
const BAND = 192;
const SXY = NX, SXYZ = NX * NY;

let grid = null;

function buildGrid() {
  const T = soccarTriangles();
  const nT = T.length / 9;
  const xMax = (NX - 0.5) * H, yMax = (NY - 0.5) * H, zMin = Z0 + 0.5 * H, zMax = Z0 + (NZ - 0.5) * H;

  // triangles that can reach the stored quadrant, with precomputed edges and unit normals
  const tri = [];
  for (let t = 0; t < nT; t++) {
    const o = t * 9;
    const ax = T[o], ay = T[o + 1], az = T[o + 2], bx = T[o + 3], by = T[o + 4], bz = T[o + 5], cx = T[o + 6], cy = T[o + 7], cz = T[o + 8];
    const mxx = Math.max(ax, bx, cx), mxy = Math.max(ay, by, cy);
    if (mxx < -BAND - H || mxy < -BAND - H) continue;
    const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az;
    let nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
    const nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (nl < 1e-9) continue;
    nx /= nl; ny /= nl; nz /= nl;
    tri.push({ ax, ay, az, bx, by, bz, cx, cy, cz, abx, aby, abz, acx, acy, acz, nx, ny, nz,
      lo: [Math.min(ax, bx, cx), Math.min(ay, by, cy), Math.min(az, bz, cz)], hi: [mxx, mxy, Math.max(az, bz, cz)] });
  }

  const N = NX * NY * NZ;
  const d2 = new Float64Array(N).fill(Infinity);
  const near = new Int32Array(N).fill(-1);          // nearest triangle of each sample in the band
  const sx = (i) => (i + 0.5) * H, sy = (j) => (j + 0.5) * H, sz = (k) => Z0 + (k + 0.5) * H;
  const lo = (v, o) => Math.max(0, Math.ceil((v - o) * INV_H - 0.5));
  const hiI = (v, o, n) => Math.min(n - 1, Math.floor((v - o) * INV_H - 0.5));

  // ---- exact distances in the band (Ericson, Real-Time Collision Detection 5.1.5)
  for (let t = 0; t < tri.length; t++) {
    const tr = tri[t];
    const i0 = lo(tr.lo[0] - BAND, 0), i1 = hiI(tr.hi[0] + BAND, 0, NX);
    const j0 = lo(tr.lo[1] - BAND, 0), j1 = hiI(tr.hi[1] + BAND, 0, NY);
    const k0 = lo(tr.lo[2] - BAND, Z0), k1 = hiI(tr.hi[2] + BAND, Z0, NZ);
    for (let k = k0; k <= k1; k++) {
      const pz = sz(k);
      for (let j = j0; j <= j1; j++) {
        const py = sy(j);
        let idx = k * SXYZ + j * SXY + i0;
        for (let i = i0; i <= i1; i++, idx++) {
          const px = sx(i);
          const apx = px - tr.ax, apy = py - tr.ay, apz = pz - tr.az;
          const pd = apx * tr.nx + apy * tr.ny + apz * tr.nz;
          const pd2 = pd * pd;
          if (pd2 >= d2[idx] || pd2 > BAND * BAND) continue;
          const dd = pointTri2(px, py, pz, tr, apx, apy, apz);
          if (dd < d2[idx]) { d2[idx] = dd; near[idx] = t; }
        }
      }
    }
  }
  const dist = new Float32Array(N);
  const B2 = BAND * BAND;
  for (let i = 0; i < N; i++) dist[i] = d2[i] <= B2 ? Math.sqrt(d2[i]) : 1e9;

  // ---- beyond the band: two-pass 3x3x3 chamfer
  const W1 = H, W2 = H * Math.SQRT2, W3 = H * Math.sqrt(3);
  const offs = [];
  for (let dk = -1; dk <= 1; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
    const o = dk * SXYZ + dj * SXY + di;
    if (o >= 0) continue;
    const m = Math.abs(di) + Math.abs(dj) + Math.abs(dk);
    offs.push([di, dj, dk, o, m === 1 ? W1 : m === 2 ? W2 : W3]);
  }
  const OFF = new Int32Array(offs.map((o) => o[3])), WT = new Float64Array(offs.map((o) => o[4]));
  const DI = offs.map((o) => o[0]), DJ = offs.map((o) => o[1]), DK = offs.map((o) => o[2]);
  const nOff = OFF.length;
  const pass = (sgn) => {
    const kA = sgn > 0 ? 0 : NZ - 1, jA = sgn > 0 ? 0 : NY - 1, iA = sgn > 0 ? 0 : NX - 1;
    for (let k = kA; k >= 0 && k < NZ; k += sgn) for (let j = jA; j >= 0 && j < NY; j += sgn) {
      const edgeKJ = k === 0 || k === NZ - 1 || j === 0 || j === NY - 1;
      let idx = k * SXYZ + j * SXY + iA;
      for (let i = iA; i >= 0 && i < NX; i += sgn, idx += sgn) {
        let best = dist[idx];
        if (best <= BAND) continue;
        if (edgeKJ || i === 0 || i === NX - 1) {
          for (let q = 0; q < nOff; q++) {
            const ii = i + sgn * DI[q], jj = j + sgn * DJ[q], kk = k + sgn * DK[q];
            if (ii < 0 || jj < 0 || kk < 0 || ii >= NX || jj >= NY || kk >= NZ) continue;
            const v = dist[idx + sgn * OFF[q]] + WT[q];
            if (v < best) best = v;
          }
        } else {
          for (let q = 0; q < nOff; q++) {
            const v = dist[idx + sgn * OFF[q]] + WT[q];
            if (v < best) best = v;
          }
        }
        dist[idx] = best;
      }
    }
  };
  pass(1);
  pass(-1);

  // ---- sign: flood fill free space from above the centre spot
  // A step between neighbouring samples can only cross the mesh if both are within h of it.
  const BS = 4 * H, BNX = Math.ceil(NX / 4) + 1, BNY = Math.ceil(NY / 4) + 1, BNZ = Math.ceil(NZ / 4) + 1;
  const buckets = new Array(BNX * BNY * BNZ);
  const bi = (v, o) => Math.floor((v - o) / BS);
  for (let t = 0; t < tri.length; t++) {
    const tr = tri[t];
    const a0 = Math.max(0, bi(tr.lo[0] - H, 0)), a1 = Math.min(BNX - 1, bi(tr.hi[0] + H, 0));
    const b0 = Math.max(0, bi(tr.lo[1] - H, 0)), b1 = Math.min(BNY - 1, bi(tr.hi[1] + H, 0));
    const c0 = Math.max(0, bi(tr.lo[2] - H, Z0)), c1 = Math.min(BNZ - 1, bi(tr.hi[2] + H, Z0));
    for (let c = c0; c <= c1; c++) for (let b = b0; b <= b1; b++) for (let a = a0; a <= a1; a++) {
      const q = (c * BNY + b) * BNX + a;
      (buckets[q] || (buckets[q] = [])).push(t);
    }
  }
  const crosses = (x0, y0, z0, x1, y1, z1) => {
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, mz = (z0 + z1) / 2;
    const q = (Math.floor((mz - Z0) / BS) * BNY + Math.floor(my / BS)) * BNX + Math.floor(mx / BS);
    const list = buckets[q];
    if (!list) return false;
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    for (const t of list) if (segTri(x0, y0, z0, dx, dy, dz, tri[t])) return true;
    return false;
  };
  const free = new Uint8Array(N);
  const queue = new Int32Array(N);
  const start = Math.round((1000 - Z0) / H - 0.5) * SXYZ;   // i = 0, j = 0: next to the centre spot
  free[start] = 1; queue[0] = start;
  let qh = 0, qt = 1;
  const nb = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  while (qh < qt) {
    const idx = queue[qh++];
    const k = (idx / SXYZ) | 0, j = ((idx - k * SXYZ) / SXY) | 0, i = idx - k * SXYZ - j * SXY;
    for (const [di, dj, dk] of nb) {
      const ii = i + di, jj = j + dj, kk = k + dk;
      if (ii < 0 || jj < 0 || kk < 0 || ii >= NX || jj >= NY || kk >= NZ) continue;
      const n = idx + dk * SXYZ + dj * SXY + di;
      if (free[n]) continue;
      const da = dist[idx], db = dist[n];
      if (da <= H && db <= H && Math.min(da, db) <= H / 2 && crosses(sx(i), sy(j), sz(k), sx(ii), sy(jj), sz(kk))) continue;
      free[n] = 1; queue[qt++] = n;
    }
  }
  // ---- solid side
  // A solid sample's distance to the nearest triangle can be too small: the pieces overlap, and parts
  // of them lie hidden inside solid wall (e.g. the side ramps run on 10 uu behind the side wall).
  // That would shift the interpolated surface. So solid samples next to free space take their depth
  // from the free side instead: the nearest free neighbour's closest surface point and normal give
  // the local tangent plane, and the sample's depth below it. Deeper solid samples are chamfered
  // from those. Free-side distances are always right (a hidden triangle can't be the nearest).
  const out = new Float32Array(N).fill(-Infinity);
  const cp = [0, 0, 0];
  for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const idx = k * SXYZ + j * SXY + i;
    if (free[idx]) { out[idx] = dist[idx]; continue; }
    const px = sx(i), py = sy(j), pz = sz(k);
    let bestD2 = Infinity, val = 0, found = false;
    for (let dk = -1; dk <= 1; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const ii = i + di, jj = j + dj, kk = k + dk;
      if (ii < 0 || jj < 0 || kk < 0 || ii >= NX || jj >= NY || kk >= NZ) continue;
      const n = idx + dk * SXYZ + dj * SXY + di;
      if (!free[n] || near[n] < 0 || dist[n] < 1e-3) continue;
      const fx = sx(ii), fy = sy(jj), fz = sz(kk);
      closestPt(fx, fy, fz, tri[near[n]], cp);
      const ex = px - cp[0], ey = py - cp[1], ez = pz - cp[2];
      const e2 = ex * ex + ey * ey + ez * ez;
      if (e2 >= bestD2) continue;
      bestD2 = e2; found = true;
      const inv = 1 / dist[n];
      val = ((fx - cp[0]) * ex + (fy - cp[1]) * ey + (fz - cp[2]) * ez) * inv;
    }
    if (found) out[idx] = Math.min(val, -1e-3);
  }
  for (const sgn of [1, -1]) {
    const kA = sgn > 0 ? 0 : NZ - 1, jA = sgn > 0 ? 0 : NY - 1, iA = sgn > 0 ? 0 : NX - 1;
    for (let k = kA; k >= 0 && k < NZ; k += sgn) for (let j = jA; j >= 0 && j < NY; j += sgn) {
      let idx = k * SXYZ + j * SXY + iA;
      for (let i = iA; i >= 0 && i < NX; i += sgn, idx += sgn) {
        if (free[idx]) continue;
        let best = out[idx];
        for (let q = 0; q < nOff; q++) {
          const ii = i + sgn * DI[q], jj = j + sgn * DJ[q], kk = k + sgn * DK[q];
          if (ii < 0 || jj < 0 || kk < 0 || ii >= NX || jj >= NY || kk >= NZ) continue;
          const n = idx + sgn * OFF[q];
          if (free[n]) continue;
          const v = out[n] - WT[q];
          if (v > best) best = v;
        }
        out[idx] = best;
      }
    }
  }
  for (let i = 0; i < N; i++) if (out[i] === -Infinity) out[i] = -dist[i];
  dist.set(out);
  return { dist, freeCount: qt, triCount: tri.length, xMax, yMax, zMin, zMax };
}

// squared distance from p to the triangle (ap = p - a precomputed)
function pointTri2(px, py, pz, t, apx, apy, apz) {
  const d1 = t.abx * apx + t.aby * apy + t.abz * apz;
  const d2 = t.acx * apx + t.acy * apy + t.acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;
  const bpx = px - t.bx, bpy = py - t.by, bpz = pz - t.bz;
  const d3 = t.abx * bpx + t.aby * bpy + t.abz * bpz;
  const d4 = t.acx * bpx + t.acy * bpy + t.acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const qx = apx - v * t.abx, qy = apy - v * t.aby, qz = apz - v * t.abz;
    return qx * qx + qy * qy + qz * qz;
  }
  const cpx = px - t.cx, cpy = py - t.cy, cpz = pz - t.cz;
  const d5 = t.abx * cpx + t.aby * cpy + t.abz * cpz;
  const d6 = t.acx * cpx + t.acy * cpy + t.acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const qx = apx - w * t.acx, qy = apy - w * t.acy, qz = apz - w * t.acz;
    return qx * qx + qy * qy + qz * qz;
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    const ex = t.cx - t.bx, ey = t.cy - t.by, ez = t.cz - t.bz;
    const qx = bpx - w * ex, qy = bpy - w * ey, qz = bpz - w * ez;
    return qx * qx + qy * qy + qz * qz;
  }
  const pd = apx * t.nx + apy * t.ny + apz * t.nz;
  return pd * pd;
}

// closest point on the triangle to p (Ericson 5.1.5), written into out
function closestPt(px, py, pz, t, out) {
  const apx = px - t.ax, apy = py - t.ay, apz = pz - t.az;
  const set = (x, y, z) => { out[0] = x; out[1] = y; out[2] = z; };
  const d1 = t.abx * apx + t.aby * apy + t.abz * apz, d2 = t.acx * apx + t.acy * apy + t.acz * apz;
  if (d1 <= 0 && d2 <= 0) return set(t.ax, t.ay, t.az);
  const bpx = px - t.bx, bpy = py - t.by, bpz = pz - t.bz;
  const d3 = t.abx * bpx + t.aby * bpy + t.abz * bpz, d4 = t.acx * bpx + t.acy * bpy + t.acz * bpz;
  if (d3 >= 0 && d4 <= d3) return set(t.bx, t.by, t.bz);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return set(t.ax + v * t.abx, t.ay + v * t.aby, t.az + v * t.abz); }
  const cpx = px - t.cx, cpy = py - t.cy, cpz = pz - t.cz;
  const d5 = t.abx * cpx + t.aby * cpy + t.abz * cpz, d6 = t.acx * cpx + t.acy * cpy + t.acz * cpz;
  if (d6 >= 0 && d5 <= d6) return set(t.cx, t.cy, t.cz);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return set(t.ax + w * t.acx, t.ay + w * t.acy, t.az + w * t.acz); }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return set(t.bx + w * (t.cx - t.bx), t.by + w * (t.cy - t.by), t.bz + w * (t.cz - t.bz));
  }
  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
  return set(t.ax + t.abx * v + t.acx * w, t.ay + t.aby * v + t.acy * w, t.az + t.abz * v + t.acz * w);
}

// segment p0 + s*d, s in [0, 1], vs triangle (Moller-Trumbore), boundaries inclusive
function segTri(x0, y0, z0, dx, dy, dz, t) {
  const px = dy * t.acz - dz * t.acy, py = dz * t.acx - dx * t.acz, pz = dx * t.acy - dy * t.acx;
  const det = t.abx * px + t.aby * py + t.abz * pz;
  if (Math.abs(det) < 1e-9) return false;
  const inv = 1 / det;
  const sx = x0 - t.ax, sy = y0 - t.ay, sz = z0 - t.az;
  const u = (sx * px + sy * py + sz * pz) * inv;
  const E = 1e-7;
  if (u < -E || u > 1 + E) return false;
  const qx = sy * t.abz - sz * t.aby, qy = sz * t.abx - sx * t.abz, qz = sx * t.aby - sy * t.abx;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < -E || u + v > 1 + E) return false;
  const s = (t.acx * qx + t.acy * qy + t.acz * qz) * inv;
  return s >= -E && s <= 1 + E;
}

export function arenaGrid() {
  if (!grid) grid = buildGrid();
  return grid;
}

// ------------------------------------------------------------------ queries
// Trilinear lookup. Outside the stored box (beyond every wall) the value keeps falling.
export function gridSDF(x, y, z) {
  const g = grid || arenaGrid();
  const D = g.dist;
  let ax = x < 0 ? -x : x, ay = y < 0 ? -y : y, az = z;
  let out = 0;
  if (ax > g.xMax) { out += (ax - g.xMax) * (ax - g.xMax); ax = g.xMax; }
  if (ay > g.yMax) { out += (ay - g.yMax) * (ay - g.yMax); ay = g.yMax; }
  if (az > g.zMax) { out += (az - g.zMax) * (az - g.zMax); az = g.zMax; } else if (az < g.zMin) { out += (g.zMin - az) * (g.zMin - az); az = g.zMin; }
  const u = ax * INV_H - 0.5, v = ay * INV_H - 0.5, w = (az - Z0) * INV_H - 0.5;
  let i = Math.floor(u), j = Math.floor(v), k = Math.floor(w);
  let fx = u - i, fy = v - j, fz = w - k;
  // below the first sample of x / y the mirror image is the same sample: constant across the axis
  let i1 = i + 1, j1 = j + 1;
  if (i < 0) { i = 0; i1 = 0; fx = 0; } else if (i1 >= NX) { i1 = NX - 1; }
  if (j < 0) { j = 0; j1 = 0; fy = 0; } else if (j1 >= NY) { j1 = NY - 1; }
  if (k >= NZ - 1) { k = NZ - 2; fz = 1; }
  const k0 = k * SXYZ, k1 = k0 + SXYZ, j0o = j * SXY, j1o = j1 * SXY;
  const c00 = D[k0 + j0o + i] + (D[k0 + j0o + i1] - D[k0 + j0o + i]) * fx;
  const c10 = D[k0 + j1o + i] + (D[k0 + j1o + i1] - D[k0 + j1o + i]) * fx;
  const c01 = D[k1 + j0o + i] + (D[k1 + j0o + i1] - D[k1 + j0o + i]) * fx;
  const c11 = D[k1 + j1o + i] + (D[k1 + j1o + i1] - D[k1 + j1o + i]) * fx;
  const c0 = c00 + (c10 - c00) * fy, c1 = c01 + (c11 - c01) * fy;
  const d = c0 + (c1 - c0) * fz;
  return out > 0 ? d - Math.sqrt(out) : d;
}

// Gradient of the trilinear field (unnormalised direction of increasing distance = out of the solid)
export function gridNormal(x, y, z, outN) {
  const g = grid || arenaGrid();
  const D = g.dist;
  const sxn = x < 0 ? -1 : 1, syn = y < 0 ? -1 : 1;
  let ax = x * sxn, ay = y * syn, az = z;
  let ox = 0, oy = 0, oz = 0;
  if (ax > g.xMax) { ox = -(ax - g.xMax); ax = g.xMax; }
  if (ay > g.yMax) { oy = -(ay - g.yMax); ay = g.yMax; }
  if (az > g.zMax) { oz = -(az - g.zMax); az = g.zMax; } else if (az < g.zMin) { oz = g.zMin - az; az = g.zMin; }
  if (ox || oy || oz) {
    const l = Math.sqrt(ox * ox + oy * oy + oz * oz);
    outN.x = sxn * ox / l; outN.y = syn * oy / l; outN.z = oz / l;
    return outN;
  }
  const u = ax * INV_H - 0.5, v = ay * INV_H - 0.5, w = (az - Z0) * INV_H - 0.5;
  let i = Math.floor(u), j = Math.floor(v), k = Math.floor(w);
  let fx = u - i, fy = v - j, fz = w - k;
  let i1 = i + 1, j1 = j + 1;
  if (i < 0) { i = 0; i1 = 0; fx = 0; } else if (i1 >= NX) { i1 = NX - 1; }
  if (j < 0) { j = 0; j1 = 0; fy = 0; } else if (j1 >= NY) { j1 = NY - 1; }
  if (k >= NZ - 1) { k = NZ - 2; fz = 1; }
  const k0 = k * SXYZ, k1 = k0 + SXYZ, j0o = j * SXY, j1o = j1 * SXY;
  const v000 = D[k0 + j0o + i], v100 = D[k0 + j0o + i1], v010 = D[k0 + j1o + i], v110 = D[k0 + j1o + i1];
  const v001 = D[k1 + j0o + i], v101 = D[k1 + j0o + i1], v011 = D[k1 + j1o + i], v111 = D[k1 + j1o + i1];
  const gx = ((v100 - v000) * (1 - fy) + (v110 - v010) * fy) * (1 - fz) + ((v101 - v001) * (1 - fy) + (v111 - v011) * fy) * fz;
  const gy = ((v010 - v000) * (1 - fx) + (v110 - v100) * fx) * (1 - fz) + ((v011 - v001) * (1 - fx) + (v111 - v101) * fx) * fz;
  const gz = ((v001 - v000) * (1 - fx) + (v101 - v100) * fx) * (1 - fy) + ((v011 - v010) * (1 - fx) + (v111 - v110) * fx) * fy;
  const l = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1;
  outN.x = sxn * gx / l; outN.y = syn * gy / l; outN.z = gz / l;
  return outN;
}
