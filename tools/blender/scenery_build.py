# TURBO PITCH: what can be seen of the world outside the stadium (render/env/scenery.js draws it).
#
#   Blender --background --python tools/blender/scenery_build.py
#
# Only what a game camera can actually see is built. Every camera stays inside the arena (cars and
# ball under the 20 m ceiling, the spectator and replay cameras in front of the stands), and the
# stands and roof hide everything outside except two bands of sky: above the roof's front edge and
# through the slot between the top of the stands and the roof. visible() casts rays from a grid of
# camera points over the pitch (1-20 m up) through the stadium's cross-section (arena_build.py) and
# keeps only what one of them reaches. That leaves:
#   * city: a downtown to the east (+x, beyond the side opposite the sun, so its sunlit faces look at
#     the stadium) whose towers show over the roof. Modelled per type: setback office blocks, glass
#     towers with chamfered or round plans, slab blocks, and landmark supertalls with tapering crowns
#     and spires. Facades are photo textures (ambientCG, tools/assets/pack_textures.py) mapped in
#     metres: u along the wall, v up, so storeys line up round every corner.
#   * trees: the tall Italian cypresses round the plaza whose tops show through the slot
#     (impostors, render/env/trees.js, tools/blender/tree_impostors.py).
# No ground is built: no camera ever sees it.
# Frames: Blender metres, z up, (bx, by) = (sim x, -sim y) / 100 (as soccar_shell.py), three.js gets
# (bx, bz, -by). The sun (dfh_day, sim azimuth 160 deg) shines from Blender (-0.94, -0.34).
import bpy, bmesh, math, random, os, sys, json, base64
import numpy as np
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
import meshpack  # noqa: E402

OUT = os.path.join(ROOT, 'src', 'render', 'env', 'sceneryMesh.js')
A, B, R = 45.0, 64.5, 20.0           # the bowl's inner edge (arena_build.py)
STOREY = 3.6
CITY_C = np.array([690.0, -60.0])     # downtown centre
rnd = random.Random(2024)

# the stadium's cross-section as a function of d (metres outside the bowl's inner edge), from
# arena_build.py: top of the stands (with a seated crowd on them), the back wall, the roof
STAND = [(0.0, 6.85), (0.9, 7.05 + 1.3), (14.66, 13.45 + 1.3), (15.6, 16.6), (16.4, 16.9 + 1.3), (34.4, 27.9 + 1.3), (35.0, 31.0)]
ROOF = dict(d0=13.0, z0=35.0, d1=38.0, z1=37.5, thick=2.8)
BACK_D, BACK_TOP = 35.0, 31.0


# ------------------------------------------------------------------ helpers
def bowl_d(x, y):
    """Distance outside the bowl's inner edge (rounded rectangle), numpy or float."""
    qx = np.abs(x) - (A - R); qy = np.abs(y) - (B - R)
    ox = np.maximum(qx, 0); oy = np.maximum(qy, 0)
    return np.sqrt(ox * ox + oy * oy) + np.minimum(np.maximum(qx, qy), 0) - R


def hash2(ix, iy, seed):
    h = (ix * 374761393 + iy * 668265263 + seed * 1442695041) & 0xffffffff
    h = ((h ^ (h >> 13)) * 1274126177) & 0xffffffff
    return ((h ^ (h >> 16)) & 0xffffff) / float(0xffffff)


def vnoise(x, y, seed=0):
    """Value noise (numpy arrays), smooth, ~[0, 1]."""
    ix = np.floor(x).astype(np.int64); iy = np.floor(y).astype(np.int64)
    fx = x - ix; fy = y - iy
    ux = fx * fx * (3 - 2 * fx); uy = fy * fy * (3 - 2 * fy)
    a = hash2(ix, iy, seed); b = hash2(ix + 1, iy, seed); c = hash2(ix, iy + 1, seed); d = hash2(ix + 1, iy + 1, seed)
    return (a * (1 - ux) + b * ux) * (1 - uy) + (c * (1 - ux) + d * ux) * uy


def fbm(x, y, oct=5, seed=0):
    v = 0; a = 0.5; s = 0
    for i in range(oct):
        v = v + a * vnoise(x, y, seed + i * 17); s += a
        x = x * 2.03 + 3.1; y = y * 2.03 - 1.7; a *= 0.5
    return v / s


def smooth(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def in_city(x, y):
    """0..1 weight of the downtown district (east, +x)."""
    r = np.hypot(x, y); th = np.arctan2(y, x)
    return smooth(330, 380, r) * (1 - smooth(1250, 1350, r)) * (1 - smooth(0.85, 1.0, np.abs(th)))



# ------------------------------------------------------------------ what the cameras can see
EYES = [(x, y, z) for x in (-38.0, -19.0, 0.0, 19.0, 38.0) for y in (-58.0, -29.0, 0.0, 29.0, 58.0) for z in (1.0, 8.0, 19.0)]


def stand_top(d):
    for (d0, z0), (d1, z1) in zip(STAND, STAND[1:]):
        if d <= d1: return z0 + (z1 - z0) * (d - d0) / (d1 - d0) if d1 > d0 else z1
    return BACK_TOP


def roof_top(d): return ROOF['z0'] + (ROOF['z1'] - ROOF['z0']) * (d - ROOF['d0']) / (ROOF['d1'] - ROOF['d0'])


def sees(e, t):
    """Can a camera at e see point t (Blender metres) past the stands and the roof?"""
    ex, ey, ez = e; tx, ty, tz = t
    L = math.hypot(tx - ex, ty - ey)
    side = None
    for k in range(1, 400):
        s = k / 400.0
        x, y = ex + (tx - ex) * s, ey + (ty - ey) * s
        d = float(bowl_d(x, y))
        if d < 0: continue
        h = ez + (tz - ez) * s
        if d > ROOF['d1'] + 0.5: return True                 # past the stadium
        if d <= BACK_D and h < stand_top(d): return False
        if d >= ROOF['d0']:
            rt = roof_top(d)
            if rt - ROOF['thick'] <= h <= rt: return False   # through the roof
            now = h > rt
            if side is None: side = now
            elif side != now: return False
            if d >= BACK_D and h < BACK_TOP and not now: return False
    return True


def visible(pts):
    return any(sees(e, p) for p in pts for e in EYES)


# ------------------------------------------------------------------ cypresses round the plaza
def place_trees():
    """Tall cypresses in a loose ring round the plaza; kept where a camera sees the top."""
    trees = []
    for k in range(0, 720):
        th = k / 720 * 2 * math.pi
        cx, cy = math.cos(th), math.sin(th)
        dd = 50.0 + 6.0 * (k % 2)
        lo, hi = 0.0, 400.0
        for _ in range(30):
            mid = (lo + hi) / 2
            if bowl_d(cx * mid, cy * mid) < dd: lo = mid
            else: hi = mid
        x, y = cx * lo, cy * lo
        if rnd.random() > 0.6: continue
        if any((t[0] - x) ** 2 + (t[1] - y) ** 2 < 8.0 ** 2 for t in trees): continue
        h = rnd.uniform(26, 38)
        if visible([(x, y, h * 0.97)]):
            trees.append((x, y, 'cypress', h, rnd.uniform(0, 6.283)))
    print('trees', len(trees))
    return trees


# ------------------------------------------------------------------ city
FAC_SLOTS = ['facade0', 'facade1', 'facade2', 'facade3', 'glass']
FAC_TILE = None   # set from sceneryTextures.js tiles


class City:
    def __init__(self):
        self.bm = bmesh.new(); self.uv = self.bm.loops.layers.uv.new('uv'); self.mats = []
    def mi(self, name):
        if name not in self.mats: self.mats.append(name)
        return self.mats.index(name)
    def wall_ring(self, pts, z0, z1, slot, tile, u0=0.0):
        """Vertical walls round a closed footprint (counter-clockwise), uv in tiles: u along, v up."""
        n = len(pts); u = u0
        for i in range(n):
            a, b = pts[i], pts[(i + 1) % n]
            L = (b - a).length
            f = self.bm.faces.new([self.bm.verts.new((a.x, a.y, z0)), self.bm.verts.new((b.x, b.y, z0)),
                                   self.bm.verts.new((b.x, b.y, z1)), self.bm.verts.new((a.x, a.y, z1))])
            f.material_index = self.mi(slot)
            for lp, (uu, vv) in zip(f.loops, ((u, z0), (u + L, z0), (u + L, z1), (u, z1))):
                lp[self.uv].uv = (uu / tile, vv / tile)
            u += L
        return u
    def cap(self, pts, z, slot):
        f = self.bm.faces.new([self.bm.verts.new((p.x, p.y, z)) for p in pts])
        f.material_index = self.mi(slot)
        for lp in f.loops: lp[self.uv].uv = (0, 0)
    def prism(self, pts, z0, z1, slot, tile, top='roof'):
        self.wall_ring(pts, z0, z1, slot, tile)
        if top: self.cap(pts, z1, top)
    def obj(self):
        bmesh.ops.remove_doubles(self.bm, verts=self.bm.verts, dist=1e-3)
        me = bpy.data.meshes.new('city'); self.bm.to_mesh(me); self.bm.free()
        o = bpy.data.objects.new('city', me); bpy.context.scene.collection.objects.link(o)
        for name in self.mats:
            m = bpy.data.materials.get('city.' + name) or bpy.data.materials.new('city.' + name)
            me.materials.append(m)
        return o


def rect(cx, cy, w, d, rot=0.0):
    c, s = math.cos(rot), math.sin(rot)
    return [Vector((cx + c * x - s * y, cy + s * x + c * y, 0)) for x, y in ((-w / 2, -d / 2), (w / 2, -d / 2), (w / 2, d / 2), (-w / 2, d / 2))]


def chamfer(cx, cy, w, d, k, rot=0.0):
    c, s = math.cos(rot), math.sin(rot)
    hw, hd = w / 2, d / 2
    pts = [(-hw + k, -hd), (hw - k, -hd), (hw, -hd + k), (hw, hd - k), (hw - k, hd), (-hw + k, hd), (-hw, hd - k), (-hw, -hd + k)]
    return [Vector((cx + c * x - s * y, cy + s * x + c * y, 0)) for x, y in pts]


def circle(cx, cy, r, n=20):
    return [Vector((cx + r * math.cos(2 * math.pi * k / n), cy + r * math.sin(2 * math.pi * k / n), 0)) for k in range(n)]


def scaled(pts, k):
    cx = sum(p.x for p in pts) / len(pts); cy = sum(p.y for p in pts) / len(pts)
    return [Vector((cx + (p.x - cx) * k, cy + (p.y - cy) * k, 0)) for p in pts]


def roof_kit(c, pts, z, hgt):
    """Roof details: parapet, plant rooms, a mast on the tallest."""
    cx = sum(p.x for p in pts) / len(pts); cy = sum(p.y for p in pts) / len(pts)
    inner = scaled(pts, 0.94)
    c.wall_ring(pts, z, z + 1.2, 'roof', 4.0); c.cap(pts, z + 0.02, 'roof_top')
    w = min((pts[0] - pts[1]).length, (pts[1] - pts[2]).length if len(pts) > 2 else 10)
    for k in range(rnd.randint(1, 3)):
        bw, bd, bh = rnd.uniform(0.2, 0.4) * w, rnd.uniform(0.2, 0.35) * w, rnd.uniform(3, 7)
        ox, oy = rnd.uniform(-0.2, 0.2) * w, rnd.uniform(-0.2, 0.2) * w
        c.prism(rect(cx + ox, cy + oy, bw, bd), z, z + bh, 'roof', 4.0, top='roof_top')


def tower(c, x, y, H, kind, rot):
    tile = lambda s: FAC_TILE[FAC_SLOTS.index(s)]
    if kind == 'setback':
        slot = rnd.choice(FAC_SLOTS[:4])
        w, d = rnd.uniform(28, 44), rnd.uniform(26, 40)
        tiers = rnd.choice((2, 3)); z = 0.0
        # base podium in a different facade
        pod = rect(x, y, w * 1.35, d * 1.3, rot)
        ph = STOREY * rnd.randint(3, 5)
        c.prism(pod, 0, ph, rnd.choice(FAC_SLOTS[:4]), tile(slot))
        z = ph
        for t in range(tiers):
            k = 1.0 - 0.17 * t
            pts = rect(x, y, w * k, d * k, rot)
            z1 = ph + (H - ph) * (t + 1) / tiers
            z1 = ph + round((z1 - ph) / STOREY) * STOREY
            c.wall_ring(pts, z, z1, slot, tile(slot))
            nxt = rect(x, y, w * (k - 0.17), d * (k - 0.17), rot) if t < tiers - 1 else None
            c.cap(pts, z1, 'roof_top')
            if nxt is None: roof_kit(c, pts, z1, H)
            z = z1
    elif kind == 'glass':
        w = rnd.uniform(30, 46); d = w * rnd.uniform(0.75, 1.0)
        pts = chamfer(x, y, w, d, w * rnd.uniform(0.12, 0.28), rot) if rnd.random() < 0.6 else circle(x, y, w / 2, 24)
        c.wall_ring(pts, 0, H * 0.93, 'glass', tile('glass'))
        top = scaled(pts, 0.8)
        # crown: sloped glass ring up to a smaller top
        n = len(pts)
        for i in range(n):
            a, b = pts[i], pts[(i + 1) % n]; a2, b2 = top[i], top[(i + 1) % n]
            f = c.bm.faces.new([c.bm.verts.new((a.x, a.y, H * 0.93)), c.bm.verts.new((b.x, b.y, H * 0.93)),
                                c.bm.verts.new((b2.x, b2.y, H)), c.bm.verts.new((a2.x, a2.y, H))])
            f.material_index = c.mi('glass')
            for lp in f.loops: lp[c.uv].uv = ((lp.vert.co.x - x + lp.vert.co.y - y) / 9.0 + 8.0, lp.vert.co.z / tile('glass'))
        roof_kit(c, top, H, H)
    elif kind == 'slab':
        slot = rnd.choice(FAC_SLOTS[:4])
        pts = rect(x, y, rnd.uniform(60, 90), rnd.uniform(16, 22), rot)
        c.prism(pts, 0, H, slot, tile(slot), top=None); roof_kit(c, pts, H, H)
    elif kind == 'landmark':
        # tapering supertall: glass shaft in stages, slim crown and a spire
        w = rnd.uniform(44, 54)
        z = 0.0; k = 1.0; stages = 4
        for s in range(stages):
            pts = chamfer(x, y, w * k, w * k * 0.92, w * k * 0.22, rot)
            z1 = H * (0.32 + 0.6 * (s + 1) / stages) if s < stages - 1 else H * 0.9
            c.wall_ring(pts, z, z1, 'glass', tile('glass'))
            k2 = k * 0.84
            nxt = chamfer(x, y, w * k2, w * k2 * 0.92, w * k2 * 0.22, rot)
            # setback ledge
            c.cap(pts, z1, 'roof_top')
            z = z1; k = k2
        crown = chamfer(x, y, w * k, w * k * 0.92, w * k * 0.22, rot)
        top = scaled(crown, 0.35)
        n = len(crown)
        for i in range(n):
            a, b = crown[i], crown[(i + 1) % n]; a2, b2 = top[i], top[(i + 1) % n]
            f = c.bm.faces.new([c.bm.verts.new((a.x, a.y, z)), c.bm.verts.new((b.x, b.y, z)),
                                c.bm.verts.new((b2.x, b2.y, H)), c.bm.verts.new((a2.x, a2.y, H))])
            f.material_index = c.mi('glass')
            for lp in f.loops: lp[c.uv].uv = ((lp.vert.co.x - x + lp.vert.co.y - y) / 9.0 + 8.0, lp.vert.co.z / tile('glass'))
        c.prism(scaled(top, 0.25), H, H + H * 0.12, 'roof', 4.0, top='roof_top')    # spire base
        c.prism(circle(x, y, 0.9, 8), H, H + H * 0.2, 'roof', 4.0, top='roof_top')     # spire


def build_city():
    c = City()
    placed = []; culled = [0]
    def free(x, y, rad):
        return all((x - px) ** 2 + (y - py) ** 2 > (rad + pr) ** 2 for px, py, pr in placed)
    # block grid (matches the city ground streets: 112 m pitch, 19 m streets)
    for bi in range(-2, 12):
        for bj in range(-12, 12):
            bx0 = 330 + bi * 112 + 19; by0 = -30 + bj * 112 + 19
            cxb, cyb = bx0 + 46.5, by0 + 46.5
            wgt = float(in_city(np.array(cxb), np.array(cyb)))
            if wgt < 0.6: continue
            dist = math.hypot(cxb - CITY_C[0], cyb - CITY_C[1])
            core = math.exp(-(dist / 330) ** 2)
            n = 1 if core > 0.55 else rnd.choice((1, 2, 2, 3))
            for k in range(n):
                x = cxb + (rnd.uniform(-22, 22) if n > 1 else rnd.uniform(-6, 6))
                y = cyb + (rnd.uniform(-22, 22) if n > 1 else rnd.uniform(-6, 6))
                H = (40 + 230 * core) * rnd.uniform(0.6, 1.25) + rnd.uniform(0, 30)
                H = round(H / STOREY) * STOREY
                kind = 'glass' if rnd.random() < 0.35 + 0.3 * core else ('setback' if H > 70 or rnd.random() < 0.5 else 'slab')
                rad = 26 if kind != 'slab' else 40
                if not free(x, y, rad): continue
                if not visible([(x + ox, y + oy, H) for ox, oy in ((0, 0), (-14, 0), (14, 0), (0, -14), (0, 14))]):
                    culled[0] += 1; continue
                tower(c, x, y, H, kind, rnd.choice((0.0, 0.0, math.pi / 2, rnd.uniform(-0.15, 0.15))))
                placed.append((x, y, rad))
    # landmarks: the skyline's peaks, near the centre, the tallest one most central
    for (x, y, H) in ((CITY_C[0] - 40, CITY_C[1] + 70, 330.0), (CITY_C[0] + 120, CITY_C[1] - 150, 285.0), (CITY_C[0] - 60, CITY_C[1] - 260, 250.0)):
        placed[:] = [p for p in placed if (p[0] - x) ** 2 + (p[1] - y) ** 2 > 60 ** 2]
        tower(c, x, y, H, 'landmark', rnd.uniform(-0.3, 0.3))
    print('city buildings', len(placed) + 3, 'not built (hidden from every camera)', culled[0])
    return c.obj()



# ------------------------------------------------------------------ export
def read_facade_tiles():
    p = os.path.join(ROOT, 'src', 'render', 'env', 'sceneryTextures.js')
    tiles = []
    with open(p) as f:
        for line in f:
            if line.strip().startswith('{ src:') and 'tile:' in line:
                tiles.append(float(line.split('tile:')[1].split(',')[0]))
    return tiles


def main():
    global FAC_TILE
    bpy.ops.wm.read_factory_settings(use_empty=True)
    FAC_TILE = read_facade_tiles()
    assert len(FAC_TILE) == len(FAC_SLOTS), FAC_TILE
    trees = place_trees()
    city = build_city()
    slot_of = lambda m: ((m.name.split('.', 1)[1] if m and '.' in m.name else 'roof'), (1, 1, 1))
    slots = meshpack.collect([city], slot_of, lambda p: p, q=16, uv_slots=tuple(FAC_SLOTS), uvq=2048)
    hdr, blob = meshpack.pack(slots, q=16, uv_slots=tuple(FAC_SLOTS), uvq=2048)
    to3 = lambda x, y, z: [round(x, 2), round(z, 2), round(-y, 2)]
    tjs = [to3(t[0], t[1], 0.0) + [0, round(t[3], 1), round(t[4], 2)] for t in trees]
    with open(OUT, 'w') as f:
        f.write('// GENERATED by tools/blender/scenery_build.py: do not edit.\n')
        f.write('// What the cameras can see outside the stadium: city towers (uv in facade tiles) and the\n')
        f.write('// cypresses round the plaza.\n')
        f.write(f'export const SCENERY_META = {json.dumps(hdr)};\n')
        f.write(f'export const SCENERY_B64 = "{base64.b64encode(blob).decode()}";\n')
        f.write('// trees: [x, y, z (three.js metres, base), species (0 cypress), height m, yaw]\n')
        f.write('export const TREES = ' + json.dumps(tjs, separators=(',', ':')) + ';\n')
    print('wrote', OUT, os.path.getsize(OUT) // 1000, 'KB; slots', [(p['slot'], p['nv'], p['ni'] // 3) for p in hdr['parts']])
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(HERE, 'models', 'scenery.blend'))


main()
