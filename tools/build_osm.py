#!/usr/bin/env python3
"""OpenStreetMap 공항 데이터 추출 → data/osm/<ICAO>.json

사용법:
  pip install osmium
  curl -LO https://download.geofabrik.de/asia/south-korea-latest.osm.pbf
  python3 tools/build_osm.py south-korea-latest.osm.pbf

데이터: © OpenStreetMap contributors (ODbL 1.0) — https://www.openstreetmap.org/copyright
추출 항목: 공항 경계, 유도로(taxiway/taxilane) 중심선, 계류장(apron), 건물(높이·층수),
주기장(parking_position), 정지 위치(holding_position), 탑승교(jet_bridge), 관제탑
"""
import json, math, os, sys
import osmium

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


class H(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.out = {k: {'icao': k, 'boundary': [], 'taxiways': [], 'aprons': [], 'buildings': [], 'stands': [],
                        'holds': [], 'jetBridges': [], 'towers': [], 'runways': []} for k in AIRPORTS}

    def node(self, n):
        t = n.tags
        aw = t.get('aeroway')
        if not (aw in ('parking_position', 'holding_position', 'control_tower', 'gate') or t.get('service') == 'aircraft_control'):
            return
        if not n.location.valid():
            return
        k = which(n.location.lat, n.location.lon)
        if not k:
            return
        p = [rnd(n.location.lat), rnd(n.location.lon)]
        o = self.out[k]
        if aw == 'parking_position':
            o['stands'].append({'id': n.id, 'p': p, 'ref': t.get('ref') or t.get('name'), 'kind': 'node'})
        elif aw == 'holding_position':
            o['holds'].append({'id': n.id, 'p': p, 'ref': t.get('ref')})
        elif aw == 'gate':
            o.setdefault('gates', []).append({'p': p, 'ref': t.get('ref')})
        else:
            o['towers'].append({'p': p, 'h': num(t.get('height'))})

    def way(self, w):
        t = w.tags
        aw = t.get('aeroway')
        if aw not in ('taxiway', 'taxilane', 'parking_position', 'jet_bridge', 'runway'):
            return
        try:
            pts = [(nd.ref, nd.location.lat, nd.location.lon) for nd in w.nodes]
        except osmium.InvalidLocationError:
            return
        if len(pts) < 2:
            return
        k = which(pts[0][1], pts[0][2]) or which(pts[-1][1], pts[-1][2])
        if not k:
            return
        o = self.out[k]
        nodes = [[i, rnd(a), rnd(b)] for i, a, b in pts]
        if aw in ('taxiway', 'taxilane'):
            o['taxiways'].append({'id': w.id, 'kind': aw, 'ref': t.get('ref') or t.get('name') or '', 'width': num(t.get('width')), 'nodes': nodes})
        elif aw == 'parking_position':
            o['stands'].append({'id': w.id, 'ref': t.get('ref') or t.get('name'), 'kind': 'way', 'nodes': nodes})
        elif aw == 'jet_bridge':
            o['jetBridges'].append({'nodes': [[a, b] for _, a, b in nodes]})
        else:
            o['runways'].append({'ref': t.get('ref'), 'nodes': [[a, b] for _, a, b in nodes]})

    def area(self, a):
        t = a.tags
        aw = t.get('aeroway')
        b = t.get('building')
        is_aerodrome = aw == 'aerodrome' and (t.get('icao') in AIRPORTS)
        if not (is_aerodrome or aw in ('apron', 'terminal', 'hangar', 'control_tower') or b):
            return
        try:
            rings = []
            for outer in a.outer_rings():
                o = [[rnd(n.lat), rnd(n.lon)] for n in outer]
                holes = [[[rnd(n.lat), rnd(n.lon)] for n in inner] for inner in a.inner_rings(outer)]
                rings.append({'outer': o, 'holes': holes})
        except osmium.InvalidLocationError:
            return
        if not rings:
            return
        if is_aerodrome:
            self.out[t.get('icao')]['boundary'] = [r['outer'] for r in rings]
            return
        p = rings[0]['outer'][0]
        k = which(p[0], p[1])
        if not k:
            return
        o = self.out[k]
        if aw == 'apron':
            o['aprons'].extend(rings)
            return
        kind = aw if aw in ('terminal', 'hangar', 'control_tower') else (b or 'yes')
        if t.get('service') == 'aircraft_control' or t.get('man_made') == 'tower':
            kind = 'control_tower'
        o['buildings'].append({'kind': kind, 'h': num(t.get('height')), 'lv': num(t.get('building:levels')),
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


def main():
    src = sys.argv[1]
    h = H()
    h.apply_file(src, locations=True, idx='flex_mem')
    os.makedirs('data/osm', exist_ok=True)
    for k, o in h.out.items():
        # 공항 경계 밖 건물 제거 (경계가 있을 때, 200m 여유는 경계 안 판정으로 대신)
        if o['boundary']:
            def ok(p):
                return any(inside(b, p[0], p[1]) for b in o['boundary'])
            o['buildings'] = [b for b in o['buildings'] if ok(b['rings'][0]['outer'][0])]
            o['aprons'] = [r for r in o['aprons'] if ok(r['outer'][0])]
        o['source'] = '© OpenStreetMap contributors (ODbL)'
        path = f'data/osm/{k}.json'
        with open(path, 'w') as f:
            json.dump(o, f, ensure_ascii=False, separators=(',', ':'))
        print(k, {x: len(o[x]) for x in ('boundary', 'taxiways', 'aprons', 'buildings', 'stands', 'holds', 'jetBridges', 'towers', 'runways')},
              f'{os.path.getsize(path) / 1024:.0f} KB')


if __name__ == '__main__':
    main()
