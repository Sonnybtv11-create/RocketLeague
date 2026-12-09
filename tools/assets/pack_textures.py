# TURBO PITCH: packs the photo textures the arena and its surroundings use into
# src/render/env/sceneryTextures.js (base64 WebP, generated: do not edit that file).
#
# Sources: CC0 texture sets from ambientCG (ambientcg.com), downloaded into tools/assets/cache/ambientcg/
# (gitignored; see tools/assets/SOURCES.md for the list and how to fetch them). Run with Blender's Python:
#   /Applications/Blender.app/Contents/MacOS/Blender --background --python tools/assets/pack_textures.py
#
# Two kinds of texture:
#   detail   tiling surface detail layered on top of the baked stadium (render/env/detail.js):
#            R = albedo detail (luminance / its local mean, 0.5 = 1x), G, B = normal x, y (OpenGL,
#            0.5 = flat), A = roughness. The baked vertex colours and lightmap keep the look; the
#            detail only adds the texture of concrete, paint, sheeting.
#   facade   building facades for the city (render/env/scenery.js): RGB = colour, A = glass mask
#            (1 where the facade is glass / window). Each records its tile size in metres, measured
#            from the photo's floor rhythm (autocorrelation of its rows, 3.6 m storeys).
#   glass    a curtain-wall facade generated here (mullions, spandrels, tinted panes).
import bpy, os, sys, base64, json
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
CACHE = os.path.join(HERE, 'cache', 'ambientcg')
OUT = os.path.join(ROOT, 'src', 'render', 'env', 'sceneryTextures.js')
TMP = os.path.join(HERE, 'cache', '_packed')
os.makedirs(TMP, exist_ok=True)

# name: (ambientCG id, output size px, tile size m, note)
DETAIL = {
    'concrete': ('Concrete034', 512, 2.4, 'cast concrete: stands, walkways, walls'),
    'steel': ('PaintedMetal004', 512, 1.6, 'painted steel: trusses, rails (wear only, colour from the model)'),
    'roof': ('CorrugatedSteel005', 512, 1.2, 'roof sheeting (corrugations along v)'),
    'seat': ('Plastic010', 256, 0.6, 'moulded plastic seats'),
    'plates': ('MetalPlates008', 512, 2.0, 'steel plates: the lower wall, goal housings'),
}
FACADES = ['Facade021A', 'Facade022A', 'Facade024A', 'Facade025A']
STOREY = 3.6


def load(path):
    im = bpy.data.images.load(path)
    w, h = im.size
    a = np.array(im.pixels[:], dtype=np.float32).reshape(h, w, 4)
    bpy.data.images.remove(im)
    return a


def find(aid, kind):
    d = os.path.join(CACHE, aid)
    for f in os.listdir(d):
        if f.endswith(f'_{kind}.jpg'): return os.path.join(d, f)
    return None


def resize(a, n):
    """Box-filter down to n x n (sizes are powers of two)."""
    h, w = a.shape[:2]
    while h > n:
        a = 0.25 * (a[0::2, 0::2] + a[1::2, 0::2] + a[0::2, 1::2] + a[1::2, 1::2]); h //= 2
    return a


def blur_wrap(x, sigma):
    """Gaussian blur of a tiling 2D image (FFT, wraps)."""
    h, w = x.shape
    fy = np.fft.fftfreq(h)[:, None]; fx = np.fft.fftfreq(w)[None, :]
    g = np.exp(-2 * (np.pi * sigma) ** 2 * (fx * fx + fy * fy))
    return np.real(np.fft.ifft2(np.fft.fft2(x) * g))


def save_webp(a, name, quality=88):
    h, w = a.shape[:2]
    im = bpy.data.images.new(name, w, h, alpha=True)
    im.pixels[:] = np.clip(a, 0, 1).astype(np.float32).ravel()
    path = os.path.join(TMP, name + '.webp')
    im.filepath_raw = path; im.file_format = 'WEBP'
    im.save(filepath=path, quality=quality)
    bpy.data.images.remove(im)
    with open(path, 'rb') as f: return base64.b64encode(f.read()).decode()


def lum(c): return c[..., 0] * 0.2126 + c[..., 1] * 0.7152 + c[..., 2] * 0.0722


def pack_detail(aid, n):
    col = resize(load(find(aid, 'Color')), n)
    nor = resize(load(find(aid, 'NormalGL')), n)
    rp = find(aid, 'Roughness')
    rough = resize(load(rp), n)[..., 0] if rp else np.full((n, n), 0.6, np.float32)
    L = lum(col[..., :3])
    mean = blur_wrap(L, n / 6) + 1e-3
    det = L / mean
    # cavities from the height map (and baked AO where the set has one), so relief reads in shade too
    dp = find(aid, 'Displacement')
    if dp:
        d = resize(load(dp), n)[..., 0]
        d = d - blur_wrap(d, n / 8)
        d = d / (np.abs(d).max() + 1e-4)
        det = det * (1.0 + 0.35 * d)
    ap = find(aid, 'AmbientOcclusion')
    if ap:
        ao = resize(load(ap), n)[..., 0]
        det = det * (ao / (ao.mean() + 1e-4)) ** 0.7
    det = np.clip(0.5 * det, 0, 1)
    out = np.dstack([det, nor[..., 0], nor[..., 1], rough])
    return out


def period(profile, lo, hi):
    """Strongest repeat (pixels) of a 1D profile between lo and hi (autocorrelation)."""
    p = profile - profile.mean()
    f = np.fft.rfft(p, n=len(p) * 2)
    ac = np.fft.irfft(f * np.conj(f))[:len(p)]
    k = lo + int(np.argmax(ac[lo:hi]))
    return k


def pack_facade(aid, n=1024):
    col = load(find(aid, 'Color'))
    h = col.shape[0]
    rows = lum(col[..., :3]).mean(axis=1)
    per = period(rows, h // 40, h // 6)
    floors = max(1, round(h / per))
    # the first strong repeat can be two storeys; take the shortest period that still matches well
    for k in (2, 3):
        p2 = per / k
        if p2 >= h // 40:
            prof = rows - rows.mean()
            a = np.dot(prof, np.roll(prof, int(round(p2)))) / np.dot(prof, prof)
            if a > 0.6: floors = max(floors, round(h / p2))
    rp = find(aid, 'Roughness'); mp = find(aid, 'Metalness')
    if mp:
        glass = load(mp)[..., 0]
    else:
        glass = 1.0 - load(rp)[..., 0] if rp else np.zeros(col.shape[:2], np.float32)
    glass = np.clip((glass - 0.25) * 2.0, 0, 1)
    out = np.dstack([resize(col[..., :3], n), resize(glass[..., None], n)[..., 0]])
    return out, floors


def make_glass(n=1024, floors=8, bays=8):
    """Curtain wall: blue-green tinted panes, thin aluminium mullions, dark spandrel band per floor."""
    y, x = np.mgrid[0:n, 0:n].astype(np.float32) / n
    fy = (y * floors) % 1.0; fx = (x * bays) % 1.0
    rng = np.random.default_rng(7)
    shade = rng.uniform(0.85, 1.12, (floors, bays)).astype(np.float32)
    s = shade[(y * floors).astype(int) % floors, (x * bays).astype(int) % bays]
    pane = np.dstack([0.20 * s, 0.30 * s, 0.34 * s])
    spandrel = (fy > 0.80)
    mull = (np.minimum(fx, 1 - fx) < 0.018) | (np.minimum(fy, 1 - fy) < 0.012)
    col = np.where(spandrel[..., None], np.array([0.13, 0.15, 0.17], np.float32) * s[..., None], pane)
    col = np.where(mull[..., None], np.array([0.55, 0.57, 0.6], np.float32), col)
    glass = np.where(mull | spandrel, 0.15, 1.0).astype(np.float32)
    return np.dstack([col, glass]), floors


def main():
    detail = {}
    for name, (aid, n, tile, note) in DETAIL.items():
        detail[name] = dict(src=aid, tile=tile, webp=save_webp(pack_detail(aid, n), 'detail_' + name, 80))
        print('detail', name, aid, n, len(detail[name]['webp']) * 3 // 4 // 1000, 'KB')
    facades = []
    for aid in FACADES:
        a, floors = pack_facade(aid)
        facades.append(dict(src=aid, tile=round(floors * STOREY, 2), webp=save_webp(a, 'facade_' + aid, 85)))
        print('facade', aid, 'floors', floors, len(facades[-1]['webp']) * 3 // 4 // 1000, 'KB')
    g, floors = make_glass()
    facades.append(dict(src='generated curtain wall', tile=round(floors * STOREY * 1.0, 2), webp=save_webp(g, 'facade_glass', 85)))
    with open(OUT, 'w') as f:
        f.write('// GENERATED by tools/assets/pack_textures.py: do not edit.\n')
        f.write('// Photo textures from ambientCG (CC0, tools/assets/SOURCES.md), packed for the arena:\n')
        f.write('// DETAIL_TEX[name] = { src, tile (m), webp }: R albedo detail (0.5 = 1x), G B normal xy, A roughness.\n')
        f.write('// FACADE_TEX[i] = { src, tile (m), webp }: RGB colour, A glass mask.\n')
        f.write('export const DETAIL_TEX = {\n')
        for k, v in detail.items():
            f.write(f'  {k}: {{ src: {json.dumps(v["src"])}, tile: {v["tile"]}, webp: "{v["webp"]}" }},\n')
        f.write('};\nexport const FACADE_TEX = [\n')
        for v in facades:
            f.write(f'  {{ src: {json.dumps(v["src"])}, tile: {v["tile"]}, webp: "{v["webp"]}" }},\n')
        f.write('];\n')
    print('wrote', OUT, os.path.getsize(OUT) // 1000, 'KB')


main()
