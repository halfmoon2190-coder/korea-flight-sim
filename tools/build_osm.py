#!/usr/bin/env python3
"""OpenStreetMap 공항 데이터 → data/osm/<ICAO>.json (시뮬레이터용 간추린 형식)

사용법 (둘 중 하나):
  1) Overpass 원본 (권장): tools/osm-export.html 에서 받은 osm-raw-<ICAO>.json 을 data/osm-raw/ 에 두고
       python3 tools/build_osm.py --raw data/osm-raw
  2) OSM 지도 파일 (pyosmium 필요):
       pip install osmium
       curl -LO https://download.geofabrik.de/asia/south-korea-latest.osm.pbf
       python3 tools/build_osm.py south-korea-latest.osm.pbf

데이터: © OpenStreetMap contributors (ODbL 1.0) — https://www.openstreetmap.org/copyright
추출 항목: 공항 경계, 유도로(taxiway/taxilane) 중심선, 계류장(apron), 건물(높이·층수),
주기장(parking_position), 정지 위치(holding_position), 탑승교(jet_bridge), 관제탑
"""
import glob, json, math, os, sys

AIRPORTS = {          # icao: (lat, lon, 반경 m) — 공항 경계를 못 찾을 때의 범위
    'RKSI': (37.4602, 126.4407, 6500),
    'RKPK': (35.1795, 128.9380, 3500),
    'RKPC': (33.5104, 126.4914, 3500),
}
R = 6371008.8


def bbox(lat, lon, r):
    dlat = math.degrees(r / R)
    dlon = math.degrees(r / (R * math.cos(math.radians(lat))))
    return (lat - dlat, lon - dlon, lat + dlat, lon + dlon)


BOXES = {k: bbox(*v) for k, v in AIRPORTS.items()}


def which(lat, lon):
    for k, (a, b, c, d) in BOXES.items():
        if a <= lat <= c and b <= lon <= d:
            return k
    return None


def rnd(v):
    return round(v, 7)


def num(s):
    if s is None:
        return None
    try:
        return float(str(s).replace('m', '').replace(',', '.').split(';')[0].strip())
    except ValueError:
        return None


def new_out(k):
    return {'icao': k, 'boundary': [], 'taxiways': [], 'aprons': [], 'buildings': [], 'stands': [],
            'holds': [], 'jetBridges': [], 'towers': [], 'runways': []}


# ───────── 공통 분류 (태그 → 출력 항목) ─────────
def add_node(o, nid, lat, lon, t):
    aw = t.get('aeroway')
    p = [rnd(lat), rnd(lon)]
    if aw == 'parking_position':
        o['stands'].append({'id': nid, 'p': p, 'ref': t.get('ref') or t.get('name'), 'kind': 'node'})
    elif aw == 'holding_position':
        o['holds'].append({'id': nid, 'p': p, 'ref': t.get('ref')})
    elif aw == 'gate':
        o.setdefault('gates', []).append({'p': p, 'ref': t.get('ref')})
    elif aw == 'control_tower' or t.get('service') == 'aircraft_control' or t.get('man_made') == 'tower' and t.get('tower:type') in (None, 'communication', 'observation') and aw:
        o['towers'].append({'p': p, 'h': num(t.get('height'))})


def node_wanted(t):
    aw = t.get('aeroway')
    return aw in ('parking_position', 'holding_position', 'control_tower', 'gate') or t.get('service') == 'aircraft_control'


def add_way(o, wid, pts, t):
    """pts: [(node_id, lat, lon)] — 선형 항목. 처리했으면 True"""
    aw = t.get('aeroway')
    nodes = [[i, rnd(a), rnd(b)] for i, a, b in pts]
    if aw in ('taxiway', 'taxilane'):
        o['taxiways'].append({'id': wid, 'kind': aw, 'ref': t.get('ref') or t.get('name') or '', 'width': num(t.get('width')), 'nodes': nodes})
    elif aw == 'parking_position':
        o['stands'].append({'id': wid, 'ref': t.get('ref') or t.get('name'), 'kind': 'way', 'nodes': nodes})
    elif aw == 'jet_bridge':
        o['jetBridges'].append({'nodes': [[a, b] for _, a, b in nodes]})
    elif aw == 'runway':
        o['runways'].append({'ref': t.get('ref'), 'nodes': [[a, b] for _, a, b in nodes]})
    else:
        return False
    return True


def area_kind(t, icao=None):
    aw = t.get('aeroway')
    if aw == 'aerodrome':
        return 'aerodrome' if (t.get('icao') in AIRPORTS) else None
    if aw == 'apron':
        return 'apron'
    if aw in ('terminal', 'hangar', 'control_tower') or t.get('building') or t.get('building:part'):
        return 'building'
    return None


def add_area(o, rings, t):
    kind = area_kind(t)
    if kind == 'apron':
        o['aprons'].extend(rings)
        return
    aw = t.get('aeroway')
    b = t.get('building') or t.get('building:part')
    bk = aw if aw in ('terminal', 'hangar', 'control_tower') else (b or 'yes')
    if t.get('service') == 'aircraft_control' or t.get('man_made') == 'tower':
        bk = 'control_tower'
    o['buildings'].append({'kind': bk, 'h': num(t.get('height')), 'lv': num(t.get('building:levels')),
                           'minH': num(t.get('min_height')), 'name': t.get('name:en') or t.get('name') or '', 'rings': rings})


def inside(poly, lat, lon):
    c = False
    j = len(poly) - 1
    for i in range(len(poly)):
        yi, xi = poly[i]
        yj, xj = poly[j]
        if (yi > lat) != (yj > lat) and lon < (xj - xi) * (lat - yi) / (yj - yi + 1e-15) + xi:
            c = not c
        j = i
    return c


def finish(o):
    # 공항 경계 밖 건물 · 계류장 제거 (경계가 있을 때)
    if o['boundary']:
        def ok(p):
            return any(inside(b, p[0], p[1]) for b in o['boundary'])
        o['buildings'] = [b for b in o['buildings'] if ok(b['rings'][0]['outer'][0])]
        o['aprons'] = [r for r in o['aprons'] if ok(r['outer'][0])]
    o['source'] = '© OpenStreetMap contributors (ODbL)'
    return o


def write(o):
    os.makedirs('data/osm', exist_ok=True)
    path = f"data/osm/{o['icao']}.json"
    with open(path, 'w') as f:
        json.dump(o, f, ensure_ascii=False, separators=(',', ':'))
    print(o['icao'], {x: len(o[x]) for x in ('boundary', 'taxiways', 'aprons', 'buildings', 'stands', 'holds', 'jetBridges', 'towers', 'runways')},
          f'{os.path.getsize(path) / 1024:.0f} KB')


# ───────── 1) Overpass 원본 JSON ─────────
def join_rings(segs):
    """멀티폴리곤 구성 way(점 목록)들을 이어 닫힌 고리로"""
    segs = [s[:] for s in segs if len(s) >= 2]
    rings = []
    while segs:
        cur = segs.pop(0)
        changed = True
        while cur[0] != cur[-1] and changed:
            changed = False
            for i, s in enumerate(segs):
                if s[0] == cur[-1]:
                    cur += s[1:]
                elif s[-1] == cur[-1]:
                    cur += s[::-1][1:]
                elif s[-1] == cur[0]:
                    cur = s[:-1] + cur
                elif s[0] == cur[0]:
                    cur = s[::-1][:-1] + cur
                else:
                    continue
                segs.pop(i)
                changed = True
                break
        if cur[0] == cur[-1] and len(cur) >= 4:
            rings.append(cur)
    return rings


def from_overpass(raw, icao):
    o = new_out(icao)
    els = raw.get('elements', [])
    nodes = {e['id']: (e['lat'], e['lon']) for e in els if e['type'] == 'node'}
    ways = {e['id']: e for e in els if e['type'] == 'way'}
    ll = lambda nid: nodes.get(nid)
    for e in els:
        t = e.get('tags') or {}
        if not t:
            continue
        if e['type'] == 'node':
            if node_wanted(t):
                add_node(o, e['id'], e['lat'], e['lon'], t)
        elif e['type'] == 'way':
            pts = [(n, *ll(n)) for n in e.get('nodes', []) if ll(n)]
            if len(pts) < 2:
                continue
            if add_way(o, e['id'], pts, t):
                continue
            k = area_kind(t)
            if k and pts[0][0] == pts[-1][0] and len(pts) >= 4:
                ring = [[rnd(a), rnd(b)] for _, a, b in pts]
                if k == 'aerodrome':
                    o['boundary'].append(ring)
                else:
                    add_area(o, [{'outer': ring, 'holes': []}], t)
        elif e['type'] == 'relation' and t.get('type') in ('multipolygon', 'boundary'):
            k = area_kind(t)
            if not k:
                continue
            outer, inner = [], []
            for m in e.get('members', []):
                w = ways.get(m['ref']) if m['type'] == 'way' else None
                if not w:
                    continue
                seg = [n for n in w.get('nodes', []) if ll(n)]
                (inner if m.get('role') == 'inner' else outer).append(seg)
            ors, irs = join_rings(outer), join_rings(inner)
            conv = lambda r: [[rnd(ll(n)[0]), rnd(ll(n)[1])] for n in r]
            if not ors:
                continue
            if k == 'aerodrome':
                o['boundary'].extend(conv(r) for r in ors)
                continue
            rings = []
            for r in ors:
                rc = conv(r)
                holes = [conv(h) for h in irs if inside(rc, *ll(h[0]))]
                rings.append({'outer': rc, 'holes': holes})
            add_area(o, rings, t)
    return finish(o)


# ───────── 2) OSM 지도 파일 (pbf) ─────────
def from_pbf(src):
    import osmium

    outs = {k: new_out(k) for k in AIRPORTS}

    class H(osmium.SimpleHandler):
        def node(self, n):
            t = dict(n.tags)
            if not node_wanted(t) or not n.location.valid():
                return
            k = which(n.location.lat, n.location.lon)
            if k:
                add_node(outs[k], n.id, n.location.lat, n.location.lon, t)

        def way(self, w):
            t = dict(w.tags)
            if t.get('aeroway') not in ('taxiway', 'taxilane', 'parking_position', 'jet_bridge', 'runway'):
                return
            try:
                pts = [(nd.ref, nd.location.lat, nd.location.lon) for nd in w.nodes]
            except osmium.InvalidLocationError:
                return
            if len(pts) < 2:
                return
            k = which(pts[0][1], pts[0][2]) or which(pts[-1][1], pts[-1][2])
            if k:
                add_way(outs[k], w.id, pts, t)

        def area(self, a):
            t = dict(a.tags)
            kind = area_kind(t)
            if not kind:
                return
            try:
                rings = []
                for outer in a.outer_rings():
                    oo = [[rnd(n.lat), rnd(n.lon)] for n in outer]
                    holes = [[[rnd(n.lat), rnd(n.lon)] for n in inner] for inner in a.inner_rings(outer)]
                    rings.append({'outer': oo, 'holes': holes})
            except osmium.InvalidLocationError:
                return
            if not rings:
                return
            if kind == 'aerodrome':
                outs[t.get('icao')]['boundary'] = [r['outer'] for r in rings]
                return
            p = rings[0]['outer'][0]
            k = which(p[0], p[1])
            if k:
                add_area(outs[k], rings, t)

    H().apply_file(src, locations=True, idx='flex_mem')
    return [finish(o) for o in outs.values()]


def main():
    if len(sys.argv) >= 3 and sys.argv[1] == '--raw':
        files = sorted(glob.glob(os.path.join(sys.argv[2], 'osm-raw-*.json')))
        if not files:
            sys.exit('osm-raw-<ICAO>.json 파일이 없습니다')
        for f in files:
            icao = os.path.basename(f)[8:12]
            if icao not in AIRPORTS:
                continue
            with open(f) as fh:
                write(from_overpass(json.load(fh), icao))
    elif len(sys.argv) >= 2:
        for o in from_pbf(sys.argv[1]):
            write(o)
    else:
        sys.exit(__doc__)


if __name__ == '__main__':
    main()
