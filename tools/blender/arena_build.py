# TURBO PITCH: the DFH-style stadium around the Soccar field, built in Blender from code.
#
#   Blender --background --python tools/blender/arena_build.py -- [--bake] [--samples N] [--preview DIR]
#   (or .bl/bin/python tools/blender/arena_build.py [same flags])
#
# Builds tools/blender/models/arena_stadium.blend and exports src/render/env/stadiumMesh.js:
#   * the Soccar field shell (soccar_shell.py) for reference and baking (it is exported on its own);
#   * end podiums and goal housings behind the back walls, the plaza ground;
#   * the stand bowl: a lower tier, a concourse fascia, an upper tier, a back wall, all following a
#     rounded rectangle round the field; seat rows (seat backs in team / neutral section colours);
#   * the roof canopy over the upper tier with trusses, columns, an LED edge and floodlight banks;
#   * corner pylons and feather flags along the stand front;
#   * display mounts for the screens system (docs/arena-screens-contract.md): SCREEN.<kind>.<id>
#     planes for a jumbo at each end, ribbons on every fascia ring, LED boards in the wall's board
#     band (on the straight runs of the real wall, found from the shell) and towers at the corners;
#     their housings and bezels are modelled here, the display faces are not;
#   * crowd seats: one entry per seat (position, facing, baked sun / sky visibility).
# --bake  Cycles-bakes the lightmap of the static stadium (sun + sky of the arena preset, dfh_day,
#         bounce light and ambient occlusion) into src/render/env/stadiumMaps.js.
#
# Material names are "<slot>.<what>": the slot is the runtime material, the base colour becomes the
# vertex colour. Slots: concrete, seat, steel, roof, dark, glow (team LED: blue/orange/white colour),
# lamp (floodlight faces), flag. Frames: Blender metres, z up, orange goal at -y (soccar_shell.py).
import bpy, bmesh, math, sys, os, json, random, struct, base64
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
import soccar_shell as SS  # noqa: E402
import meshpack  # noqa: E402

ARGV = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
def arg(k, d=None):
    return ARGV[ARGV.index(k) + 1] if k in ARGV else d
FLAG = lambda k: k in ARGV
BLEND = os.path.join(HERE, 'models', 'arena_stadium.blend')
OUT_MESH = os.path.join(ROOT, 'src', 'render', 'env', 'stadiumMesh.js')
OUT_MAPS = os.path.join(ROOT, 'src', 'render', 'env', 'stadiumMaps.js')

# ------------------------------------------------------------------ numbers (metres)
X, Y = SS.X, SS.Y
GOAL_W, GOAL_H, GOAL_BACK = 8.93, 6.43, 60.0
BOARD_BAND = (3.05, 4.05)                # LED board band on the solid lower wall (shell.js)
# stand bowl: inner edge = rounded rectangle, half extents A (x) and B (y), corner radius R
A, B, R = 45.0, 64.5, 20.0
CORNER_SEGS = 10                          # chords per corner quarter (flat fascias for ribbon mounts)
# cross-section: distance d out from the inner edge, height z
# The ribbons fill their fascias, so they read from the pitch: the front one (1.8 m) clears the solid
# lower wall in front of it, the concourse one is 2.5 m, the roof edge one 2.3 m.
FRONT_RIB = (4.8, 6.6)                    # stand front ribbon
FRONT_TOP = 6.85                          # top of the stand front
LOWER = dict(d0=0.9, z0=7.05, rows=16, depth=0.86, rise=0.40)
CONC = dict(d=15.6, z1=16.6)              # concourse fascia (ribbon from just above the walkway to near the top)
UPPER = dict(d0=16.4, z0=16.9, rows=22, depth=0.82, rise=0.50)
BACK_D, BACK_TOP = 35.0, 31.0
ROOF = dict(d_front=13.0, z_front=35.0, d_back=38.0, z_back=37.5, thick=2.8)
SEAT_W = 0.56

random.seed(7)
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
COLL = {}
def coll(name):
    if name not in COLL:
        c = bpy.data.collections.new(name)
        scene.collection.children.link(c)
        COLL[name] = c
    return COLL[name]

# ------------------------------------------------------------------ materials
MATS = {}
def mat(name, rgb, emit=0.0, rough=0.6, metal=0.0):
    if name in MATS: return MATS[name]
    m = bpy.data.materials.new(name)
    m.diffuse_color = (*rgb, 1)
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*rgb, 1)
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metal
    if emit:
        b.inputs['Emission Color'].default_value = (*rgb, 1)
        b.inputs['Emission Strength'].default_value = emit
    MATS[name] = m
    return m

BLUE, ORANGE = (0.05, 0.3, 1.0), (1.0, 0.35, 0.04)
M = {
    'ground': mat('concrete.ground', (0.36, 0.37, 0.38), rough=0.9),
    'concrete': mat('concrete.light', (0.62, 0.63, 0.65), rough=0.85),
    'riser': mat('concrete.riser', (0.46, 0.47, 0.5), rough=0.85),
    'podium': mat('concrete.podium', (0.2, 0.21, 0.24), rough=0.7),
    'seat_blue': mat('seat.blue', (0.07, 0.2, 0.62), rough=0.5),
    'seat_orange': mat('seat.orange', (0.75, 0.25, 0.04), rough=0.5),
    'seat_grey': mat('seat.grey', (0.3, 0.32, 0.36), rough=0.5),
    'seat_white': mat('seat.white', (0.72, 0.74, 0.78), rough=0.5),
    'steel': mat('steel.white', (0.8, 0.82, 0.85), rough=0.35, metal=0.7),
    'steel_dark': mat('steel.dark', (0.16, 0.17, 0.2), rough=0.4, metal=0.6),
    'roof': mat('roof.membrane', (0.86, 0.87, 0.89), rough=0.6),
    'roof_under': mat('roof.under', (0.52, 0.55, 0.6), rough=0.6),
    'dark': mat('dark.fascia', (0.035, 0.04, 0.055), rough=0.45, metal=0.3),
    'bezel': mat('dark.bezel', (0.02, 0.022, 0.026), rough=0.4, metal=0.5),
    'glow_blue': mat('glow.blue', BLUE, emit=8),
    'glow_orange': mat('glow.orange', ORANGE, emit=8),
    'glow_white': mat('glow.white', (1, 1, 1), emit=8),
    'lamp': mat('lamp.face', (1.0, 0.96, 0.88), emit=30),
    'flag_blue': mat('flag.blue', BLUE),
    'flag_orange': mat('flag.orange', ORANGE),
    'tree': mat('tree.cypress', (0.03, 0.075, 0.03), rough=0.9),
    'tree_dark': mat('tree.cypress_dark', (0.02, 0.05, 0.025), rough=0.9),
    'trunk': mat('tree.trunk', (0.12, 0.08, 0.05), rough=0.9),
}
BAKED_SLOTS = ('concrete', 'seat', 'steel', 'roof', 'dark')


class Builder:
    """bmesh with per-face materials (index into this object's material list). Every face also gets
    a 'seg' id: lightmap uv islands are cut where it changes (a few quads of a strip, or one face)."""
    SEG = [0]
    def __init__(self, name, collection='stadium'):
        self.name, self.collection = name, collection
        self.bm = bmesh.new(); self.mats = []
        self.seg = self.bm.faces.layers.int.new('seg')
    @staticmethod
    def new_seg(n=1):
        s = Builder.SEG[0]; Builder.SEG[0] += n
        return s
    def mi(self, m):
        if m not in self.mats: self.mats.append(m)
        return self.mats.index(m)
    def face(self, pts, m):
        f = self.bm.faces.new([self.bm.verts.new(p) for p in pts]); f.material_index = self.mi(m)
        f[self.seg] = Builder.new_seg()
        return f
    def quad_strip(self, a, b, m, closed=True, mfn=None):
        """Bridge two point rows of equal length with quads (front face: a -> b is 'up' / 'out'
        seen with the row running counter-clockwise)."""
        n = len(a)
        va = [self.bm.verts.new(p) for p in a]; vb = [self.bm.verts.new(p) for p in b]
        base = Builder.new_seg(n // 4 + 2)
        for i in range(n if closed else n - 1):
            j = (i + 1) % n
            mm = mfn((a[i] + a[j]) * 0.5) if mfn else m
            f = self.bm.faces.new((va[i], vb[i], vb[j], va[j])); f.material_index = self.mi(mm)
            f[self.seg] = base + i // 4
    def box(self, c, size, m, skip=()):
        """skip: faces to leave out, of 'bottom', 'top', '-y', '+y', '-x', '+x'."""
        hx, hy, hz = size[0] / 2, size[1] / 2, size[2] / 2
        P = [c + Vector((sx * hx, sy * hy, sz * hz)) for sz in (-1, 1) for sy in (-1, 1) for sx in (-1, 1)]
        for name, q in zip(('bottom', 'top', '-y', '+y', '-x', '+x'),
                           ((0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5))):
            if name not in skip: self.face([P[i] for i in q], m)
    def obj(self):
        bmesh.ops.remove_doubles(self.bm, verts=self.bm.verts, dist=1e-4)
        me = bpy.data.meshes.new(self.name)
        self.bm.to_mesh(me); self.bm.free()
        for m in self.mats: me.materials.append(m)
        o = bpy.data.objects.new(self.name, me)
        coll(self.collection).objects.link(o)
        return o


# ------------------------------------------------------------------ the bowl path
def bowl_ring(d, z, step=4.0):
    """Closed ring at distance d outside the bowl's inner edge, height z: [(point, outward normal,
    corner index or -1)]. Corners are chords (CORNER_SEGS per quarter, the same angles at every d, so
    rings stay parallel); straights are split every ~step metres (the same split at every d). Starts
    at the middle of the +x side and runs counter-clockwise."""
    out = []
    a, b, r = A - R, B - R, R + d
    ns_y = max(2, 2 * round(b / step)); ns_x = max(1, round(2 * a / step))
    def straight(p0, p1, n, nrm):
        for k in range(n):
            out.append((p0.lerp(p1, k / n), nrm, -1))
    def corner(cx, cy, a0, ci):
        for k in range(CORNER_SEGS):
            ang = a0 + (k / CORNER_SEGS) * math.pi / 2
            nrm = Vector((math.cos(ang), math.sin(ang), 0))
            out.append((Vector((cx, cy, z)) + nrm * r, nrm, ci))
    half = ns_y // 2
    straight(Vector((a + r, 0, z)), Vector((a + r, b, z)), half, Vector((1, 0, 0)))
    corner(a, b, 0.0, 0)
    straight(Vector((a, b + r, z)), Vector((-a, b + r, z)), ns_x, Vector((0, 1, 0)))
    corner(-a, b, math.pi / 2, 1)
    straight(Vector((-a - r, b, z)), Vector((-a - r, -b, z)), ns_y, Vector((-1, 0, 0)))
    corner(-a, -b, math.pi, 2)
    straight(Vector((-a, -b - r, z)), Vector((a, -b - r, z)), ns_x, Vector((0, -1, 0)))
    corner(a, -b, 1.5 * math.pi, 3)
    straight(Vector((a + r, -b, z)), Vector((a + r, 0, z)), half, Vector((1, 0, 0)))
    return out

def pts(ring): return [p for p, _, _ in ring]


def section_colour(p):
    """Seat colours: the ends and corners in the team colour, the sides in grey / white sections."""
    if abs(p.y) > B - R + 4: return M['seat_orange'] if p.y < 0 else M['seat_blue']
    sec = int((p.y + 200) // 9.0)
    return M['seat_grey'] if sec % 2 else M['seat_white']


# ------------------------------------------------------------------ stands
def build_stands(seats):
    st = Builder('stands')
    # stand front: from the ground to FRONT_TOP, a dark band (the front ribbon) near the top
    g = [bowl_ring(0, z) for z in (0.0, FRONT_RIB[0] - 0.1, FRONT_RIB[0], FRONT_RIB[1], FRONT_TOP)]
    for (r0, r1), m in zip(zip(g, g[1:]), (M['podium'], M['steel'], M['bezel'], M['steel'])):
        st.quad_strip(pts(r0), pts(r1), m)
    rings = {'front': (0.0, FRONT_RIB[0], FRONT_RIB[1])}
    st.quad_strip(pts(g[-1]), pts(bowl_ring(LOWER['d0'], FRONT_TOP)), M['concrete'])

    def tier(T, name, z_start):
        z = T['z0']; d = T['d0']
        st.quad_strip(pts(bowl_ring(d, z_start)), pts(bowl_ring(d, z)), M['riser'])
        prev = bowl_ring(d, z)
        for row in range(T['rows']):
            d1 = d + T['depth']
            tread = bowl_ring(d1, z)
            st.quad_strip(pts(prev), pts(tread), M['concrete'])
            # seat backs: a slanted strip at the back of the tread, facing the pitch
            sb0 = bowl_ring(d + T['depth'] * 0.62, z + 0.02); sb1 = bowl_ring(d + T['depth'] * 0.74, z + 0.5)
            st.quad_strip(pts(sb0), pts(sb1), None, mfn=section_colour)
            seat_row(seats, d + T['depth'] * 0.42, z, name, row)
            z1 = z + T['rise']
            riser = bowl_ring(d1, z1)
            st.quad_strip(pts(tread), pts(riser), M['riser'])
            prev = riser; d = d1; z = z1
        return d, z
    d, z = tier(LOWER, 'lower', FRONT_TOP)
    # walkway, then the concourse fascia (the mid ribbon)
    w = bowl_ring(CONC['d'], z)
    st.quad_strip(pts(bowl_ring(d, z)), pts(w), M['concrete'])
    c = [w] + [bowl_ring(CONC['d'], zz) for zz in (z + 0.25, z + 0.35, CONC['z1'] - 0.3, CONC['z1'])]
    for (r0, r1), m in zip(zip(c, c[1:]), (M['dark'], M['steel'], M['bezel'], M['steel'])):
        st.quad_strip(pts(r0), pts(r1), m)
    rings['mid'] = (CONC['d'], z + 0.35, CONC['z1'] - 0.3)
    st.quad_strip(pts(c[-1]), pts(bowl_ring(UPPER['d0'], CONC['z1'])), M['concrete'])
    d, z = tier(UPPER, 'upper', CONC['z1'])
    # back walkway + back wall up under the roof, and a plain outer face down to the ground
    bw = bowl_ring(BACK_D, z)
    st.quad_strip(pts(bowl_ring(d, z)), pts(bw), M['concrete'])
    st.quad_strip(pts(bw), pts(bowl_ring(BACK_D, BACK_TOP)), M['dark'])
    st.quad_strip(pts(bowl_ring(BACK_D, BACK_TOP)), pts(bowl_ring(BACK_D + 0.6, BACK_TOP)), M['steel_dark'])
    st.quad_strip(pts(bowl_ring(BACK_D + 0.6, BACK_TOP)), pts(bowl_ring(BACK_D + 0.6, 0.0)), M['riser'])
    return st.obj(), rings


def seat_row(seats, d, z, tier, row):
    ring = bowl_ring(d, z)
    n = len(ring)
    for i in range(n):
        p0, n0, _ = ring[i]; p1, n1, _ = ring[(i + 1) % n]
        k = max(1, int((p1 - p0).length / SEAT_W))
        for j in range(k):
            t = (j + 0.5) / k
            seats.append((p0.lerp(p1, t), n0.lerp(n1, t).normalized(), tier, row))


def beam(bd, a, b, w, side, m):
    """Square beam of width w from a to b (side: a vector roughly across it)."""
    ax = (b - a).normalized()
    s = side - ax * side.dot(ax)
    if s.length < 1e-6: s = ax.orthogonal()
    s = s.normalized() * (w / 2)
    u = ax.cross(s).normalized() * (w / 2)
    c = [s + u, -s + u, -s - u, s - u]
    ra = [a + v for v in c]; rb = [b + v for v in c]
    for i in range(4):
        j = (i + 1) % 4
        bd.face((ra[i], ra[j], rb[j], rb[i]), m)


# ------------------------------------------------------------------ roof
def build_roof():
    rf = Builder('roof')
    df, zf, db, zb, th = ROOF['d_front'], ROOF['z_front'], ROOF['d_back'], ROOF['z_back'], ROOF['thick']
    rf.quad_strip(pts(bowl_ring(df, zf)), pts(bowl_ring(db, zb)), M['roof'])                     # membrane
    rf.quad_strip(pts(bowl_ring(db, zb - th * 0.6)), pts(bowl_ring(df, zf - th)), M['roof_under'])
    # front edge: white LED line, the roof ribbon's bezel band, steel cap
    e = [bowl_ring(df, z) for z in (zf - th, zf - th + 0.15, zf - 0.3, zf)]
    for (r0, r1), m in zip(zip(e, e[1:]), (M['glow_white'], M['bezel'], M['steel'])):
        rf.quad_strip(pts(r0), pts(r1), m)
    rf.quad_strip(pts(bowl_ring(db, zb)), pts(bowl_ring(db, zb - th * 0.6)), M['steel'])
    # trusses under the roof + back columns
    ring_f = bowl_ring(df, 0); ring_b = bowl_ring(db - 0.5, 0)
    for i, ((pf, nf, ci), (pb, nb, _)) in enumerate(zip(ring_f, ring_b)):
        if ci < 0 and i % 2: continue
        tang = Vector((-nf.y, nf.x, 0))
        p_front = Vector((pf.x, pf.y, zf - th)); p_back = Vector((pb.x, pb.y, zb - th * 0.6))
        p_mid = p_front.lerp(p_back, 0.45) - Vector((0, 0, 1.6))
        p_low = p_back - Vector((0, 0, 3.0))
        for a, b in ((p_back, p_front), (p_low, p_mid), (p_mid, p_front)):
            beam(rf, a, b, 0.3, tang, M['steel'])
        beam(rf, Vector((pb.x, pb.y, BACK_TOP)), p_back, 0.7, tang, M['steel'])
    return rf.obj()


# ------------------------------------------------------------------ floodlight banks under the roof edge
def build_floodlights():
    fl = Builder('floodlights')
    lamps = []
    ring = bowl_ring(ROOF['d_front'] - 0.9, ROOF['z_front'] - ROOF['thick'] - 1.2)
    for i, (p, nrm, ci) in enumerate(ring):
        if i % 3: continue
        aim = (Vector((0, 0, 0)) - p).normalized()
        yaw = math.atan2(aim.y, aim.x); tilt = math.asin(max(-1.0, min(1.0, aim.z)))
        Rm = Matrix.Rotation(yaw, 3, 'Z') @ Matrix.Rotation(-tilt, 3, 'Y')
        P = lambda x, y, z: p + Rm @ Vector((x, y, z))
        W, Hh = 4.2, 1.7
        back = [P(-0.4, sy * W / 2, sz * Hh / 2) for sz in (-1, 1) for sy in (-1, 1)]
        front = [P(0.0, sy * W / 2, sz * Hh / 2) for sz in (-1, 1) for sy in (-1, 1)]
        fl.face([back[k] for k in (1, 0, 2, 3)], M['steel_dark'])
        for a_, b_ in ((0, 1), (1, 3), (3, 2), (2, 0)):
            fl.face((back[a_], back[b_], front[b_], front[a_]), M['steel_dark'])
        fl.face([front[k] for k in (0, 1, 3, 2)], M['bezel'])
        for r in range(2):
            for c in range(4):
                cy = (c - 1.5) * 1.0; cz = (r - 0.5) * 0.8
                fl.face([P(0.02, cy + sy * 0.42, cz + sz * 0.33) for sy, sz in ((-1, -1), (1, -1), (1, 1), (-1, 1))], M['lamp'])
        beam(fl, P(-0.2, 0, Hh / 2), Vector((p.x, p.y, ROOF['z_front'] - ROOF['thick'])), 0.2, Vector((-nrm.y, nrm.x, 0)), M['steel_dark'])
        lamps.append((P(0.05, 0, 0), aim))
    return fl.obj(), lamps


# ------------------------------------------------------------------ ground, end podiums, goal housings
def build_ground():
    gb = Builder('ground')
    outer = bowl_ring(0.0, -0.02)
    # plaza out to the stand front (a fan from the centre; the pitch covers the middle)
    c = Vector((0, 0, -0.02))
    for i in range(len(outer)):
        gb.face((c, outer[i][0], outer[(i + 1) % len(outer)][0]), M['ground'])
    for sy in (-1, 1):
        # end podiums between the back walls and the end stands, low enough to hide behind the walls
        y0, y1 = Y + 0.05, B + 0.2
        for sx in (-1, 1):
            x0, x1 = GOAL_W + 1.6, A + 0.2
            gb.box(Vector((sx * (x0 + x1) / 2, sy * (y0 + y1) / 2, 2.0)), (x1 - x0, y1 - y0, 4.0), M['podium'])
        # goal housing round the goal interior (its roof shows through the glass). Open at the front:
        # the back wall closes it round the goal mouth, and the goal must stay see-through
        gb.box(Vector((0, sy * (Y + 0.05 + (GOAL_BACK + 1.5 - Y) / 2), 3.75)), (2 * (GOAL_W + 1.6), GOAL_BACK + 1.5 - Y - 0.1, 7.5), M['podium'],
               skip=('bottom', '-y' if sy > 0 else '+y'))
        z = 7.45
        gb.face([Vector((-GOAL_W - 1.6, sy * (Y + 0.04), z - 0.25)), Vector((GOAL_W + 1.6, sy * (Y + 0.04), z - 0.25)),
                 Vector((GOAL_W + 1.6, sy * (Y + 0.04), z)), Vector((-GOAL_W - 1.6, sy * (Y + 0.04), z))][::(-sy)],
                M['glow_orange' if sy < 0 else 'glow_blue'])
    return gb.obj()


# ------------------------------------------------------------------ feather flags along the stand front
def build_flags():
    fb = Builder('flags')
    ring = bowl_ring(0.45, FRONT_TOP)
    uv = []
    for i, (p, nrm, ci) in enumerate(ring):
        if i % 2: continue
        tang = Vector((-nrm.y, nrm.x, 0))
        m = M['flag_orange'] if p.y < 0 else M['flag_blue']
        beam(fb, p, p + Vector((0, 0, 4.6)), 0.06, tang, M['steel'])
        rows = []
        for k in range(7):
            t = k / 6
            h = 0.4 + 4.0 * t
            wdt = 0.9 * math.sin(math.pi * min(1.0, 0.25 + t * 0.85)) + 0.15
            rows.append((p + Vector((0, 0, h)), p + Vector((0, 0, h - 0.25 * (1 - t))) + tang * wdt, t))
        for k in range(6):
            f = fb.face((rows[k][0], rows[k][1], rows[k + 1][1], rows[k + 1][0]), m)
            uv.append((f, [(0, rows[k][2]), (1, rows[k][2]), (1, rows[k + 1][2]), (0, rows[k + 1][2])]))
    # uv: u across the blade (0 at the pole), v up it: the runtime waves the blade by u
    lay = fb.bm.loops.layers.uv.new('uv')
    for f, cs in uv:
        for lp, c in zip(f.loops, cs): lp[lay].uv = c
    return fb.obj()


# ------------------------------------------------------------------ screens: mounts + housings
MOUNTS = []
def mount(kind, mid, center, normal, up, width, height, housing=None, depth=0.35, bezel=0.12):
    """SCREEN.<kind>.<id>: a plane (local +Z = normal, +Y = up), optionally with a bezel + box."""
    n = normal.normalized(); u = (up - n * up.dot(n)).normalized(); r = u.cross(n)
    name = f'SCREEN.{kind}.{mid}'
    me = bpy.data.meshes.new(name)
    hw, hh = width / 2, height / 2
    me.from_pydata([(-hw, -hh, 0), (hw, -hh, 0), (hw, hh, 0), (-hw, hh, 0)], [], [(0, 1, 2, 3)])
    o = bpy.data.objects.new(name, me)
    Mx = Matrix((r, u, n)).transposed().to_4x4(); Mx.translation = center
    o.matrix_world = Mx
    coll('screens').objects.link(o)
    MOUNTS.append(dict(id=mid, kind=kind, center=center.copy(), normal=n.copy(), up=u.copy(), width=width, height=height))
    if housing is not None:
        c = center - n * 0.01
        P = lambda x, y, z=0.0: c + r * x + u * y - n * z
        hw2, hh2 = hw + bezel, hh + bezel
        outer = [P(-hw2, -hh2), P(hw2, -hh2), P(hw2, hh2), P(-hw2, hh2)]
        inner = [P(-hw, -hh), P(hw, -hh), P(hw, hh), P(-hw, hh)]
        for i in range(4):
            j = (i + 1) % 4
            housing.face((outer[i], outer[j], inner[j], inner[i]), M['bezel'])
        housing.face(inner, M['bezel'])                       # dark unlit panel until the screens draw
        back = [P(-hw2, -hh2, depth), P(hw2, -hh2, depth), P(hw2, hh2, depth), P(-hw2, hh2, depth)]
        for i in range(4):
            j = (i + 1) % 4
            housing.face((outer[j], outer[i], back[i], back[j]), M['steel_dark'])
        housing.face(back[::-1], M['steel_dark'])
    return o


def ribbon_mounts(ring_d, z0, z1, tag):
    """One ribbon mount per flat run of a fascia ring (corner chords; straights split in two)."""
    ring = bowl_ring(ring_d, (z0 + z1) / 2, step=1e9)
    n = len(ring)
    k = 0
    for i in range(n):
        p0 = ring[i][0]; p1 = ring[(i + 1) % n][0]
        L = (p1 - p0).length
        if L < 1.0: continue
        d = (p1 - p0).normalized()
        nrm = Vector((d.y, -d.x, 0))
        if nrm.dot(-(p0 + p1)) < 0: nrm = -nrm                # towards the pitch
        k += 1
        mount('ribbon', f'{tag}_{k:02d}', (p0 + p1) / 2 + nrm * 0.002, nrm, Vector((0, 0, 1)), L - 0.04, z1 - z0)


def board_mounts(shell):
    """LED boards all round the wall's board band (from the real wall's section). Mounts are flat, so
    the band is split into chords that stay within BOARD_TOL of the wall: long straight runs become
    ~11 m panels with a 0.3 m gap (each shows whole ads), and the curved corners become short chords
    butted together (`curve_NN`, the screens draw them as one continuous band). Never across a goal
    mouth."""
    BOARD_TOL, PANEL = 0.03, 11.0
    zc = sum(BOARD_BAND) / 2
    h = BOARD_BAND[1] - BOARD_BAND[0] - 0.12
    P = [Vector((p.x, p.y, zc)) for l in SS.section(shell, zc) for p in l]
    P = [p for p in P if not (abs(p.y) > Y + 0.02)]           # not inside the goals
    P.sort(key=lambda p: math.atan2(p.y, p.x) % (2 * math.pi))
    clean = [P[0]]
    for p in P[1:]:
        if (p - clean[-1]).length > 0.02: clean.append(p)
    # the goal mouth is open: the wall either side of it is collinear, but no board may span the gap
    def across_mouth(p, q):
        m = (p + q) / 2
        return abs(m.y) > Y - 0.5 and abs(m.x) < GOAL_W + 0.3
    def flat(i, j):
        a, b = clean[i], clean[j]
        dd = (b - a).normalized()
        return all(((q - a) - dd * (q - a).dot(dd)).length < BOARD_TOL for q in clean[i:j + 1])
    n = len(clean)
    # closed loop: start just after a goal mouth so no chord wraps across one
    start = next(i for i in range(n) if across_mouth(clean[i], clean[(i + 1) % n])) + 1
    order = clean[start:] + clean[:start]
    clean = order
    chords, i = [], 0
    while i < n - 1:
        if across_mouth(clean[i], clean[i + 1]): i += 1; continue
        j = i + 1
        while j + 1 < n and not across_mouth(clean[j], clean[j + 1]) and flat(i, j + 1): j += 1
        chords.append((clean[i], clean[j]))
        i = j
    kp = kc = 0
    for a, b in chords:
        L = (b - a).length
        if L < 0.6: continue
        dd = (b - a).normalized()
        nrm = Vector((-dd.y, dd.x, 0))
        if nrm.dot(-(a + b)) < 0: nrm = -nrm
        if L >= 4.0:
            cnt = max(1, round(L / PANEL)); seg = L / cnt
            for s in range(cnt):
                kp += 1
                c = a + dd * (seg * (s + 0.5))
                mount('board', f'wall_{kp:02d}', Vector((c.x, c.y, zc)) - nrm * 0.003, nrm, Vector((0, 0, 1)), seg - 0.3, h)
        else:
            kc += 1
            c = (a + b) / 2
            mount('board', f'curve_{kc:02d}', Vector((c.x, c.y, zc)) - nrm * 0.003, nrm, Vector((0, 0, 1)), L - 0.02, h)
    return chords


def build_screens(shell, rings):
    hs = Builder('screen_housings')
    for sy, tag in ((-1, 'orange_end'), (1, 'blue_end')):
        d = ROOF['d_front'] - 1.6
        c = Vector((0, sy * (B + d), ROOF['z_front'] - ROOF['thick'] - 0.6 - 4.6))
        mount('jumbo', tag, c, Vector((0, -sy, 0)), Vector((0, 0, 1)), 16.0, 9.0, housing=hs, depth=0.9, bezel=0.35)
        for sx in (-1, 1):
            beam(hs, c + Vector((sx * 6.0, sy * 0.45, 4.85)), Vector((sx * 6.0, sy * (B + d + 0.45), ROOF['z_front'] - ROOF['thick'])),
                 0.18, Vector((1, 0, 0)), M['steel_dark'])
    for ci, (sx, sy) in enumerate(((1, 1), (-1, 1), (-1, -1), (1, -1))):
        dirn = Vector((sx, sy, 0)).normalized()
        cc = Vector((sx * (A - R), sy * (B - R), 0)) + dirn * (R - 1.4)
        mount('tower', ['ne', 'nw', 'sw', 'se'][ci], Vector((cc.x, cc.y, FRONT_TOP + 5.2)), -dirn, Vector((0, 0, 1)), 2.4, 9.0,
              housing=hs, depth=0.8, bezel=0.18)
        beam(hs, Vector((cc.x, cc.y, 0)) + dirn * 0.6, Vector((cc.x, cc.y, FRONT_TOP + 0.6)) + dirn * 0.6, 1.2, Vector((-dirn.y, dirn.x, 0)), M['steel_dark'])
    for tag, (d, z0, z1) in rings.items():
        ribbon_mounts(d, z0, z1, tag)
    ribbon_mounts(ROOF['d_front'], ROOF['z_front'] - ROOF['thick'] + 0.15, ROOF['z_front'] - 0.3, 'roof')
    board_mounts(shell)
    return hs.obj()


# ------------------------------------------------------------------ crowd seats: baked visibility
def crowd_light(seats, objs, sun_dir):
    """Per seat: sun visibility (0/1 from the head) and sky visibility (fraction of 16 upward rays)."""
    verts, polys = [], []
    see_through = {'shell.glass', 'shell.goal_net', 'shell.ceiling'}   # as in the bake
    for o in objs:
        M4 = o.matrix_world; base = len(verts)
        mats = [m.name if m else '' for m in o.data.materials]
        verts += [M4 @ v.co for v in o.data.vertices]
        polys += [[base + i for i in p.vertices] for p in o.data.polygons
                  if not (mats and mats[p.material_index] in see_through)]
    tree = BVHTree.FromPolygons(verts, polys, epsilon=0.0)
    dirs = []
    for k in range(16):
        a = k * 2.399963; zc = 0.15 + 0.85 * ((k + 0.5) / 16)
        r = math.sqrt(1 - zc * zc)
        dirs.append(Vector((math.cos(a) * r, math.sin(a) * r, zc)))
    out = []
    for p, nrm, tier, row in seats:
        head = p + Vector((0, 0, 1.15))
        sun = tree.ray_cast(head + sun_dir * 0.3, sun_dir, 400)[0] is None
        sky = sum(1 for d in dirs if tree.ray_cast(head + d * 0.3, d, 400)[0] is None) / len(dirs)
        out.append((sun, sky))
    return out


def export_crowd(seats, light):
    """int16 x, y, z (q = 128 per m, Blender frame) for every seat, then per seat uint8 facing
    (0..255 = 0..2pi, Blender frame), uint8 sun (0/255), uint8 sky (0..255), uint8 kind (bit 0: upper
    tier, bits 1-2: 0 side, 1 orange end, 2 blue end)."""
    q = 128
    pos = bytearray(); attr = bytearray()
    for (p, nrm, tier, row), (sun, sky) in zip(seats, light):
        face = math.atan2(-nrm.y, -nrm.x) % (2 * math.pi)
        side = 1 if p.y < -(B - R) else 2 if p.y > (B - R) else 0
        pos += struct.pack('<3h', round(p.x * q), round(p.y * q), round(p.z * q))
        attr += bytes((round(face / (2 * math.pi) * 255) % 256, 255 if sun else 0, round(sky * 255), (1 if tier == 'upper' else 0) | (side << 1)))
    while len(pos) % 4: pos.append(0)
    return {'n': len(seats), 'q': q, 'attrOff': len(pos)}, bytes(pos) + bytes(attr)



# ------------------------------------------------------------------ cypress trees round the stadium
def build_trees():
    """Tall Mediterranean cypresses in a loose ring outside the bowl (their tops show over the roof)."""
    tb = Builder('trees')
    rnd = random.Random(11)
    ring = bowl_ring(BACK_D + 9.0, 0.0, step=7.0)
    for i, (p, nrm, ci) in enumerate(ring):
        for k in range(2 if ci < 0 else 1):
            q = p + nrm * (rnd.uniform(0, 14) + k * 9) + Vector((-nrm.y, nrm.x, 0)) * rnd.uniform(-2.5, 2.5)
            h = rnd.uniform(30, 46); r = h * rnd.uniform(0.085, 0.11)
            dark = rnd.random() < 0.5
            m = M['tree_dark'] if dark else M['tree']
            segs, rings_ = 6, 7
            prev = None
            for j in range(rings_ + 1):
                t = j / rings_
                z = q.z + h * t
                rad = r * (math.sin(math.pi * min(1.0, 0.12 + t * 0.95)) ** 0.8) * (1.0 + 0.12 * math.sin(j * 2.1 + i))
                cur = [q + Vector((math.cos(a) * rad, math.sin(a) * rad, h * t)) for a in [2 * math.pi * s / segs + j * 0.4 for s in range(segs)]]
                if prev:
                    for s in range(segs):
                        s2 = (s + 1) % segs
                        tb.face((prev[s], prev[s2], cur[s2], cur[s]), m)
                prev = cur
            tb.face(prev[::-1], m)
            beam(tb, q - Vector((0, 0, 0.5)), q + Vector((0, 0, h * 0.1)), r * 0.25, Vector((1, 0, 0)), M['trunk'])
    return tb.obj()


# ------------------------------------------------------------------ lightmap bake (Cycles)
LM_SIZE = 2048
# Cycles' light-only diffuse bake is irradiance / pi (what a white diffuse surface would show). The
# lightmap stores that / LM_MAX as sRGB 8 bit; three.js wants irradiance (it divides by pi itself), so
# the runtime uses lightMapIntensity = LIGHTMAP_MAX * pi.
LM_MAX = 1.4


def load_preset():
    import subprocess
    env = dict(os.environ, PATH=os.path.expanduser('~/.local/node/bin') + ':' + os.environ.get('PATH', ''))
    out = subprocess.run(['node', os.path.join(ROOT, 'tools', 'arena', 'dump_preset.mjs')], cwd=ROOT, env=env, capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


def srgb_hex(h):
    c = [((h >> s) & 255) / 255 for s in (16, 8, 0)]
    return [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c]


def setup_bake_scene(preset, shell, samples):
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    prefs = bpy.context.preferences.addons['cycles'].preferences
    try:
        prefs.compute_device_type = 'METAL'; prefs.get_devices()
        for d in prefs.devices: d.use = True
        sc.cycles.device = 'GPU'
    except Exception as e:
        print('bake: GPU unavailable, CPU', e)
    sc.cycles.samples = samples
    sc.cycles.use_denoising = False
    sc.cycles.max_bounces = 4; sc.cycles.diffuse_bounces = 3
    # sun: the preset's key light (sim azimuth/elevation; Blender y = -sim y)
    k = preset['key']
    az, el = math.radians(k['azimuth']), math.radians(k['elevation'])
    d = Vector((math.cos(el) * math.cos(az), -math.cos(el) * math.sin(az), math.sin(el)))
    sun = bpy.data.lights.new('sun', 'SUN'); sun.energy = k['intensity']; sun.angle = math.radians(1.2)
    sun.color = srgb_hex(k['color'])
    so = bpy.data.objects.new('sun', sun); sc.collection.objects.link(so)
    so.rotation_euler = (-d).to_track_quat('-Z', 'Y').to_euler()
    # sky: the preset's gradient, scaled so its irradiance on an open floor matches the preset's
    # ambient (sky colour * intensity): three.js and Cycles then agree on open surfaces, and the bake
    # adds what three.js can't do: sky occlusion and bounce light
    s = preset['sky']
    zen, mid, hor, below = (srgb_hex(s[k_]) for k_ in ('zenith', 'mid', 'horizon', 'below'))
    amb = srgb_hex(preset['ambient']['sky']); ai = preset['ambient']['intensity']
    def grad(z):
        if z < 0: return below
        cs = [(0.0, hor), (0.25, mid), (1.0, zen)]
        for (z0, c0), (z1, c1) in zip(cs, cs[1:]):
            if z <= z1:
                t = (z - z0) / (z1 - z0); return [a + (b - a) * t for a, b in zip(c0, c1)]
        return zen
    # cosine-weighted average of the upper hemisphere's luminance
    acc = 0.0; wsum = 0.0
    for i in range(200):
        z = (i + 0.5) / 200
        c = grad(z); acc += (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) * z; wsum += z
    lum = acc / wsum
    target = (0.2126 * amb[0] + 0.7152 * amb[1] + 0.0722 * amb[2]) * ai / math.pi
    strength = target / max(lum, 1e-6)
    w = bpy.data.worlds.new('sky'); sc.world = w
    w.use_nodes = True
    nt = w.node_tree; nt.nodes.clear()
    tc = nt.nodes.new('ShaderNodeTexCoord'); sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    ramp = nt.nodes.new('ShaderNodeValToRGB'); bg = nt.nodes.new('ShaderNodeBackground'); out = nt.nodes.new('ShaderNodeOutputWorld')
    nt.links.new(tc.outputs['Generated'], sep.inputs[0])
    mr = nt.nodes.new('ShaderNodeMapRange'); mr.inputs['From Min'].default_value = -1; mr.inputs['From Max'].default_value = 1
    nt.links.new(sep.outputs['Z'], mr.inputs['Value']); nt.links.new(mr.outputs['Result'], ramp.inputs['Fac'])
    els = ramp.color_ramp.elements
    els[0].position = 0.45; els[0].color = (*below, 1)
    els[1].position = 1.0; els[1].color = (*zen, 1)
    for pos, c in ((0.5, hor), (0.625, mid)):
        e = els.new(pos); e.color = (*c, 1)
    nt.links.new(ramp.outputs['Color'], bg.inputs['Color']); bg.inputs['Strength'].default_value = strength
    nt.links.new(bg.outputs['Background'], out.inputs['Surface'])
    print('bake: sky strength', round(strength, 4))
    # the glass and the goal nets don't block light in the bake
    for m in shell.data.materials:
        if m.name in ('shell.glass', 'shell.goal_net', 'shell.ceiling'):
            m.use_nodes = True
            t = m.node_tree; t.nodes.clear()
            tr = t.nodes.new('ShaderNodeBsdfTransparent'); o = t.nodes.new('ShaderNodeOutputMaterial')
            t.links.new(tr.outputs[0], o.inputs['Surface'])


def unwrap_lightmap(baked):
    """Lightmap uvs ('lm') for the joined static stadium: islands cut where the face 'seg' id changes
    (strips in runs of four quads, single faces elsewhere), unwrapped flat and packed at an even texel
    density."""
    me = baked.data
    me.uv_layers.new(name='lm')
    me.uv_layers.active = me.uv_layers['lm']
    bm = bmesh.new(); bm.from_mesh(me)
    seg = bm.faces.layers.int.get('seg')
    for e in bm.edges:
        lf = e.link_faces
        e.seam = len(lf) != 2 or lf[0][seg] != lf[1][seg]
    bm.to_mesh(me); bm.free()
    bpy.ops.object.select_all(action='DESELECT')
    bpy.context.view_layer.objects.active = baked; baked.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.unwrap(method='CONFORMAL', margin=0.001)
    bpy.ops.uv.pack_islands(udim_source='CLOSEST_UDIM', rotate=True, margin_method='FRACTION', margin=0.0012, shape_method='AABB')
    bpy.ops.object.mode_set(mode='OBJECT')


def bake_lightmap(baked, samples):
    """Bake diffuse lighting (direct + indirect, no albedo: irradiance) into the 'lm' atlas."""
    me = baked.data
    img = bpy.data.images.new('lightmap', LM_SIZE, LM_SIZE, float_buffer=True)
    for m in me.materials:
        t = m.node_tree
        n = t.nodes.new('ShaderNodeTexImage'); n.image = img
        t.nodes.active = n
    bpy.context.scene.cycles.samples = samples
    bpy.context.scene.render.bake.margin = 6
    bpy.ops.object.bake(type='DIFFUSE', pass_filter={'DIRECT', 'INDIRECT'}, margin=6, use_clear=True)
    return img


def save_lightmap(img, path_webp):
    """(Irradiance / pi) / LM_MAX as an sRGB WebP."""
    import numpy as np
    px = np.empty(len(img.pixels), dtype=np.float32)
    img.pixels.foreach_get(px)
    px = px.reshape(-1, 4)
    print('bake: max irradiance', round(float(px[:, :3].max()), 3), 'mean', round(float(px[:, :3].mean()), 3))
    px[:, :3] = np.clip(px[:, :3] / LM_MAX, 0.0, 1.0); px[:, 3] = 1.0
    out = bpy.data.images.new('lm8', img.size[0], img.size[1])
    out.pixels.foreach_set(px.ravel()); out.update()
    sc = bpy.context.scene
    sc.view_settings.view_transform = 'Standard'
    sc.render.image_settings.file_format = 'WEBP'; sc.render.image_settings.quality = 90
    out.file_format = 'WEBP'
    out.save(filepath=path_webp)
    return path_webp


# ------------------------------------------------------------------ export
def slot_of(m):
    if m is None: return 'concrete', (0.5, 0.5, 0.5)
    c = m.diffuse_color
    return m.name.split('.')[0], (c[0], c[1], c[2])


def export(baked, objs, crowd, mounts, lamps, lightmap=None):
    """baked: objects with the 'lm' lightmap uv (their slots get uv2), objs: the rest (slots get an
    '_rt' suffix where a baked slot has the same name: lit in real time)."""
    sb = meshpack.collect(baked, slot_of, lambda p: p, q=200, uv2_slots=('concrete', 'seat', 'steel', 'roof', 'dark', 'glow', 'lamp'), uv2_layer='lm') if baked else {}
    sr = meshpack.collect(objs, slot_of, lambda p: p, q=200, uv_slots=('flag',), uvq=65535)
    slots = dict(sb)
    for k, v in sr.items():
        slots[k + '_rt' if k in sb else k] = v
    hdr, blob = meshpack.pack(slots, q=200, uv_slots=('flag',), uvq=65535, uv2_slots=tuple(sb) if lightmap else ())
    chdr, cblob = crowd
    to3 = lambda v: [round(v.x, 4), round(v.z, 4), round(-v.y, 4)]     # Blender -> three.js
    mjs = [dict(id=m['id'], kind=m['kind'], center=to3(m['center']), normal=to3(m['normal']), up=to3(m['up']),
                width=round(m['width'], 3), height=round(m['height'], 3)) for m in mounts]
    with open(OUT_MESH, 'w') as f:
        f.write('// GENERATED by tools/blender/arena_build.py: do not edit.\n')
        f.write('// The DFH-style stadium round the Soccar field (render/env/stadium.js draws it).\n')
        f.write(f'export const STADIUM_META = {json.dumps(hdr)};\n')
        f.write(f'export const STADIUM_B64 = "{base64.b64encode(blob).decode()}";\n')
        f.write('// crowd seats: see export_crowd() in tools/blender/arena_build.py for the layout\n')
        f.write(f'export const CROWD_META = {json.dumps(chdr)};\n')
        f.write(f'export const CROWD_B64 = "{base64.b64encode(cblob).decode()}";\n')
        f.write('// display mounts for the screens system (docs/arena-screens-contract.md), render space\n')
        f.write('// floodlight banks: [x, y, z, aim x, aim y, aim z] (render space)\n')
        f.write('export const FLOODLIGHTS = ' + json.dumps([to3(p) + to3(a) for p, a in lamps]) + ';\n')
        if lightmap:
            with open(lightmap, 'rb') as lf:
                f.write(f'// baked lightmap: (irradiance / pi) / LIGHTMAP_MAX, sRGB WebP, on uv1 of the baked slots: use lightMapIntensity = LIGHTMAP_MAX * pi\nexport const LIGHTMAP_MAX = {LM_MAX};\n')
                f.write(f'export const LIGHTMAP_WEBP = "{base64.b64encode(lf.read()).decode()}";\n')
        else:
            f.write('export const LIGHTMAP_MAX = 0;\nexport const LIGHTMAP_WEBP = null;\n')
        f.write('export const screenMounts = [\n' + ''.join('  ' + json.dumps(m) + ',\n' for m in mjs) + '];\n')
    return hdr


def preview(outdir, shots):
    sc = bpy.context.scene
    sc.render.engine = 'BLENDER_WORKBENCH'
    sc.display.shading.color_type = 'MATERIAL'
    sc.display.shading.light = 'STUDIO'
    sc.display.shading.show_cavity = True
    sc.render.resolution_x, sc.render.resolution_y = 1400, 800
    cam = bpy.data.cameras.new('pv'); co = bpy.data.objects.new('pv', cam); sc.collection.objects.link(co); sc.camera = co
    cam.lens = 18; cam.clip_end = 3000
    for name, (eye, tgt) in shots.items():
        co.location = Vector(eye); d = Vector(tgt) - co.location
        co.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
        sc.render.filepath = os.path.join(outdir, name + '.png')
        bpy.ops.render.render(write_still=True)


if __name__ == '__main__':
    shell = SS.build_shell(); SS.split_parts(shell)
    coll('shell').objects.link(shell); scene.collection.objects.unlink(shell)
    seats = []
    stands, rings = build_stands(seats)
    roof = build_roof()
    lights, lamps = build_floodlights()
    ground = build_ground()
    flags = build_flags()
    housings = build_screens(shell, rings)
    trees = build_trees()
    for o in (stands, roof, lights, ground, flags, housings, trees): print('object', o.name, len(o.data.polygons), 'faces')
    print('seats', len(seats), 'mounts', len(MOUNTS), {k: sum(1 for m in MOUNTS if m['kind'] == k) for k in ('jumbo', 'ribbon', 'board', 'tower')})
    preset = load_preset()
    k = preset['key']
    az, el = math.radians(k['azimuth']), math.radians(k['elevation'])
    sun = Vector((math.cos(el) * math.cos(az), -math.cos(el) * math.sin(az), math.sin(el)))
    light = crowd_light(seats, [stands, roof, housings, shell], sun)
    print('crowd sun', round(sum(s for s, _ in light) / len(light), 3), 'sky', round(sum(k_ for _, k_ in light) / len(light), 3))
    # the static stadium as one object (one lightmap atlas)
    bpy.ops.object.select_all(action='DESELECT')
    for o in (stands, roof, ground, housings): o.select_set(True)
    bpy.context.view_layer.objects.active = stands
    bpy.ops.object.join()
    baked = stands; baked.name = 'stadium_baked'
    lm_path = None
    unwrap_lightmap(baked)
    if FLAG('--bake'):
        setup_bake_scene(preset, shell, int(arg('--samples', 128)))
        img = bake_lightmap(baked, int(arg('--samples', 128)))
        lm_path = save_lightmap(img, os.path.join(HERE, 'models', 'arena_lightmap.webp'))
    elif os.path.exists(os.path.join(HERE, 'models', 'arena_lightmap.webp')) and FLAG('--reuse-lightmap'):
        lm_path = os.path.join(HERE, 'models', 'arena_lightmap.webp')
    hdr = export([baked], [lights, flags, trees], export_crowd(seats, light), MOUNTS, lamps, lightmap=lm_path)
    print('slots', [(p['slot'], p['nv'], p['ni'] // 3) for p in hdr['parts']])
    if arg('--preview'):
        preview(arg('--preview'), {
            'over': ((-90, -130, 70), (0, 0, 5)), 'pitch': ((-20, -30, 3), (30, 60, 12)), 'end': ((0, -20, 6), (0, -80, 20)),
            'corner': ((10, 10, 4), (50, 70, 15)),
        })
    os.makedirs(os.path.dirname(BLEND), exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=BLEND)
