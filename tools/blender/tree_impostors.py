# TURBO PITCH: realistic trees for the land round the stadium, rendered into impostors.
#
#   Blender --background --python tools/blender/tree_impostors.py [-- --samples 64]
#
# Every tree is a full 3D model rendered in Cycles from 8 directions round it; the game draws each
# tree as one camera-facing card that shows the view nearest the camera's direction (blending to the
# next) and lights it with the rendered normals, so hundreds of trees cost about as much as hundreds
# of quads (render/env/trees.js).
#   species 0  Italian cypress, modelled here: a tapering trunk inside a narrow column of ~4000
#              foliage clumps (lumpy, scaly procedural foliage, darker inside, sun-bleached tips)
# Output src/render/env/treeImpostors.js: an albedo atlas (sRGB RGBA: colour under an even white sky,
# so it carries the tree's own occlusion; alpha = coverage) and a normal atlas (view-space normals,
# sRGB-encoded RGB: x right, y up, z towards the camera), plus the layout of the cells.
import bpy, bmesh, math, random, os, sys, json, base64
import numpy as np
from mathutils import Vector, Matrix

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
CACHE = os.path.join(ROOT, 'tools', 'assets', 'cache')
TMP = os.path.join(CACHE, '_impostor')
OUT = os.path.join(ROOT, 'src', 'render', 'env', 'treeImpostors.js')
os.makedirs(TMP, exist_ok=True)
ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
SAMPLES = int(ARGS[ARGS.index('--samples') + 1]) if '--samples' in ARGS else 64
VIEWS = 8
ELEV = math.radians(6)          # the cards are seen from roughly level (stands, pitch, low aerials)
ATLAS = (1536, 768)
# species: cell size (px) and grid (cols, rows) inside its band of the atlas
SPECIES = [
    dict(name='cypress', cell=(192, 768), cols=8, y0=0),
]
rnd = random.Random(5)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    prefs = bpy.context.preferences.addons['cycles'].preferences
    prefs.compute_device_type = 'METAL'; prefs.get_devices()
    for d in prefs.devices: d.use = True
    sc.cycles.device = 'GPU'
    sc.cycles.samples = SAMPLES; sc.cycles.use_denoising = True
    sc.render.film_transparent = True
    sc.view_settings.view_transform = 'Standard'; sc.view_settings.look = 'None'
    sc.render.image_settings.file_format = 'PNG'; sc.render.image_settings.color_mode = 'RGBA'
    w = bpy.data.worlds.new('sky'); sc.world = w
    w.use_nodes = True
    bg = w.node_tree.nodes['Background']; bg.inputs[0].default_value = (1, 1, 1, 1); bg.inputs[1].default_value = 1.0
    return sc


# ------------------------------------------------------------------ cypress
def cypress_material():
    m = bpy.data.materials.new('cypress_foliage'); m.use_nodes = True
    nt = m.node_tree; N = nt.nodes; Lk = nt.links
    N.clear()
    out = N.new('ShaderNodeOutputMaterial')
    mix = N.new('ShaderNodeMixShader'); mix.inputs[0].default_value = 0.22
    dif = N.new('ShaderNodeBsdfDiffuse'); tr = N.new('ShaderNodeBsdfTranslucent')
    tex = N.new('ShaderNodeTexCoord')
    noise = N.new('ShaderNodeTexNoise'); noise.inputs['Scale'].default_value = 2.5; noise.inputs['Detail'].default_value = 6
    vor = N.new('ShaderNodeTexVoronoi'); vor.inputs['Scale'].default_value = 55
    ramp = N.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].position = 0.35; ramp.color_ramp.elements[0].color = (0.018, 0.045, 0.015, 1)
    ramp.color_ramp.elements[1].position = 0.75; ramp.color_ramp.elements[1].color = (0.075, 0.115, 0.03, 1)
    bump = N.new('ShaderNodeBump'); bump.inputs['Strength'].default_value = 0.6
    ao = N.new('ShaderNodeAttribute'); ao.attribute_name = 'depth'
    mul = N.new('ShaderNodeMix'); mul.data_type = 'RGBA'; mul.blend_type = 'MULTIPLY'; mul.inputs['Factor'].default_value = 1.0
    Lk.new(tex.outputs['Object'], noise.inputs['Vector']); Lk.new(tex.outputs['Object'], vor.inputs['Vector'])
    Lk.new(noise.outputs['Fac'], ramp.inputs['Fac'])
    Lk.new(ramp.outputs['Color'], mul.inputs['A']); Lk.new(ao.outputs['Color'], mul.inputs['B'])
    Lk.new(mul.outputs['Result'], dif.inputs['Color']); Lk.new(mul.outputs['Result'], tr.inputs['Color'])
    Lk.new(vor.outputs['Distance'], bump.inputs['Height'])
    Lk.new(bump.outputs['Normal'], dif.inputs['Normal']); Lk.new(bump.outputs['Normal'], tr.inputs['Normal'])
    Lk.new(dif.outputs[0], mix.inputs[1]); Lk.new(tr.outputs[0], mix.inputs[2])
    Lk.new(mix.outputs[0], out.inputs['Surface'])
    return m


def bark_material():
    m = bpy.data.materials.new('bark'); m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    d = os.path.join(CACHE, 'ambientcg', 'Bark014')
    col = next(f for f in os.listdir(d) if f.endswith('_Color.jpg'))
    t = m.node_tree.nodes.new('ShaderNodeTexImage'); t.image = bpy.data.images.load(os.path.join(d, col))
    m.node_tree.links.new(t.outputs['Color'], b.inputs['Base Color'])
    b.inputs['Roughness'].default_value = 0.9
    return m


def build_cypress(H=20.0):
    bm = bmesh.new()
    depth = bm.verts.layers.float_color.new('depth') if hasattr(bm.verts.layers, 'float_color') else None
    Rmax = 0.085 * H
    def prof(t):
        return Rmax * (math.sin(math.pi * min(1.0, 0.1 + t * 0.92)) ** 0.6) * (1.0 - 0.55 * t ** 2.2) + 0.12
    clumps = 0
    for k in range(4200):
        t = 0.03 + 0.97 * rnd.random() ** 0.9
        a = rnd.uniform(0, 2 * math.pi)
        r0 = prof(t)
        rr = r0 * (0.55 + 0.45 * math.sqrt(rnd.random()))
        lump = 1.0 + 0.18 * math.sin(a * 3 + t * 20) * math.sin(t * 37)   # vertical flutes and bulges
        c = Vector((math.cos(a) * rr * lump, math.sin(a) * rr * lump, t * H))
        s = rnd.uniform(0.22, 0.42) * (1.0 - 0.5 * t)
        res = bmesh.ops.create_icosphere(bm, subdivisions=2, radius=s)
        inner = rr / max(r0, 1e-3)                    # 0 at the trunk, 1 at the surface
        shade = 0.35 + 0.65 * inner ** 1.5
        for v in res['verts']:
            n = v.co.normalized()
            v.co = c + Vector((v.co.x * rnd.uniform(0.8, 1.2), v.co.y * rnd.uniform(0.8, 1.2), v.co.z * rnd.uniform(1.1, 1.6)))
            if depth: v[depth] = (shade, shade, shade, 1)
        clumps += 1
    me = bpy.data.meshes.new('cypress'); bm.to_mesh(me); bm.free()
    if depth:
        # vertex colours -> colour attribute named 'depth' (the material multiplies by it)
        pass
    o = bpy.data.objects.new('cypress', me); bpy.context.scene.collection.objects.link(o)
    o.data.materials.append(cypress_material())
    for p in me.polygons: p.use_smooth = True
    # trunk
    bpy.ops.mesh.primitive_cone_add(vertices=12, radius1=0.32, radius2=0.05, depth=H * 0.92, location=(0, 0, H * 0.46))
    tr = bpy.context.active_object; tr.data.materials.append(bark_material())
    print('cypress clumps', clumps, 'tris', sum(len(p.vertices) - 2 for p in me.polygons))
    return [o, tr]


# ------------------------------------------------------------------ rendering
def bounds(objs):
    pts = [o.matrix_world @ Vector(c) for o in objs for c in o.bound_box]
    r = max(math.hypot(p.x, p.y) for p in pts)
    return r, max(p.z for p in pts)


def normal_override():
    m = bpy.data.materials.new('normals'); m.use_nodes = True
    nt = m.node_tree; N = nt.nodes; Lk = nt.links; N.clear()
    out = N.new('ShaderNodeOutputMaterial'); em = N.new('ShaderNodeEmission')
    geo = N.new('ShaderNodeNewGeometry')
    vt = N.new('ShaderNodeVectorTransform'); vt.vector_type = 'NORMAL'; vt.convert_from = 'WORLD'; vt.convert_to = 'CAMERA'
    mp = N.new('ShaderNodeVectorMath'); mp.operation = 'MULTIPLY_ADD'
    mp.inputs[1].default_value = (0.5, 0.5, 0.5); mp.inputs[2].default_value = (0.5, 0.5, 0.5)
    Lk.new(geo.outputs['Normal'], vt.inputs['Vector']); Lk.new(vt.outputs['Vector'], mp.inputs[0])
    Lk.new(mp.outputs['Vector'], em.inputs['Color']); Lk.new(em.outputs[0], out.inputs['Surface'])
    return m


def render_views(sc, objs, sp):
    r, h = bounds(objs)
    W, H = 2 * r * 1.02, h * 1.01
    cw, ch = sp['cell']
    cam_d = bpy.data.cameras.new('cam'); cam_d.type = 'ORTHO'
    cam = bpy.data.objects.new('cam', cam_d); sc.collection.objects.link(cam); sc.camera = cam
    # fit the frame (W x H m) to the cell's aspect, keeping the base at the bottom edge
    aspect = cw / ch
    if W / H > aspect: H = W / aspect
    else: W = H * aspect
    cam_d.ortho_scale = max(W, H)
    sc.render.resolution_x, sc.render.resolution_y = cw, ch
    sc.render.resolution_percentage = 100
    albedo, normal = [], []
    nover = normal_override()
    for k in range(VIEWS):
        az = 2 * math.pi * k / VIEWS
        dirv = Vector((math.cos(az) * math.cos(ELEV), math.sin(az) * math.cos(ELEV), math.sin(ELEV)))
        tgt = Vector((0, 0, H / 2))
        cam.location = tgt + dirv * 200
        cam.rotation_euler = (-dirv).to_track_quat('-Z', 'Y').to_euler()
        for pas, store in (('albedo', albedo), ('normal', normal)):
            bpy.context.view_layer.material_override = nover if pas == 'normal' else None
            sc.cycles.samples = SAMPLES if pas == 'albedo' else 8
            sc.cycles.use_denoising = pas == 'albedo'
            path = os.path.join(TMP, f"{sp['name']}_{pas}_{k}.png")
            sc.render.filepath = path
            bpy.ops.render.render(write_still=True)
            im = bpy.data.images.load(path)
            a = np.array(im.pixels[:], np.float32).reshape(ch, cw, 4)[::-1]
            bpy.data.images.remove(im)
            store.append(a)
    bpy.context.view_layer.material_override = None
    return albedo, normal, dict(w=W, h=H, height=h, radius=r)


def dilate(rgb, alpha, it=6):
    """Bleed colour into transparent pixels (mipmaps without dark fringes)."""
    c = rgb * alpha[..., None]; w = alpha.copy()
    for _ in range(it):
        c2 = c.copy(); w2 = w.copy()
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            c2 += np.roll(np.roll(c, dy, 0), dx, 1); w2 += np.roll(np.roll(w, dy, 0), dx, 1)
        c, w = c2 / 5, w2 / 5
    out = c / np.maximum(w, 1e-4)[..., None]
    return np.where(alpha[..., None] > 0.01, rgb, out)


def save_webp(a, name, q=85):
    h, w = a.shape[:2]
    im = bpy.data.images.new(name, w, h, alpha=True)
    im.pixels[:] = np.clip(a[::-1], 0, 1).astype(np.float32).ravel()
    path = os.path.join(TMP, name + '.webp')
    im.filepath_raw = path; im.file_format = 'WEBP'
    im.save(filepath=path, quality=q)
    with open(path, 'rb') as f: return base64.b64encode(f.read()).decode()


def main():
    AW, AH = ATLAS
    alb = np.zeros((AH, AW, 4), np.float32); nor = np.zeros((AH, AW, 4), np.float32); nor[..., :3] = 0.5; nor[..., 3] = 1
    layout = []
    for sp in SPECIES:
        sc = reset()
        objs = build_cypress()
        a, n, frame = render_views(sc, objs, sp)
        cw, ch = sp['cell']
        for k in range(VIEWS):
            cx = (k % sp['cols']) * cw; cy = sp['y0'] + (k // sp['cols']) * ch
            al = a[k][..., 3]
            alb[cy:cy + ch, cx:cx + cw, :3] = dilate(a[k][..., :3] / np.maximum(al, 1e-4)[..., None] * (al > 0.01)[..., None], al)
            alb[cy:cy + ch, cx:cx + cw, 3] = al
            nn = n[k][..., :3] / np.maximum(n[k][..., 3], 1e-4)[..., None]
            nor[cy:cy + ch, cx:cx + cw, :3] = dilate(np.where(al[..., None] > 0.01, nn, 0.5), al)
        layout.append(dict(name=sp['name'], x=0, y=sp['y0'], cw=cw, ch=ch, cols=sp['cols'], views=VIEWS,
                           aspect=round(frame['w'] / frame['h'], 4), top=round(frame['height'] / frame['h'], 4)))
        print(sp['name'], 'frame', {k: round(v, 2) for k, v in frame.items()})
    a64 = save_webp(alb, 'trees_albedo', 88)
    n64 = save_webp(nor, 'trees_normal', 85)
    with open(OUT, 'w') as f:
        f.write('// GENERATED by tools/blender/tree_impostors.py: do not edit.\n')
        f.write('// Impostor atlases for the trees round the stadium (render/env/trees.js). Cells: one per view,\n')
        f.write('// view k seen from azimuth k * 2pi / views round the tree (model frame); a cell is the tree\n')
        f.write('// from its base (bottom edge, centred) up; aspect = width / height of the frame, top = tree\n')
        f.write('// height / frame height.\n')
        f.write(f'export const TREE_ATLAS = {json.dumps(dict(w=AW, h=AH, species=layout))};\n')
        f.write(f'export const TREE_ALBEDO_WEBP = "{a64}";\n')
        f.write(f'export const TREE_NORMAL_WEBP = "{n64}";\n')
    print('wrote', OUT, os.path.getsize(OUT) // 1000, 'KB')


main()
