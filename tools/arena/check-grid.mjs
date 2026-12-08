// Sanity checks for the baked arena SDF grid (sim/arenaGrid.js) against exact point-to-mesh
// distances. Usage: node tools/arena/check-grid.mjs
import { arenaGrid, gridSDF, gridNormal, NX, NY, NZ } from '../../src/sim/arenaGrid.js';
import { soccarTriangles } from '../../src/sim/soccarField.js';
const t0 = performance.now();
const g = arenaGrid();
console.log(`grid ${NX}x${NY}x${NZ} = ${NX * NY * NZ} samples, ${g.triCount} triangles, built in ${(performance.now() - t0).toFixed(0)} ms, free ${(100 * g.freeCount / (NX * NY * NZ)).toFixed(1)}%`);
const T = soccarTriangles();
function exact(px, py, pz) {
  let best = Infinity;
  for (let o = 0; o < T.length; o += 9) {
    const d = ptTri(px, py, pz, T, o);
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}
function ptTri(px, py, pz, T, o) {
  const a = [T[o], T[o + 1], T[o + 2]], b = [T[o + 3], T[o + 4], T[o + 5]], c = [T[o + 6], T[o + 7], T[o + 8]];
  const sub = (u, v) => [u[0] - v[0], u[1] - v[1], u[2] - v[2]], dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const p = [px, py, pz], ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  const q = (x) => { const d = sub(p, x); return dot(d, d); };
  if (d1 <= 0 && d2 <= 0) return q(a);
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return q(b);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return q([a[0] + v * ab[0], a[1] + v * ab[1], a[2] + v * ab[2]]); }
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return q(c);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return q([a[0] + w * ac[0], a[1] + w * ac[1], a[2] + w * ac[2]]); }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); return q([b[0] + w * (c[0] - b[0]), b[1] + w * (c[1] - b[1]), b[2] + w * (c[2] - b[2])]); }
  const denom = 1 / (va + vb + vc), v = vb * denom, w = vc * denom;
  return q([a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w]);
}
// spot checks
const pts = [[0, 0, 17], [0, 0, 92], [0, 0, 1000], [0, 0, 2000], [4000, 0, 1000], [0, 5100, 300], [0, 5500, 300], [0, 5950, 300], [800, 5400, 300], [0, 5400, 600], [3500, 4500, 100], [3900, 0, 100], [3600, 0, 1900], [0, 5000, 900], [-2000, -3000, 92]];
for (const p of pts) console.log(p.join(','), 'grid', gridSDF(...p).toFixed(2), 'exact', exact(...p).toFixed(2), 'n', Object.values(gridNormal(...p, {})).map((v) => v.toFixed(3)).join(','));
// random near-surface error stats (inside the arena, within 0..120 uu of the surface)
let n = 0, sum = 0, max = 0, worst = null, signErr = 0;
let seed = 1; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const tq = performance.now(); let calls = 0;
for (let it = 0; it < 4000 && n < 1500; it++) {
  const p = [(rnd() * 2 - 1) * 4096, (rnd() * 2 - 1) * 6000, rnd() * 2048];
  const gd = gridSDF(...p); calls++;
  if (gd < -30 || gd > 130) continue;
  const ed = exact(...p);
  if (gd > 5 && Math.abs(gd - ed) > 0 && false) {}
  const e = Math.abs(Math.abs(gd) - ed);
  if (gd < -5 && ed > 5) signErr++;
  n++; sum += e; if (e > max) { max = e; worst = p.map((v) => v.toFixed(0)).join(','); }
}
console.log(`near-surface samples ${n}: mean |err| ${(sum / n).toFixed(3)} uu, max ${max.toFixed(2)} at ${worst}, sign errors ${signErr}`);
const t1 = performance.now(); let s = 0;
for (let i = 0; i < 1e6; i++) s += gridSDF((i % 8000) - 4000, ((i * 7) % 12000) - 6000, (i * 13) % 2048);
console.log(`1e6 gridSDF calls: ${(performance.now() - t1).toFixed(0)} ms (${s > 0})`);
