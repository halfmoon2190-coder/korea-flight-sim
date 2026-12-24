#!/usr/bin/env python3
"""위성사진(Copernicus Sentinel-2 L2A) → 지형 청크용 사진 조각 data/sat/<지역>_<i>_<j>.jpg + index.json

  pip install rasterio numpy pillow scipy
  python3 tools/build_sat.py RKPC --cache /임시폴더

- 원본: AWS 공개 자료 sentinel-cogs (인증 불필요). 필요한 구역만 잘라 받아 cache 폴더에 보관(저장소에 넣지 않음).
- 조각 하나 = 지형 청크 하나(16km, js/world/terrain.js CHUNK). 공항에서 가까운 조각은 10m, 나머지는 20m 해상도.
- 색: 반사율을 게임 조명에 맞게 밝게 하고, 바다는 햇빛 반사를 뺀 뒤 해안에서 멀어질수록 게임 바다색으로 섞음.
"""
import argparse, json, math, os
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from PIL import Image
from scipy import ndimage as ndi

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHUNK = 16000
MAP_MEAN = 0.866          # 지형 무늬(detailTexture)의 평균값. terrain.js SAT_MEAN과 같게
REGIONS = {
    'RKPC': dict(name='제주', epsg=32652, date='2024-05-16', bbox=(33.05, 126.05, 33.72, 127.05), airport=(33.5121, 126.4925), near=9000,
                 scenes=[f'52/S/{t}/2024/5/S2A_52S{t}_20240516_0_L2A' for t in ('BB', 'BC', 'CB', 'CC')]),
    # 육지와 이어진 지역(island 없음): 가운데가 bbox 안에 드는 조각만 만들고, 원본은 둘레까지 넉넉히 받음
    'RKSI': dict(name='인천', epsg=32652, date='2024-05-16', bbox=(37.15, 126.05, 37.78, 126.98), airport=(37.4602, 126.4407), near=9000,
                 scenes=[f'52/S/{t}/2024/5/S2A_52S{t}_20240516_0_L2A' for t in ('BG', 'CG')],
                 # 구름이 있는 곳(월드 x, z km · 반지름 km)은 다른 맑은 날 사진으로 메움
                 patch=(['52/S/%s/2026/5/S2B_52S%s_20260531_0_L2A' % (t, t) for t in ('BG', 'CG')], [(-55.2, -206.7, 2.2), (-54.9, -180.7, 3.0), (-52.4, -176, 2.4)]),
                 bridges=[[(-88, -187.5), (-87.16, -186.36), (-85.47, -183.58), (-82.95, -180.04), (-81.2, -178.6), (-79.16, -178.1), (-77.5, -178.4)]]),       # 인천대교: 해안에서 멀어도 지우지 않음 (월드 x, z km)
    'RKPK': dict(name='김해', epsg=32652, date='2022-05-24', bbox=(34.88, 128.55, 35.50, 129.32), airport=(35.1795, 128.938), near=9000,
                 scenes=[f'52/S/{t}/2022/5/S2A_52S{t}_20220524_0_L2A' for t in ('DD', 'DE', 'ED', 'EE')]),
}
def region(k):
    r = dict(REGIONS[k]); r.setdefault('island', k == 'RKPC')
    if not r['island']: a, b, c, d = r['bbox']; r['core'], r['bbox'] = r['bbox'], (a - .16, b - .2, c + .16, d + .2)
    return r
def tile_list(reg):
    """만들 조각 목록 (i, j)"""
    la0, lo0, la1, lo1 = reg['bbox']; cx, cz = to_world(np.array([la0, la0, la1, la1]), np.array([lo0, lo1, lo0, lo1]))
    ijs = [(i, j) for i in range(math.floor(cx.min() / CHUNK), math.floor(cx.max() / CHUNK) + 1) for j in range(math.floor(cz.min() / CHUNK), math.floor(cz.max() / CHUNK) + 1)]
    if reg['island']: return ijs
    c = reg['core']; ll = lambda i, j: to_latlon(np.float64((i + .5) * CHUNK), np.float64((j + .5) * CHUNK))
    return [q for q in ijs if c[0] < ll(*q)[0] < c[2] and c[1] < ll(*q)[1] < c[3]]

# ── 투영 (js/geo/proj.js와 같은 식) ──
D = math.pi / 180; R = 6371008.8
tt = lambda p: np.tan(math.pi / 4 + p / 2)
P1, P2, P0, L0 = 33.5 * D, 37.5 * D, 35.8 * D, 127.5 * D
N = math.log(math.cos(P1) / math.cos(P2)) / math.log(tt(P2) / tt(P1))
F = math.cos(P1) * tt(P1) ** N / N
RHO0 = R * F / tt(P0) ** N
def to_world(lat, lon):
    rho = R * F / tt(lat * D) ** N; th = N * (lon * D - L0)
    return rho * np.sin(th), -(RHO0 - rho * np.cos(th))
def to_latlon(x, z):
    rho = np.hypot(x, RHO0 + z); th = np.arctan2(x, RHO0 + z)
    return (2 * np.arctan((R * F / rho) ** (1 / N)) - math.pi / 2) / D, (L0 + th / N) / D

def utm(lat, lon, epsg):
    from rasterio.warp import transform
    st = 16; q = lambda v: v[::st, ::st]                                     # 16칸마다 정확히 계산하고 사이는 보간 (오차 1cm 미만)
    pad = np.pad(lat, ((0, 1), (0, 1)), 'reflect', reflect_type='odd'), np.pad(lon, ((0, 1), (0, 1)), 'reflect', reflect_type='odd')
    la, lo = q(pad[0]), q(pad[1]); e, n = transform('EPSG:4326', f'EPSG:{epsg}', lo.ravel(), la.ravel()); m = lat.shape[0]
    g = np.mgrid[0:m, 0:m] / st
    return [ndi.map_coordinates(np.reshape(v, la.shape), g, order=1, mode='nearest') for v in (e, n)]

# ── 원본 받기 ──
def fetch(reg, scene, band, cache):
    out = os.path.join(cache, f"{scene.split('/')[-1]}_{band}.npz")
    if not os.path.exists(out):
        os.environ.update(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR', GDAL_HTTP_MAX_RETRY='4')
        import rasterio, rasterio.warp
        from rasterio.windows import from_bounds
        la0, lo0, la1, lo1 = reg['bbox']
        with rasterio.open(f'/vsicurl/https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/{scene}/{band}.tif') as d:
            xs, ys = rasterio.warp.transform('EPSG:4326', d.crs, [lo0, lo0, lo1, lo1], [la0, la1, la0, la1]); b = d.bounds
            bb = (max(b.left, min(xs)), max(b.bottom, min(ys)), min(b.right, max(xs)), min(b.top, max(ys)))
            if bb[0] >= bb[2] or bb[1] >= bb[3]: a, t = np.zeros((0, 0), 'uint16'), (10, 0, 0, 0, -10, 0)
            else:
                w = from_bounds(*bb, d.transform).round_offsets().round_lengths(); a, t = d.read(1, window=w), tuple(d.window_transform(w))[:6]
        np.savez_compressed(out, a=a, t=np.array(t))
    z = np.load(out); return z['a'], z['t']

def mosaic(reg, band, cache):
    parts = [p for p in (fetch(reg, s, band, cache) for s in reg['scenes']) if p[0].size]
    r = parts[0][1][0]; x0 = min(t[2] for _, t in parts); y1 = max(t[5] for _, t in parts)
    x1 = max(t[2] + r * a.shape[1] for a, t in parts); y0 = min(t[5] - r * a.shape[0] for a, t in parts)
    o = np.zeros((round((y1 - y0) / r), round((x1 - x0) / r)), parts[0][0].dtype)
    for a, t in parts:
        j, i = round((y1 - t[5]) / r), round((t[2] - x0) / r); v = o[j:j + a.shape[0], i:i + a.shape[1]]; v[...] = np.where(v > 0, v, a)
    return o, r, x0, y1

# ── 게임 높이맵 (바다 깊이색 계산용) ──
_grids = []
def raw_height(lat, lon):
    """terrain.js rawHeight()와 같은 계산: 기본 격자 + 공항 주변 정밀 격자"""
    if not _grids:
        m = json.load(open(f'{ROOT}/data/terrain/meta.json'))
        for g in m['grids']:
            px = np.asarray(Image.open(f"{ROOT}/data/terrain/{g['file']}").convert('RGB')).astype('float32'); _grids.append((g, (px[..., 0] * 256 + px[..., 1]) / m['scale'] - m['offset']))
    at = lambda g, d: ndi.map_coordinates(d, [(g['lat1'] - lat) / g['step'], (lon - g['lon0']) / g['step']], order=1, mode='nearest')
    h = at(*_grids[0])
    for g, d in _grids[1:]:
        w = np.clip(np.minimum.reduce([lat - g['lat0'], g['lat1'] - lat, lon - g['lon0'], g['lon1'] - lon]) / .04, 0, 1)
        if w.max() > 0: h = h + (at(g, d) - h) * w * w * (3 - 2 * w)
    return h

def sea_color(lat, lon):
    h = raw_height(lat, lon)
    t = np.clip(-h / 60, 0, 1)[..., None]
    return (np.array([.20, .42, .55]) * (1 - t) + np.array([.10, .27, .42]) * t) * MAP_MEAN      # terrain.js C.shallow → C.deep

def grade(x):
    """지표 반사율 → 게임 알베도 (선형)"""
    x = np.clip(x - np.array([.010, .012, .014]), 0.002, 1)
    lum = (x * np.array([.3, .59, .11])).sum(-1, keepdims=True)
    x = np.clip(lum + (x - lum) * .9, .001, 1) * np.array([4.35, 4.75, 4.0])
    y = x / (1 + 0.75 * x); m = .20                                        # 밝은 곳은 눌러 주고, 중간 밝기를 기준으로 대비를 높임
    return np.clip(m * (y / m) ** 1.28, 0, 1)
def sharpen(x):
    """밭 · 길 · 숲의 경계를 또렷하게 (원본이 10m라 가까이서 흐려 보이는 것을 덜어 줌)"""
    b1, b2 = (ndi.gaussian_filter(x, (s, s, 0)) for s in (1.1, 6))
    return np.clip(x + (x - b1) * 1.0 + (b1 - b2) * .25, x * .45, x * 1.9)

def pave_mask(osm, ox, oz, M):
    """게임이 직접 그리는 활주로 · 유도로 자리 (사진 속 포장이 번져 보이지 않게 메울 곳)"""
    from PIL import ImageDraw
    k = M / CHUNK; im = Image.new('L', (M, M)); d = ImageDraw.Draw(im)
    for ways, half in ((osm['runways'], 45), (osm['taxiways'], 27)):
        for w in ways:
            xy = [to_world(*n[-2:]) for n in w['nodes']]; pts = [((x - ox) * k, (z - oz) * k) for x, z in xy]
            d.line(pts, fill=1, width=max(1, round(2 * half * k)), joint='curve')
            for x, y in pts: d.ellipse([x - half * k, y - half * k, x + half * k, y + half * k], fill=1)
    return np.asarray(im) > 0
def fill_grass(x, mask, green):
    """가린 곳을 가까운 풀색으로 메움 (풀이 멀면 둘레 색). green: 풀로 보이는 화소"""
    src = (~mask).astype('float32') * np.where(green, 1, .02); y = np.zeros_like(x); left = np.ones(mask.shape, 'float32')
    for s in (3, 7, 16, 40):                                                # 좁은 범위부터 차례로
        g = ndi.gaussian_filter(src, s); a = np.clip(g / .12, 0, 1) * left if s < 40 else left
        for c in range(3): y[..., c] += a * ndi.gaussian_filter(x[..., c] * src, s) / np.maximum(g, 1e-6)
        left = left - a
    soft = np.clip(ndi.gaussian_filter(mask.astype('float32'), 1.0) * 1.6, 0, 1)[..., None]
    return x * (1 - soft) + y * soft

def main():
    p = argparse.ArgumentParser(); p.add_argument('region', choices=REGIONS); p.add_argument('--cache', required=True); p.add_argument('--quality', type=int, default=82)
    a = p.parse_args(); reg = region(a.region); os.makedirs(a.cache, exist_ok=True)
    with ThreadPoolExecutor(8) as ex: list(ex.map(lambda q: fetch(reg, *q, a.cache), [(s, b) for s in reg['scenes'] for b in ('B02', 'B03', 'B04', 'SCL')]))
    bands = [mosaic(reg, b, a.cache) for b in ('B04', 'B03', 'B02')]; _, r, x0, y1 = bands[0]
    scl, rs, sx0, sy1 = mosaic(reg, 'SCL', a.cache); spots = []
    if 'patch' in reg: alt = [mosaic(dict(reg, scenes=reg['patch'][0]), b, a.cache) for b in ('B04', 'B03', 'B02')]; spots = reg['patch'][1]
    # 바다 = 구역 가장자리와 이어진 물, 해안까지 거리(m)
    lab, _ = ndi.label((scl == 6) | (scl == 0) | np.isin(scl, (3, 8, 9, 10)) & (ndi.uniform_filter((scl == 6).astype('float32'), 25) > .5))
    sizes = np.bincount(lab.ravel()); sizes[0] = 0; sea = sizes[lab] > 20e6 / rs ** 2
    land = ndi.binary_opening(~sea, iterations=1); dist = ndi.distance_transform_edt(~land) * rs
    ax, az = to_world(*map(np.float64, reg['airport']))
    osm = json.load(open(f'{ROOT}/data/osm/{a.region}.json'))
    shallow = lambda c, red: np.clip(c - red * .9 + .02, .004, 1)
    q = (dist > 1500) & (dist < 4000); q[:, ::3] = False; yy, xx = np.nonzero(q); k = slice(None, None, 97); c = np.stack([b[np.minimum(yy[k] * 2, b.shape[0] - 1), np.minimum(xx[k] * 2, b.shape[1] - 1)] for b, *_ in bands], -1) / 1e4
    c = c[c.min(-1) > 0]; ref = np.median(shallow(c, c[:, :1]), 0)          # 해안에서 1.5~4km 바다의 평균색
    os.makedirs(f'{ROOT}/data/sat', exist_ok=True); tiles, total = {}, 0
    def one(ij):
        i, j = ij; ox, oz = i * CHUNK, j * CHUNK; M = 1600
        c = (np.arange(M) + .5) * CHUNK / M; X, Z = np.meshgrid(ox + c, oz + c); lat, lon = to_latlon(X, Z); E, Nn = utm(lat, lon, reg['epsg'])
        smp = lambda arr, r, x0, y1, order, cval=0: ndi.map_coordinates(arr, [(y1 - Nn) / r - .5, (E - x0) / r - .5], order=order, mode='constant', cval=cval)
        ld = smp(land.astype('float32'), rs, sx0, sy1, 1)
        if ld.max() < .9: return None                                       # 바다뿐인 조각은 기존 바다를 그대로 씀
        rgb = np.stack([smp(b.astype('float32'), r, x0, y1, 1) for b, *_ in bands], -1) / 1e4
        for sx, sz, sr in spots:
            m = np.clip((sr * 1000 - np.hypot(X - sx * 1000, Z - sz * 1000)) / 700, 0, 1)[..., None]
            if m.max() > 0: rgb = rgb * (1 - m) + np.stack([smp(b.astype('float32'), r2, x2, y2, 1) for b, r2, x2, y2 in alt], -1) / 1e4 * m
        ds = smp(dist.astype('float32'), rs, sx0, sy1, 1, 9e4)
        red = ndi.gaussian_filter(rgb[..., 0], 1.2)[..., None]              # 얕은 바다: 햇빛 반사(붉은 띠 밝기)를 뺌
        sc = sea_color(lat, lon); w = np.clip(ds / 1400, 0, 1)[..., None]; w = w * w * (3 - 2 * w)
        water = sc * (np.clip(shallow(ndi.gaussian_filter(rgb, (1, 1, 0)), red) / ref, .75, 1.4) * (1 - w) + w)      # 먼 바다 대비 밝기 · 색 차이만 반영
        mask = pave_mask(osm, ox, oz, M)
        if mask.any(): lum = rgb.sum(-1); rgb = fill_grass(rgb, mask, (rgb[..., 1] > rgb[..., 0] * 1.03) & (lum < .36) & (ds == 0))
        keep = ds < 2500
        for br in reg.get('bridges', []):
            for (p, q), (u, v) in zip(br, br[1:]):
                p, q, u, v = (k * 1000 for k in (p, q, u, v)); t = np.clip(((X - p) * (u - p) + (Z - q) * (v - q)) / ((u - p) ** 2 + (v - q) ** 2), 0, 1); keep = keep | (np.hypot(X - p - t * (u - p), Z - q - t * (v - q)) < 450)
        s = np.clip(ds / 25, 0, 1) * (1 - np.clip((rgb[..., 0] - .075) / .03, 0, 1) * keep); s = s[..., None]; out = grade(sharpen(rgb)) * (1 - s) + water * s
        out[rgb.sum(-1) <= 0] = sc[rgb.sum(-1) <= 0]
        near = math.hypot(max(0, abs(ax - ox - CHUNK / 2) - CHUNK / 2), max(0, abs(az - oz - CHUNK / 2) - CHUNK / 2)) < reg['near']
        if not near: M //= 2; out = out.reshape(M, 2, M, 2, 3).mean((1, 3))
        out = np.clip(out, 0, 1); out = np.where(out <= .0031308, out * 12.92, 1.055 * out ** (1 / 2.4) - .055)
        f = f'{a.region}_{i}_{j}.jpg'; Image.fromarray((out * 255 + .5).astype('uint8')).save(f'{ROOT}/data/sat/{f}', quality=a.quality, optimize=True, progressive=False)
        return f'{i},{j}', f, M, os.path.getsize(f'{ROOT}/data/sat/{f}')
    ijs = tile_list(reg); sea_only = []
    raw_height(np.array([33.5]), np.array([126.5]))                         # 높이맵 미리 읽기
    with ThreadPoolExecutor(3) as ex:
        for ij, q in zip(ijs, ex.map(one, ijs)):
            if not q: sea_only.append('%d,%d' % ij)
            else: tiles[q[0]] = q[1]; total += q[3]; print(q)
    idx = f'{ROOT}/data/sat/index.json'; J = json.load(open(idx)) if os.path.exists(idx) else dict(chunk=CHUNK, source='Contains modified Copernicus Sentinel data', regions={}, tiles={})
    J['tiles'] = {k: v for k, v in J['tiles'].items() if not v.startswith(a.region + '_')} | tiles; J['regions'][a.region] = dict(date=reg['date'], name=reg['name'], island=reg['island'], sea=sea_only)
    json.dump(J, open(idx, 'w'), ensure_ascii=False, indent=1); print(len(tiles), '조각', round(total / 1e6, 1), 'MB')

if __name__ == '__main__': main()
