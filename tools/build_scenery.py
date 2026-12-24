#!/usr/bin/env python3
"""실제 건물 · 숲 자료 → 지형 청크별 풍경 자료 data/scenery/<지역>_<i>_<j>.bin(건물) · .png(나무 자리) + index.json

  pip install pyarrow requests shapely rasterio numpy pillow scipy
  python3 tools/build_scenery.py RKPC --cache /임시폴더

- 건물: Overture Maps buildings (OpenStreetMap, ODbL + 동아시아 건물 자료 CC BY 4.0). 위치 · 크기 · 방향은 실제, 높이는 층수가 있으면 층수, 없으면 넓이와 주변 밀집도로 추정.
- 나무: ESA WorldCover 2021 (CC BY 4.0) 숲 화소 (10m). 1비트 PNG, 흰색 = 나무.
- 활주로 · 유도로 · 계류장과 게임이 따로 그리는 공항 건물 자리는 비움.
- .bin: 건물 하나 9바이트 = x, z(u16, 0.25m, 청크 왼쪽 위 기준) · 폭, 길이(u8, 0.5m) · 방향(u8, 180°/256) · 높이(u8, 0.5m) · 지붕색(u8). js/world/scenery.js decodeBuildings와 같게
"""
import argparse, io, json, math, os, re, threading, time
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from PIL import Image, ImageDraw
from build_sat import CHUNK, REGIONS, ROOT, fetch, mosaic, region, tile_list, to_latlon, to_world

OV, REL = 'https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/', 'release/2026-12-16.0/theme=buildings/type=building/'
WC = 'https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_%s_Map.tif'
# 지붕색 번호: js/world/scenery.js ROOFS 순서
WHITE, LGRAY, GRAY, DGRAY, GREEN, ORANGE, RED, BLUE, BROWN, GLASS = range(10)

class Remote(io.RawIOBase):
    """웹 파일을 필요한 부분만 읽음"""
    loc = threading.local()
    def __init__(s, u, n): s.u, s.n, s.p = u, n, 0
    def readable(s): return True
    def seekable(s): return True
    def tell(s): return s.p
    def seek(s, o, w=0): s.p = o + (0, s.p, s.n)[w]; return s.p
    def readinto(s, b):
        k = min(len(b), s.n - s.p)
        if k <= 0: return 0
        d = Remote.get(s.u, headers={'Range': f'bytes={s.p}-{s.p + k - 1}'}).content; b[:len(d)] = d; s.p += len(d); return len(d)
    @classmethod
    def get(c, u, **k):
        import requests
        if not hasattr(c.loc, 's'): c.loc.s = requests.Session()
        for a in range(4):
            try: r = c.loc.s.get(u, timeout=60, **k); r.raise_for_status(); return r
            except requests.RequestException:
                if a == 3: raise
                time.sleep(1 + a)

def buildings(reg, name, cache):
    import pyarrow as pa, pyarrow.compute as pc, pyarrow.parquet as pq
    out = f'{cache}/{name}_buildings.parquet'
    if os.path.exists(out): return pq.read_table(out).to_pydict()
    la0, lo0, la1, lo1 = reg['bbox']; keys, tok = [], None
    while True:
        t = Remote.get(OV, params={'list-type': '2', 'prefix': REL, **({'continuation-token': tok} if tok else {})}).text
        keys += zip(re.findall(r'<Key>([^<]*)', t), map(int, re.findall(r'<Size>(\d+)', t))); m = re.search('<NextContinuationToken>([^<]*)', t)
        if not m: break
        tok = m[1]
    op = lambda k, b: pq.ParquetFile(io.BufferedReader(Remote(OV + k[0], k[1]), b))
    def look(k):
        md = op(k, 1 << 16).metadata; ix = {md.schema.column(i).path: i for i in range(md.num_columns)}; hit = []
        for g in range(md.num_row_groups):
            s = lambda n: md.row_group(g).column(ix['bbox.' + n]).statistics
            if s('xmin').min < lo1 and s('xmax').max > lo0 and s('ymin').min < la1 and s('ymax').max > la0: hit.append((k, g))
        return hit
    with ThreadPoolExecutor(24) as ex: hits = sum(ex.map(look, keys), [])
    with ThreadPoolExecutor(6) as ex: t = pa.concat_tables(ex.map(lambda h: op(h[0], 1 << 20).read_row_group(h[1], columns=['geometry', 'bbox', 'height', 'num_floors', 'class', 'subtype', 'is_underground']), hits))
    b = t['bbox'].combine_chunks(); f = b.field
    t = t.filter(pc.and_(pc.and_(pc.greater(f('xmin'), lo0), pc.less(f('xmax'), lo1)), pc.and_(pc.greater(f('ymin'), la0), pc.less(f('ymax'), la1))))
    pq.write_table(t, out); return t.to_pydict()

def main():
    p = argparse.ArgumentParser(); p.add_argument('region', choices=REGIONS); p.add_argument('--cache', required=True); a = p.parse_args(); reg = region(a.region); os.makedirs(a.cache, exist_ok=True)
    import rasterio, rasterio.windows, shapely
    from scipy.spatial import cKDTree
    d = buildings(reg, a.region, a.cache); G = shapely.from_wkb(d['geometry']); ijs = tile_list(reg); isle = reg['island']; ax, az = to_world(*map(np.float64, reg['airport']))
    if not isle:                                                             # 만들 조각 안의 건물만 (도시가 커서 먼저 거름)
        b = d['bbox']; bx, bz = to_world(np.array([q['ymin'] for q in b], float), np.array([q['xmin'] for q in b], float)); T = set(ijs)
        s = np.array([q in T for q in zip(np.floor(bx / CHUNK).astype(int).tolist(), np.floor(bz / CHUNK).astype(int).tolist())]); G = G[s]; w = np.nonzero(s)[0]; d = {k: [v[q] for q in w] for k, v in d.items() if k not in ('geometry', 'bbox')}
    n = len(G)
    G = shapely.transform(G, lambda q: np.stack(to_world(q[:, 1], q[:, 0]), -1)); area = shapely.area(G); C = shapely.get_coordinates(shapely.centroid(G))
    R = shapely.get_coordinates(shapely.minimum_rotated_rectangle(G)) if n else None
    # 사각형으로: 긴 변 방향, 넓이가 실제와 같게 줄임 (ㄱ자 건물 등)
    idx = np.cumsum(shapely.get_num_coordinates(shapely.minimum_rotated_rectangle(G))) ; idx = np.r_[0, idx[:-1]]; e1, e2 = R[idx + 1] - R[idx], R[idx + 2] - R[idx + 1]
    l1, l2 = np.hypot(*e1.T), np.hypot(*e2.T); sw = l2 > l1; e = np.where(sw[:, None], e2, e1); L, W = np.maximum(l1, l2), np.minimum(l1, l2)
    ang = np.arctan2(e[:, 0], -e[:, 1]) % math.pi; c0 = shapely.get_coordinates(shapely.centroid(shapely.minimum_rotated_rectangle(G)))
    fill = np.clip(area / np.maximum(L * W, 1), .3, 1); W = np.where(fill < .85, W * fill, W); C = np.where((fill < .85)[:, None], C, c0)
    # 공항이 쓰는 자리
    osm = json.load(open(f'{ROOT}/data/osm/{a.region}.json')); xy = lambda pts: np.array([to_world(*q[-2:]) for q in pts]); line = lambda w: shapely.linestrings(xy(w['nodes'])); rings = lambda w: w['rings'] if isinstance(w, dict) and 'rings' in w else [w] if isinstance(w, dict) else [{'outer': w}]
    rw = [xy(w['nodes']) for w in osm['runways']]; ext = []
    for r in rw:                                                             # 활주로와 진입등(양쪽 950m)
        q0, q1 = r[0], r[-1]; u = (q1 - q0) / np.hypot(*(q1 - q0)); ext.append(shapely.linestrings([q0 - u * 950, q1 + u * 950]))
    keep_b = shapely.union_all([*[shapely.buffer(shapely.linestrings(r), 140, cap_style='flat') for r in rw], *[shapely.buffer(e, 45) for e in ext], *[shapely.buffer(line(w), 48) for w in osm['taxiways']],
        *[shapely.buffer(shapely.make_valid(shapely.polygons(xy(g['outer']))), 6) for k in ('boundary', 'aprons', 'buildings') for w in osm[k] for g in rings(w) if len(g['outer']) > 3],
        *[shapely.buffer(line(w), 60) for w in osm['stands'] if len(w.get('nodes') or []) > 1]])
    keep_t = shapely.union_all([shapely.buffer(keep_b, 60), *[shapely.buffer(shapely.linestrings(r), 260, cap_style='flat') for r in rw], *[shapely.buffer(e, 130) for e in ext]])
    shapely.prepare(keep_b); rect = shapely.buffer(shapely.points(C), 1); ok = (area >= 22) & (L < 400) & ~np.array([bool(u) for u in d['is_underground']]) & ~shapely.intersects(keep_b, G)
    # 주변 밀집도 (반경 150m 안의 건물 바닥 비율) → 추정 층수
    t = cKDTree(C); big = np.minimum(area, 4000); dens = np.array([big[j].sum() for j in t.query_ball_point(C, 150, workers=-1)]) / (math.pi * 150 ** 2)
    rnd = np.random.default_rng(7); u = rnd.random(n); cls = np.array([c or '' for c in d['class']]); sub = np.array([c or '' for c in d['subtype']]); fl = np.array([f or 0 for f in d['num_floors']], float); ht = np.array([h or 0 for h in d['height']], float)
    urban = np.clip((dens - .10) / .20, 0, 1); green = (cls == 'greenhouse') | (sub == 'agricultural') & (area > 250) | (cls == '') & (dens < .12) & (area > 700) & (L > 1.0 * W) & (u < .75)
    est = np.select([area < 60, area < 130, area < 420, area < 1500], [1 + (u < .15 * urban), 1 + (u < .25 + .6 * urban) + (u < .35 * urban), 1.4 + urban * (1 + 3.2 * u), 1.6 + urban * (1.5 + 4.5 * u * u)], 2 + urban * 2.5 * u)
    est = np.where(cls == 'apartments', np.where(area > 350, 6 + 8 * u, 4 + u), est)
    if not isle: est = np.where((area > 350) & ((cls == 'apartments') | (cls == '') & (L > 2.4 * W) & (W > 8) & (W < 22) & (area < 1600) & (dens > .06) & (dens < .3) & (u < .55)), 11 + 13 * rnd.random(n), est)    # 판상형 아파트 단지
    est = np.where(np.isin(cls, ('industrial', 'warehouse')), 2.2, est)
    h = np.where(ht > 0, ht, np.where(fl > 0, fl * 3.1 + .6, np.round(est) * 3.0 + .5)); h = np.where(green, 3.6 + u, h)
    strip = shapely.union_all([shapely.linestrings(r) for r in rw]); far = shapely.distance(strip, shapely.points(C)); h = np.minimum(h, np.where(far < 4000, np.clip(4 + (far - 150) / 9, 4, 45), 200))        # 공항 주변 고도 제한 흉내
    # 지붕색: 넓은 건물은 위성사진 색, 작은 집은 제주에서 흔한 색을 섞음
    with ThreadPoolExecutor(8) as ex: list(ex.map(lambda q: fetch(reg, *q, a.cache), [(s, b) for s in reg['scenes'] for b in ('B02', 'B03', 'B04')]))
    la, lo = to_latlon(C[:, 0], C[:, 1]); from rasterio.warp import transform; E, Nn = map(np.array, transform('EPSG:4326', f"EPSG:{reg['epsg']}", lo, la)); px = []
    for b in ('B04', 'B03', 'B02'): m, r, x0, y1 = mosaic(reg, b, a.cache); px.append(m[np.clip(((y1 - Nn) / r).astype(int), 0, m.shape[0] - 1), np.clip(((E - x0) / r).astype(int), 0, m.shape[1] - 1)] / 1e4)
    r, g, b = px; lum = (r + g + b) / 3; v = rnd.random(n); house = rnd.choice([ORANGE, RED, BLUE, BROWN, GRAY, DGRAY, LGRAY, GREEN], n, p=[.24, .08, .14, .12, .14, .12, .10, .06] if isle else [.08, .09, .16, .13, .17, .13, .12, .12]); flat = rnd.choice([GREEN, LGRAY, GRAY, WHITE, DGRAY], n, p=[.34, .24, .22, .12, .08])
    col = np.where((area < 170) & (h < 8) & (v > urban * .6), house, flat)
    col = np.where(area > 350, np.select([(b > r * 1.12) & (lum > .1), (r > b * 1.35) & (lum > .12), lum > .24, lum > .16, lum > .10], [BLUE, ORANGE, WHITE, LGRAY, GRAY], DGRAY), col); col = np.where(green, GLASS, col)
    # 숲
    wc = f'{a.cache}/{a.region}_wc.npz'
    if not os.path.exists(wc):
        la0, lo0, la1, lo1 = reg['bbox']; rs = 1 / 12000; H, V = round((la1 - la0) / rs), round((lo1 - lo0) / rs); A = np.zeros((H, V), 'uint8')      # 3° 자료 여러 장을 하나로
        for oy in range(math.floor(la0 / 3) * 3, math.ceil(la1), 3):
            for ox in range(math.floor(lo0 / 3) * 3, math.ceil(lo1), 3):
                a0, a1, o0, o1 = max(la0, oy), min(la1, oy + 3), max(lo0, ox), min(lo1, ox + 3)
                if a0 >= a1 or o0 >= o1: continue
                r0, c0 = round((la1 - a1) / rs), round((o0 - lo0) / rs); h_, w_ = round((a1 - a0) / rs), round((o1 - o0) / rs)
                with rasterio.open('/vsicurl/' + WC % f'N{oy:02d}E{ox:03d}') as f: q = f.read(1, window=rasterio.windows.Window(round((o0 - ox) / rs), round((oy + 3 - a1) / rs), w_, h_)); v = A[r0:r0 + h_, c0:c0 + w_]; v[...] = q[:v.shape[0], :v.shape[1]]
        np.savez_compressed(wc, a=A, t=np.array([rs, 0, lo0, 0, -rs, la1]))
    z = np.load(wc); wa, wt = z['a'], z['t']
    os.makedirs(f'{ROOT}/data/scenery', exist_ok=True); tiles, tot, M = {}, [0, 0, 0], CHUNK // 10; I, J = np.floor(C[:, 0] / CHUNK).astype(int), np.floor(C[:, 1] / CHUNK).astype(int)
    size = np.sqrt(h * L)
    if not isle: ok &= size >= np.interp(np.hypot(C[:, 0] - ax, C[:, 1] - az), [9000, 14000, 26000, 40000], [0, 8, 13, 17])       # 공항에서 멀수록 높이 날아 작은 집은 안 보임 → 자료에서 뺌
    for i, j in ijs:
        s = np.nonzero(ok & (I == i) & (J == j))[0]; s = s[np.argsort(-size[s])]; ox, oz = i * CHUNK, j * CHUNK; name = f'{a.region}_{i}_{j}'
        q = np.zeros(len(s), dtype=[('x', '<u2'), ('z', '<u2'), ('w', 'u1'), ('l', 'u1'), ('a', 'u1'), ('h', 'u1'), ('c', 'u1')])
        q['x'], q['z'] = np.clip((C[s, 0] - ox) * 4, 0, 65535), np.clip((C[s, 1] - oz) * 4, 0, 65535); q['w'], q['l'], q['h'] = (np.clip(np.round(k[s] * 2), 5, 255) for k in (W, L, h)); q['a'] = np.round(ang[s] / math.pi * 256).astype(int) % 256; q['c'] = col[s]
        c = (np.arange(M) + .5) * 10; X, Z = np.meshgrid(ox + c, oz + c); la, lo = to_latlon(X, Z); y, x = ((la - wt[5]) / wt[4]).astype(int), ((lo - wt[2]) / wt[0]).astype(int); inn = (y >= 0) & (x >= 0) & (y < wa.shape[0]) & (x < wa.shape[1])
        tr = np.zeros((M, M), bool); tr[inn] = wa[y[inn], x[inn]] == 10
        if not len(s) and tr.sum() < 200: continue
        im = Image.new('1', (M, M)); dr = ImageDraw.Draw(im); box = shapely.box(ox, oz, ox + CHUNK, oz + CHUNK)
        for g_ in [*G[s], *shapely.get_parts(shapely.intersection(keep_t, box))]:
            if g_.geom_type in ('Polygon', 'MultiPolygon') and not g_.is_empty:
                for k in [k for k in shapely.get_parts(g_) if not k.is_empty]: dr.polygon([((X_ - ox) / 10 - .5, (Z_ - oz) / 10 - .5) for X_, Z_ in shapely.get_coordinates(k.exterior)], fill=1, outline=1)
        tr &= ~np.asarray(im); open(f'{ROOT}/data/scenery/{name}.bin', 'wb').write(q.tobytes()); Image.fromarray(tr).convert('1').save(f'{ROOT}/data/scenery/{name}.png', optimize=True)
        tiles[f'{i},{j}'] = name; sz = [os.path.getsize(f'{ROOT}/data/scenery/{name}.{k}') for k in ('bin', 'png')]; tot = [tot[0] + len(s), tot[1] + sz[0], tot[2] + sz[1]]; print(name, len(s), '채', round(tr.mean() * 100, 1), '% 숲', sz)
    f = f'{ROOT}/data/scenery/index.json'; Q = json.load(open(f)) if os.path.exists(f) else dict(chunk=CHUNK, source='© OpenStreetMap contributors, Overture Maps Foundation · 동아시아 건물 자료(Shi et al. 2023, CC BY 4.0) · ESA WorldCover 2021 (CC BY 4.0)', regions={}, tiles={})
    Q['tiles'] = {k: v for k, v in Q['tiles'].items() if not v.startswith(a.region + '_')} | tiles; Q['regions'][a.region] = dict(name=reg['name'], bbox=reg.get('core', reg['bbox'])); json.dump(Q, open(f, 'w'), ensure_ascii=False, indent=1)
    print(tot[0], '채', round(tot[1] / 1e6, 2), 'MB, 숲', round(tot[2] / 1e6, 2), 'MB; 높이 분포', np.percentile(h[ok], [5, 25, 50, 75, 95, 99.5]).round(1))

if __name__ == '__main__': main()
