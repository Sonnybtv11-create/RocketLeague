# TURBO PITCH: the Soccar field shell, the visible arena surface every standard map shares.
#
# Rocket League's real Soccar collision mesh (soccar_field.py: RLUtilities' pieces assembled like the
# game does) turned into a clean render surface: every piece is clipped against the free space the
# whole mesh bounds, so overlaps, hidden parts behind walls and duplicated surfaces are gone, seams
# are welded, and what you see is exactly what the cars and ball collide with (to within ~2 mm).
#
# Every map starts from this shell, so all maps share the real dimensions:
#   * as a library inside a map's build script:  import soccar_shell as SS; SS.build_shell()
#     (and SS.split_parts(shell) for the standard parts below);
#   * standalone, it writes tools/blender/models/soccar_shell.blend and src/render/env/soccarShell.js:
#       .bl/bin/python tools/blender/soccar_shell.py
#     (or: Blender --background --python tools/blender/soccar_shell.py)
#
# Parts (material names on the split mesh, slots in soccarShell.js):
#   pitch       the field floor, |y| <= 51.2 m (the turf; uv = field coords)
#   wall        the solid lower wall: floor ramps and walls up to Z_GLASS (uv: u = metres along the
#               wall from the middle of the orange-side wall... see wall_uv(), v = height)
#   glass       the walls above Z_GLASS and the upper ramps
#   ceiling     the flat ceiling (20.48 m) the upper ramps curve into: drawn as a faint force field,
#               so the glass doesn't stop dead at the top
#   goal_floor  the floor inside each goal
#   goal_side   the goal's side walls and rounded edges
#   goal_net    the goal's roof and back (net/grate)
# Frames: Blender metres, z up, (bx, by, bz) = (sim x, -sim y, sim z) / 100; three.js gets
# (bx, bz, -by) (meshpack blenderAxes). The orange goal is at Blender -y, the blue one at +y.
import bpy, bmesh, math, sys, os, json
from mathutils import Vector
from mathutils.bvhtree import BVHTree

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
import soccar_field as SF  # noqa: E402

X, Y, H = 40.96, 51.2, 20.48             # side walls, goal lines, ceiling (m)
Z_GLASS = 4.35                           # solid lower wall below, glass above
GOAL_W = 8.93                            # goal mouth half width (m)

# ================================================================== SHELL
PLANES = ('floor', 'ceiling', 'side_wall', 'goal_floor')

# Where pieces model the same surface twice (the goal and corner pieces both have the back-wall ramp
# between |x| 24.3 and 26.9 m, the side ramps and the corners overlap from |y| 33.3 to 38.4 m, the
# ramps start tangent to the floor), the higher priority piece is kept.
PIECE_PRIORITY = {'goal': 6, 'corner': 5, 'ramps_0': 4, 'ramps_1': 4, 'goal_floor': 2, 'side_wall': 1, 'floor': 1, 'ceiling': 1}
PIECE_NAMES = list(PIECE_PRIORITY)
EPS = 0.003          # free-space probe offset along the face normal (3 mm)
DUP = 0.012          # a higher-priority surface this close and parallel makes a face a duplicate
REFS = [Vector(p) for p in ((0, 0, 10), (0, 0, 3), (0, 56, 3), (0, -56, 3), (0, 53, 1), (0, -53, 1), (30, 0, 10),
                            (-30, 0, 10), (0, 40, 10), (0, -40, 10), (30, 40, 3), (-30, 40, 3), (30, -40, 3), (-30, -40, 3))]


class _Free:
    """free(p, n, priority): the surface point p of a face (normal n) bounds free space and is not
    a duplicate of a higher-priority piece's surface."""
    def __init__(self, raw):
        self.tree = BVHTree.FromPolygons(raw['verts'], raw['faces'], epsilon=0.0)
        self.hi = {}
        for pr in sorted(set(PIECE_PRIORITY.values())):
            fs = [f for f, pid in zip(raw['faces'], raw['pid']) if PIECE_PRIORITY[PIECE_NAMES[pid]] > pr]
            self.hi[pr] = BVHTree.FromPolygons(raw['verts'], fs, epsilon=0.0) if fs else None

    def __call__(self, p, n, pr):
        hi = self.hi[pr]
        if hi is not None:
            # only a surface in front of this one (or coincident) hides it; one just behind it is
            # itself hidden (the ramps and corners run on behind the side walls)
            loc, hn, _, d = hi.find_nearest(p, DUP)
            # (straight in front: not the edge of a coincident surface that stops just beside p)
            if loc is not None and abs(hn.dot(n)) > 0.85:
                o = loc - p; along = o.dot(n)
                if along > -0.001 and (o - n * along).length < 0.001: return False
        q = p + n * EPS
        for r in REFS:
            d = r - q; L = d.length
            if self.tree.ray_cast(q, d / L, L - 0.01)[0] is None: return True
        return False


def _raw_pieces():
    """All collision pieces as triangles (planes as 1 m grids so the clipping stays local)."""
    verts, faces, pid = [], [], []
    for name, v, ids in SF.pieces():
        pv, pf = SF.blender_mesh_data(v, ids)
        k = PIECE_NAMES.index(name)
        if name in PLANES:
            p0, p1, p2, p3 = [pv[i] for i in (1, 0, 3, 2)]
            nu = max(1, math.ceil((p1 - p0).length / 1.0)); nv = max(1, math.ceil((p3 - p0).length / 1.0))
            base = len(verts)
            for j in range(nv + 1):
                for i in range(nu + 1):
                    verts.append(p0 + (p1 - p0) * (i / nu) + (p3 - p0) * (j / nv))
            for j in range(nv):
                for i in range(nu):
                    a = base + j * (nu + 1) + i
                    faces += [(a, a + 1, a + nu + 2), (a, a + nu + 2, a + nu + 1)]; pid += [k, k]
            continue
        base = len(verts)
        verts += pv
        for f in pf:
            faces.append(tuple(base + i for i in f)); pid.append(k)
    return {'verts': verts, 'faces': faces, 'pid': pid}


def _clip_tri(tri, n, pr, free, depth=0):
    """The part of triangle tri (3 Vectors) where free() holds, as a list of polygons."""
    a, b, c = tri
    fa, fb, fc = free(a, n, pr), free(b, n, pr), free(c, n, pr)
    area = (b - a).cross(c - a).length * 0.5
    same = fa == fb == fc
    if depth < 6 and (area > 0.05 if same else area > 0.02):
        # small features inside (the edge midpoints and centroid must agree with the corners), and
        # cut lines that curve: triangles a cut runs through are split down to ~0.2 m
        ab, bc, ca = (a + b) * 0.5, (b + c) * 0.5, (c + a) * 0.5
        pf = [free(q, n, pr) for q in (ab, bc, ca, (a + b + c) / 3)] if same else []
        if not same or any(x != fa for x in pf):
            out = []
            for t in ((a, ab, ca), (ab, b, bc), (ca, bc, c), (ab, bc, ca)):
                out += _clip_tri(t, n, pr, free, depth + 1)
            return out
    if fa and fb and fc: return [list(tri)]
    if not (fa or fb or fc): return []
    # one or two corners kept: cut both crossing edges at the free/not-free boundary (bisection)
    def cross(p, q, fp):
        lo, hi = 0.0, 1.0
        for _ in range(14):
            m = (lo + hi) * 0.5
            if free(p.lerp(q, m), n, pr) == fp: lo = m
            else: hi = m
        return p.lerp(q, (lo + hi) * 0.5)
    poly = []
    for p, q, fp, fq in ((a, b, fa, fb), (b, c, fb, fc), (c, a, fc, fa)):
        if fp: poly.append(p)
        if fp != fq: poly.append(cross(p, q, fp))
    return [poly] if len(poly) >= 3 else []


def _fix_t_junctions(bm, tol=0.004, rounds=4):
    """Split open edges at open-edge vertices lying on them, then weld: no rasterisation cracks."""
    total = 0
    for _ in range(rounds):
        bedges = [e for e in bm.edges if e.is_boundary]
        bverts = {v for e in bedges for v in e.verts}
        cell = 0.5; grid = {}
        for v in bverts:
            grid.setdefault((int(v.co.x // cell), int(v.co.y // cell), int(v.co.z // cell)), []).append(v)
        splits = []
        for e in bedges:
            a, b = e.verts[0].co, e.verts[1].co
            d = b - a; L2 = d.length_squared
            if L2 < 1e-10: continue
            lo = [min(a[k], b[k]) - tol for k in range(3)]; hi = [max(a[k], b[k]) + tol for k in range(3)]
            found = []
            for i in range(int(lo[0] // cell), int(hi[0] // cell) + 1):
                for j in range(int(lo[1] // cell), int(hi[1] // cell) + 1):
                    for k in range(int(lo[2] // cell), int(hi[2] // cell) + 1):
                        for v in grid.get((i, j, k), ()):
                            if v in e.verts: continue
                            t = (v.co - a).dot(d) / L2
                            if 0.001 < t < 0.999 and ((a + d * t) - v.co).length < tol: found.append((t, v))
            if found: splits.append((e, sorted(found, key=lambda x: x[0])))
        if not splits: break
        for e, found in splits:
            if not e.is_valid: continue
            # split from the far end so the earlier parameters stay valid on the remaining piece
            v0 = e.verts[0]; cur = e
            prev_t = 0.0
            for t, v in found:
                if not cur.is_valid: break
                f = (t - prev_t) / (1 - prev_t)
                ne, nv = bmesh.utils.edge_split(cur, v0, f)
                nv.co = v.co.copy()
                # continue along the piece that does not contain v0
                cur = ne if v0 not in ne.verts else [x for x in nv.link_edges if x is not ne and x.other_vert(nv) is not v0][0]
                v0 = nv; prev_t = t; total += 1
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=tol * 0.5)
    return total


def build_shell():
    """The collision mesh's free-space boundary as one mesh (material index = source piece):
    every piece is clipped against the free space the whole collision mesh bounds."""
    raw = _raw_pieces()
    free = _Free(raw)
    bm = bmesh.new()
    nkeep = 0
    for f, k in zip(raw['faces'], raw['pid']):
        tri = [raw['verts'][i] for i in f]
        n = (tri[1] - tri[0]).cross(tri[2] - tri[0])
        if n.length < 1e-12: continue
        n.normalize()
        for poly in _clip_tri(tri, n, PIECE_PRIORITY[PIECE_NAMES[k]], free):
            try:
                bm.faces.new([bm.verts.new(p) for p in poly]).material_index = k; nkeep += 1
            except ValueError: pass
    print('shell polygons', nkeep)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.002)
    bmesh.ops.dissolve_degenerate(bm, dist=0.0005, edges=bm.edges[:])
    # hairline gaps where two pieces meet edge to edge: pull open-edge vertices onto the other
    # piece's surface when it is within 1.5 cm
    bm.faces.ensure_lookup_table()
    tree = BVHTree.FromBMesh(bm, epsilon=0.0)
    fmat = [f.material_index for f in bm.faces]
    moved = 0
    for v in [v for v in bm.verts if v.is_boundary]:
        own = {f.material_index for f in v.link_faces}
        best = None
        for probe in (0.004, 0.008, 0.015):
            for hit in [tree.find_nearest(v.co, probe)]:
                if hit[0] is not None and fmat[hit[2]] not in own: best = hit[0]
            if best is not None: break
        if best is None:
            # nearest face might be our own piece: search the other pieces by ray along edge directions
            for e in v.link_edges:
                if not e.is_boundary: continue
                d = (v.co - e.other_vert(v).co).normalized()
                h = tree.ray_cast(v.co - d * 0.0005, d, 0.015)
                if h[0] is not None and fmat[h[2]] not in own: best = h[0]; break
        if best is not None and (best - v.co).length > 1e-5:
            v.co = best; moved += 1
    print('shell gap vertices snapped', moved)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.001)
    print('shell T-junctions fixed', _fix_t_junctions(bm))
    bmesh.ops.dissolve_limit(bm, angle_limit=math.radians(0.3), verts=bm.verts[:], edges=bm.edges[:], delimit={'MATERIAL'})
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    print('shell open edges', len([e for e in bm.edges if e.is_boundary]))
    me = bpy.data.meshes.new('shell'); bm.to_mesh(me); bm.free()
    o = bpy.data.objects.new('shell', me)
    bpy.context.scene.collection.objects.link(o)
    return o


def section(obj, z, faces_filter=None):
    """Ordered loops (lists of Vectors) where the horizontal plane at height z cuts the mesh."""
    bm = bmesh.new(); bm.from_mesh(obj.data)
    geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
    res = bmesh.ops.bisect_plane(bm, geom=geom, dist=1e-6, plane_co=(0, 0, z), plane_no=(0, 0, 1))
    cut_edges = [e for e in res['geom_cut'] if isinstance(e, bmesh.types.BMEdge)]
    cv = list({v for e in cut_edges for v in e.verts})
    bmesh.ops.remove_doubles(bm, verts=cv, dist=0.002)
    cut_edges = [e for e in cut_edges if e.is_valid]
    # chain edges into loops
    adj = {}
    for e in cut_edges:
        a, b = e.verts
        adj.setdefault(a, []).append(b); adj.setdefault(b, []).append(a)
    loops, seen = [], set()
    for start in list(adj):
        if start in seen: continue
        loop = [start]; seen.add(start); prev, cur = None, start
        while True:
            nxt = [v for v in adj[cur] if v is not prev and v not in seen]
            if not nxt: break
            prev, cur = cur, nxt[0]; loop.append(cur); seen.add(cur)
        loops.append([v.co.copy() for v in loop])
    bm.free()
    return loops




# ------------------------------------------------------------------ standard parts
PARTS = ['pitch', 'wall', 'glass', 'goal_floor', 'goal_side', 'goal_net', 'ceiling']
UV_SCALE = 150          # meshpack uvq for the shell: uv in metres, up to 436 m
UV_V0 = 4.0             # wall v = height + UV_V0 (the floor ramp runs to v = UV_V0 - 2.56 at the pitch)
SMOOTH_ANGLE = 35       # degrees: sharper edges keep split normals


def _part_material(name):
    m = bpy.data.materials.get('shell.' + name) or bpy.data.materials.new('shell.' + name)
    col = {'pitch': (0.15, 0.3, 0.1), 'wall': (0.6, 0.62, 0.66), 'glass': (0.6, 0.75, 0.9), 'goal_floor': (0.05, 0.05, 0.06),
           'goal_side': (0.1, 0.11, 0.13), 'goal_net': (0.25, 0.27, 0.3), 'ceiling': (0.6, 0.75, 0.9)}[name]
    m.diffuse_color = (*col, 1)
    return m


def perimeter_loop(shell, z=10.0):
    """The wall's footprint (closed loop, Blender xy) at height z, starting at the middle of the
    +x side wall and running towards Blender +y; with cumulative arc lengths."""
    # the footprint is star-shaped about the centre: order the section's points by angle
    pts = [Vector((p.x, p.y)) for loop in section(shell, z) for p in loop]
    pts.sort(key=lambda p: math.atan2(p.y, p.x) % (2 * math.pi))
    clean = [pts[0]]
    for p in pts[1:]:
        if (p - clean[-1]).length > 0.01: clean.append(p)
    pts = clean
    pts.append(pts[0])
    s = [0.0]
    for a, b in zip(pts, pts[1:]): s.append(s[-1] + (b - a).length)
    return pts, s


def _nearest_on_loop(p, pts, s):
    best = (1e9, 0.0)
    for i in range(len(pts) - 1):
        a, b = pts[i], pts[i + 1]; d = b - a; L2 = d.length_squared
        t = 0 if L2 < 1e-12 else max(0.0, min(1.0, (p - a).dot(d) / L2))
        q = a + d * t; dist = (p - q).length
        if dist < best[0]: best = (dist, s[i] + t * (s[i + 1] - s[i]))
    return best


def classify(c, n):
    """Part of a shell face with centre c and normal n (Blender frame)."""
    if c.z < 0.01 and n.z > 0.999:
        return 'pitch' if abs(c.y) <= Y + 0.001 else 'goal_floor'
    if abs(c.y) > Y + 0.02 and abs(c.x) < GOAL_W + 0.3 and c.z < 7.0:
        back = n.y * (1 if c.y > 0 else -1) < -0.5        # faces back out towards the pitch
        return 'goal_net' if (n.z < -0.5 or back) else 'goal_side'
    if c.z > H - 0.05 and n.z < -0.999:
        return 'ceiling'
    return 'wall' if c.z < Z_GLASS else 'glass'


def split_parts(shell):
    """Cut the shell at Z_GLASS, give every face its part material and uvs (see the header)."""
    pts, s = perimeter_loop(shell)
    per = s[-1]
    bm = bmesh.new(); bm.from_mesh(shell.data)
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], dist=1e-5, plane_co=(0, 0, Z_GLASS), plane_no=(0, 0, 1))
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bm.normal_update()
    uvl = bm.loops.layers.uv.new('uv')
    cache = {}
    for f in bm.faces:
        c = f.calc_center_median(); n = f.normal
        part = classify(c, n)
        f.material_index = PARTS.index(part)
        uvs = []
        for lp in f.loops:
            p = lp.vert.co
            if part == 'pitch':
                uv = ((p.x * 100 + 4096) / 8192, (-p.y * 100 + 5120) / 10240)    # field uv (turf)
            elif part in ('wall', 'glass'):
                k = lp.vert.index
                if k not in cache: cache[k] = _nearest_on_loop(Vector((p.x, p.y)), pts, s)
                d, u = cache[k]
                v = p.z - d if p.z < 8 else p.z + d                   # along the floor / ceiling ramps
                uv = (u, v + UV_V0)
            else:
                a = max(range(3), key=lambda i: abs(n[i]))            # box projection, metres
                uv = ((p.y, p.z) if a == 0 else (p.x, p.z) if a == 1 else (p.x, p.y))
                uv = (uv[0] + 60, uv[1] + 60)
            uvs.append(list(uv))
        if part in ('wall', 'glass'):
            us = [t[0] for t in uvs]
            if max(us) - min(us) > per / 2:                       # face straddles the loop's start
                for t in uvs:
                    if t[0] < per / 2: t[0] += per
        for lp, uv in zip(f.loops, uvs): lp[uvl].uv = uv
    me = shell.data
    me.materials.clear()
    for p in PARTS: me.materials.append(_part_material(p))
    bm.to_mesh(me); bm.free()
    me.shade_smooth()
    me.set_sharp_from_angle(angle=math.radians(SMOOTH_ANGLE))
    return per


def pitch_outline(shell, n=1440):
    """The pitch's boundary (where the floor meets the ramps, and the goal lines) as one closed
    polyline in sim uu [x0, y0, x1, y1, ...], counter-clockwise. The pitch is star-shaped about the
    centre: along each of n rays, the farthest point with pitch underneath (bisection)."""
    me = shell.data
    tree = BVHTree.FromPolygons([v.co for v in me.vertices], [p.vertices[:] for p in me.polygons], epsilon=0.0)
    mats = [p.material_index for p in me.polygons]
    pi = PARTS.index('pitch')
    def on_pitch(x, y):
        hit = tree.ray_cast(Vector((x, y, 0.5)), Vector((0, 0, -1)), 1.0)
        return hit[0] is not None and mats[hit[2]] == pi
    pts = []
    for k in range(n):
        a = 2 * math.pi * k / n
        c, s_ = math.cos(a), math.sin(a)
        lo, hi = 0.0, 80.0
        for _ in range(30):
            m = (lo + hi) / 2
            if on_pitch(c * m, s_ * m): lo = m
            else: hi = m
        # Blender (x, y) -> sim (x, -y): reverse the order to stay counter-clockwise in sim
        pts.append(Vector((c * lo * 100, -s_ * lo * 100)))
    pts.reverse()
    # drop points on straight runs (within 1 uu of the chord)
    out = [pts[0]]
    for i in range(1, len(pts) - 1):
        a, b, c = out[-1], pts[i], pts[i + 1]
        d = (c - a); L = d.length
        if L > 0 and abs((b - a).x * d.y - (b - a).y * d.x) / L < 1.0: continue
        out.append(b)
    out.append(pts[-1])
    return [round(v, 1) for p in out for v in (p.x, p.y)]


def export_shell(objs, path):
    """Write the standard parts as src/render/env/soccarShell.js (meshpack, blenderAxes)."""
    import meshpack
    slots = meshpack.collect(objs, lambda m: (m.name.split('.', 1)[1], (1, 1, 1)), lambda p: p, q=500,
                             uv_slots=tuple(PARTS), uvq=UV_SCALE)
    hdr, blob = meshpack.pack(slots, q=500, uv_slots=tuple(PARTS), uvq=UV_SCALE)
    meshpack.write_module(path, f'''// GENERATED by tools/blender/soccar_shell.py: do not edit.
// The Soccar field shell: Rocket League's real collision surface (RLUtilities' Soccar mesh, GPL-3.0,
// see tools/arena/soccar/SOURCE.md) as clean render geometry, so every map has the real dimensions.
// decodeMesh(SOCCAR_SHELL_META, SOCCAR_SHELL_B64) (render/meshpack.js, blenderAxes) gives slots
// {', '.join(PARTS)}.
// uv: pitch = field uv (x -4096..4096, y -5120..5120 uu -> 0..1); wall/glass = (metres along the wall
// from the middle of the +x side wall, height + {UV_V0} m); goal parts and ceiling = box-projected metres + 60.
export const SHELL_Z_GLASS = {Z_GLASS};
// the pitch's boundary (floor meets ramps; goal lines), sim uu [x0, y0, x1, y1, ...], counter-clockwise
export const SHELL_PITCH_OUTLINE = {json.dumps(pitch_outline(objs[0]))};
export const SHELL_UV_V0 = {UV_V0};
''', {'SOCCAR_SHELL': (hdr, blob)})
    return hdr


if __name__ == '__main__':
    bpy.ops.wm.read_factory_settings(use_empty=True)
    shell = build_shell()
    per = split_parts(shell)
    print('shell perimeter', round(per, 2), 'faces', len(shell.data.polygons))
    hdr = export_shell([shell], os.path.join(ROOT, 'src', 'render', 'env', 'soccarShell.js'))
    print('shell parts', [(p['slot'], p['nv'], p['ni'] // 3) for p in hdr['parts']])
    blend = os.path.join(HERE, 'models', 'soccar_shell.blend')
    os.makedirs(os.path.dirname(blend), exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=blend)
