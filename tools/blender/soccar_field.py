# TURBO PITCH: Rocket League's Soccar collision mesh in Blender.
# Reads tools/arena/soccar/*.bin (RLUtilities, GPL-3.0) and assembles the field exactly like
# src/sim/soccarField.js (which follows RLUtilities' Field::initialize_soccar()).
#
# Blender frame (metres, z up) = render space rotated into Blender: (bx, by, bz) = (sim x, -sim y,
# sim z) / 100. three.js gets (bx, bz, -by) through meshpack's blenderAxes decode. So the orange
# goal (sim +y) is at Blender -y, the blue goal at Blender +y. Mirroring sim y into Blender reverses
# the triangle winding; it is reversed back here, so face normals still point into the field.
import os, struct
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
SOCCAR = os.path.join(ROOT, 'tools', 'arena', 'soccar')
UU = 0.01
CEILING = 2048.0
GOAL_FLOOR = (893.0, 5120.0, 5360.0)


def _read(name):
    with open(os.path.join(SOCCAR, f'soccar_{name}_vertices.bin'), 'rb') as f:
        vb = f.read()
    with open(os.path.join(SOCCAR, f'soccar_{name}_ids.bin'), 'rb') as f:
        ib = f.read()
    v = list(struct.unpack(f'<{len(vb) // 4}f', vb))
    ids = list(struct.unpack(f'<{len(ib) // 4}i', ib))
    return v, ids


def _transform(m, sx, sy, sz):
    v, ids = m
    v = [c * (sx, sy, sz)[i % 3] for i, c in enumerate(v)]
    if sx * sy * sz < 0:
        ids = [ids[i + 1] if i % 3 == 0 else ids[i - 1] if i % 3 == 1 else ids[i] for i in range(len(ids))]
    return v, ids


def _translate(m, tx, ty, tz):
    v, ids = m
    return [c + (tx, ty, tz)[i % 3] for i, c in enumerate(v)], ids


def _quad(p, e1, e2):
    v = []
    for a, b in ((1, 1), (-1, 1), (-1, -1), (1, -1)):
        v += [p[k] + a * e1[k] + b * e2[k] for k in range(3)]
    return v, [0, 1, 3, 1, 2, 3]


def pieces():
    """[(name, verts(list of sim uu floats), ids)] in RLUtilities' order (plus the goal-floor patch)."""
    corner, goal, r0, r1 = _read('corner'), _read('goal'), _read('ramps_0'), _read('ramps_1')
    goal_b = _translate(goal, 0, -5120, 0)
    gx, gy0, gy1 = GOAL_FLOOR
    out = [
        ('corner', corner), ('corner', _transform(corner, -1, 1, 1)), ('corner', _transform(corner, 1, -1, 1)), ('corner', _transform(corner, -1, -1, 1)),
        ('goal', goal_b), ('goal', _transform(goal_b, 1, -1, 1)),
        ('ramps_0', r0), ('ramps_0', _transform(r0, -1, 1, 1)),
        ('ramps_1', r1), ('ramps_1', _transform(r1, -1, 1, 1)),
        ('floor', _quad((0, 0, 0), (4096, 0, 0), (0, 5120, 0))),
        ('ceiling', _quad((0, 0, CEILING), (-4096, 0, 0), (0, 5120, 0))),
        ('side_wall', _quad((4096, 0, 1024), (0, -5120, 0), (0, 0, 1024))),
        ('side_wall', _quad((-4096, 0, 1024), (0, 5120, 0), (0, 0, 1024))),
    ]
    for s in (-1, 1):
        out.append(('goal_floor', _quad((0, s * (gy0 + gy1) / 2, 0), (gx, 0, 0), (0, (gy1 - gy0) / 2, 0))))
    return [(n, m[0], m[1]) for n, m in out]


def to_blender(x, y, z):
    return Vector((x * UU, -y * UU, z * UU))


def blender_mesh_data(v, ids):
    """Vertices in Blender metres and faces with the winding restored (the y mirror flips it)."""
    verts = [to_blender(v[i], v[i + 1], v[i + 2]) for i in range(0, len(v), 3)]
    faces = [(ids[i + 1], ids[i], ids[i + 2]) for i in range(0, len(ids), 3)]
    return verts, faces
