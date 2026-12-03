// OpenStreetMap 공항 데이터 → 월드 좌표 기하 + 지상 활주 네트워크
// 데이터: © OpenStreetMap contributors (ODbL) — data/osm/<ICAO>.json (tools/build_osm.py로 생성)
// 순수 계산 모듈 (three.js 없음) — 브라우저와 Node 테스트에서 함께 사용
import { toWorld } from '../geo/proj.js';
import { TaxiNet, hdgOf } from './taxinet.js';

const sub = (a, b) => ({ x: a.x - b.x, z: a.z - b.z });
const dot = (a, b) => a.x * b.x + a.z * b.z;
const W = (p) => toWorld(p[0], p[1]);

/** 폴리라인 단순화 (Douglas-Peucker). keep(i) = 반드시 남길 점 */
function simplify(pts, tol, keep) {
  const n = pts.length, mark = new Uint8Array(n);
  mark[0] = mark[n - 1] = 1;
  for (let i = 0; i < n; i++) if (keep(i)) mark[i] = 1;
  const rec = (a, b) => {
    if (b - a < 2) return;
    const A = pts[a], B = pts[b], ab = sub(B, A), L = Math.hypot(ab.x, ab.z) || 1;
    let best = -1, bd = 0;
    for (let i = a + 1; i < b; i++) {
      if (mark[i]) { rec(a, i); rec(i, b); return; }
      const d = Math.abs(ab.x * (pts[i].z - A.z) - ab.z * (pts[i].x - A.x)) / L;
      if (d > bd) { bd = d; best = i; }
    }
    if (bd > tol) { mark[best] = 1; rec(a, best); rec(best, b); }
  };
  rec(0, n - 1);
  return pts.filter((_, i) => mark[i]);
}

/** 점과 선분 사이 최근접 */
function nearestOnSeg(p, A, B) {
  const ab = sub(B, A), L2 = dot(ab, ab) || 1;
  const t = Math.max(0, Math.min(1, dot(sub(p, A), ab) / L2));
  const q = { x: A.x + ab.x * t, z: A.z + ab.z * t };
  return { q, t, d: Math.hypot(p.x - q.x, p.z - q.z) };
}

function pointInRing(ring, p) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a.z > p.z) !== (b.z > p.z) && p.x < (b.x - a.x) * (p.z - a.z) / (b.z - a.z + 1e-12) + a.x) c = !c;
  }
  return c;
}

/** OSM JSON → 월드 좌표 (건물 · 계류장 · 탑승교 · 관제탑) */
export function osmGeometry(osm) {
  const ring = (r) => r.map(W);
  const buildings = osm.buildings.map(b => {
    const rings = b.rings.map(r => ({ outer: ring(r.outer), holes: r.holes.map(ring) }));
    let h = b.h ?? (b.lv ? b.lv * 4 + 2 : null);
    const kind = b.kind;
    if (!h) h = kind === 'terminal' ? 26 : kind === 'hangar' ? 24 : kind === 'control_tower' ? 60 : kind === 'industrial' || kind === 'warehouse' ? 14 : 10;
    // 중심 · 크기
    let cx = 0, cz = 0, n = 0, minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of rings[0].outer) { cx += p.x; cz += p.z; n++; minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z); }
    return { kind, name: b.name, h, minH: b.minH || 0, rings, center: { x: cx / n, z: cz / n }, size: Math.max(maxX - minX, maxZ - minZ) };
  });
  const aprons = osm.aprons.map(r => ({ outer: ring(r.outer), holes: r.holes.map(ring) }));
  const jetBridges = (osm.jetBridges || []).map(j => j.nodes.map(W));
  let tower = null;
  const tb = buildings.filter(b => b.kind === 'control_tower').sort((a, b) => b.h - a.h)[0];
  if (tb) tower = { x: tb.center.x, z: tb.center.z, h: tb.h };
  else if (osm.towers?.length) { const t = osm.towers[0], p = W(t.p); tower = { x: p.x, z: p.z, h: t.h || 60 }; }
  return { buildings, aprons, jetBridges, tower };
}

export class OsmTaxiNet extends TaxiNet {
  constructor(ap) { super(ap); }

  build() {
    const g = this.ap.geo, osm = this.ap.osm;
    this.terms = [];
    this.rwyNodes = new Map();
    const rws = g.runways;
    const rtOf = (r) => ({ x: -r.dir.z, z: r.dir.x });
    const uOf = (r, p) => dot(sub(p, r.A), r.dir);
    const vOf = (r, p) => dot(sub(p, r.A), rtOf(r));
    const onRwy = (p, extra = 0) => rws.find(r => Math.abs(vOf(r, p)) < r.W / 2 + extra && uOf(r, p) > -80 && uOf(r, p) < r.L + 80);
    const holdIds = new Set((osm.holds || []).map(h => h.id));
    const standWayNodeIds = new Set();
    for (const s of osm.stands || []) if (s.kind === 'way') for (const n of s.nodes) standWayNodeIds.add(n[0]);

    // 1) 유도로 · 계류장 통로(taxilane) → 노드 · 간선 (OSM 노드 공유로 교차점 연결)
    const byOsm = new Map();
    const count = new Map();
    for (const w of osm.taxiways) for (const n of w.nodes) count.set(n[0], (count.get(n[0]) || 0) + 1);
    const nodeFor = (id, p) => {
      let n = byOsm.get(id);
      if (!n) { n = this.addNode(p.x, p.z, 'twy', { osm: id, hold: holdIds.has(id) }); byOsm.set(id, n); }
      return n;
    };
    for (const w of osm.taxiways) {
      const pts = w.nodes.map(n => ({ id: n[0], ...W([n[1], n[2]]) }));
      const sp = simplify(pts, 0.6, (i) => count.get(pts[i].id) > 1 || holdIds.has(pts[i].id) || standWayNodeIds.has(pts[i].id));
      const kind = w.kind === 'taxilane' ? 'apron' : 'twy';
      for (let i = 1; i < sp.length; i++) {
        const a = nodeFor(sp[i - 1].id, sp[i - 1]), b = nodeFor(sp[i].id, sp[i]);
        if (a === b || Math.hypot(a.x - b.x, a.z - b.z) < 0.3) continue;
        const e = this.addEdge(a, b, kind, w.ref || '');
        e.width = w.width || (kind === 'apron' ? 18 : 23);
      }
    }

    // 2) 활주로 위를 따라가는 간선 제거 (활주로 자체는 네트워크에 넣지 않음)
    for (const e of [...this.edges]) {
      if (e.dead) continue;
      const A = this.nodes[e.a], B = this.nodes[e.b];
      const r = onRwy(A, -2);
      if (r && onRwy(B, -2) === r) this.removeEdge(e);
    }

    // 3) 끊어진 끝점을 가까운 간선에 붙임 (OSM 노드 미공유 보정)
    const ends = this.nodes.filter(n => this.adj.get(n.id).length === 1);
    for (const n of ends) {
      if (onRwy(n, 15)) continue;
      let best = null;
      for (const e of this.edges) {
        if (e.dead || e.a === n.id || e.b === n.id) continue;
        const r = nearestOnSeg(n, this.nodes[e.a], this.nodes[e.b]);
        if (r.d < 6 && (!best || r.d < best.d)) best = { e, ...r };
      }
      if (!best) continue;
      const m = this.splitExact(best.e, best.q, 1.5);
      if (m !== n) this.addEdge(n, m, this.nodes[best.e.a].kind === 'apron' ? 'apron' : best.e.kind, best.e.name);
    }

    // 4) 활주로 중심선과 만나는 곳 → 활주로 노드(rwy). 활주로 위 끝점은 중심선으로 연장
    const rwyOf = new Map(rws.map(r => [r, []]));
    const mkRwy = (r, u) => {
      u = Math.max(0, Math.min(r.L, u));
      const near = rwyOf.get(r).find(n => Math.abs(n.u - u) < 12);
      if (near) return near;
      const n = this.addNode(r.A.x + r.dir.x * u, r.A.z + r.dir.z * u, 'rwy', { rwy: r, u });
      rwyOf.get(r).push(n);
      return n;
    };
    for (const e of [...this.edges]) {
      if (e.dead) continue;
      const A = this.nodes[e.a], B = this.nodes[e.b];
      for (const r of rws) {
        const va = vOf(r, A), vb = vOf(r, B);
        if (va * vb > 0 || va === vb) continue;
        const t = va / (va - vb), p = { x: A.x + (B.x - A.x) * t, z: A.z + (B.z - A.z) * t }, u = uOf(r, p);
        if (u < -80 || u > r.L + 80) continue;
        const R = mkRwy(r, u);
        this.removeEdge(e);
        this.addEdge(A, R, e.kind, e.name); this.addEdge(R, B, e.kind, e.name);
        break;
      }
    }
    for (const n of this.nodes.filter(n => n.kind !== 'rwy' && this.adj.get(n.id).length === 1)) {
      const r = onRwy(n, 12);
      if (!r) continue;
      const e0 = this.adj.get(n.id)[0];
      const R = mkRwy(r, uOf(r, n));
      if (R !== n) this.addEdge(n, R, e0.kind, e0.name);
    }

    // 5) 정지 위치(hold): 활주로 노드에서 유도로를 따라 나가며 중심선에서 W/2+62m (OSM 정지 위치가 있으면 그 위치)
    for (const r of rws) {
      const holdV = r.W / 2 + 62;
      for (const R of rwyOf.get(r)) {
        for (const e0 of [...this.adj.get(R.id)]) {
          let prev = R, e = e0, cur = this.other(e, R.id);
          const chain = [e];
          let H = null;
          for (let guard = 0; guard < 200; guard++) {
            const v = Math.abs(vOf(r, cur));
            if (cur.kind === 'rwy' || cur.kind === 'hold') break;
            if (cur.hold && v > r.W / 2 + 20 && v < 250) { H = { x: cur.x, z: cur.z, at: cur, chainEnd: cur }; break; }
            if (v >= holdV) {
              const vp = Math.abs(vOf(r, prev)), t = (holdV - vp) / (v - vp || 1);
              H = { x: prev.x + (cur.x - prev.x) * t, z: prev.z + (cur.z - prev.z) * t, chainEnd: cur, lastEdge: e };
              break;
            }
            const nx = this.adj.get(cur.id).filter(x => x !== e);
            if (nx.length !== 1) {          // 교차점 · 막다른 곳: 그 직전에 정지 위치
              const L = Math.hypot(cur.x - prev.x, cur.z - prev.z) || 1, back = Math.min(4, L / 2);
              H = { x: cur.x - (cur.x - prev.x) / L * back, z: cur.z - (cur.z - prev.z) / L * back, chainEnd: cur, lastEdge: e };
              break;
            }
            prev = cur; e = nx[0]; cur = this.other(e, cur.id); chain.push(e);
          }
          if (!H) continue;
          // 활주로 노드 ~ 정지 위치 사이를 직선 하나로 (정지선 다음 노드 = 활주로 노드여야 함)
          const name = chain.find(c => c.name)?.name || '';
          const kind = chain[0].kind === 'apron' ? 'twy' : chain[0].kind;
          for (const c of chain) if (!c.dead) this.removeEdge(c);
          const Hn = this.addNode(H.x, H.z, 'hold', { rwy: r, toward: R.id });
          this.holds.push(Hn);
          this.addEdge(Hn, R, 'conn', name);
          if (Math.hypot(H.chainEnd.x - H.x, H.chainEnd.z - H.z) > 0.5) this.addEdge(Hn, H.chainEnd, kind, name);
          else { for (const x of [...this.adj.get(H.chainEnd.id)]) { const o = this.other(x, H.chainEnd.id); this.removeEdge(x); this.addEdge(Hn, o, x.kind, x.name); } }
        }
      }
      const list = rwyOf.get(r).filter(n => this.adj.get(n.id).some(e => this.other(e, n.id).kind === 'hold')).sort((a, b) => a.u - b.u);
      if (list.length) this.rwyNodes.set(r, list);
    }
    // 연결로 이름이 비어 있으면 근처 평행 유도로 이름
    for (const e of this.edges) if (!e.dead && !e.name) {
      const nb = [...this.adj.get(e.a), ...this.adj.get(e.b)].find(x => x.name && !x.dead);
      if (nb) e.name = nb.name;
    }

    // 6) 주기장: parking_position (way: 통로 쪽 → 정지 위치, node: 정지 위치)
    const builds = g.osmGeo?.buildings || [];
    const terms = builds.filter(b => b.kind === 'terminal' || /terminal|concourse|여객/i.test(b.name));
    const nearTerm = (p) => {
      let best = null;
      for (const b of terms.length ? terms : builds.filter(b => b.size > 80)) {
        for (const rg of b.rings) {
          const o = rg.outer;
          for (let i = 1; i < o.length; i++) {
            const r = nearestOnSeg(p, o[i - 1], o[i]);
            if (!best || r.d < best.d) best = { d: r.d, q: r.q, b };
          }
        }
      }
      return best;
    };
    const laneEdge = (p, avoid) => {
      let best = null;
      for (const e of this.edges) {
        if (e.dead || e.kind === 'conn' || e.kind === 'stand') continue;
        const A = this.nodes[e.a], B = this.nodes[e.b];
        if (A.kind === 'rwy' || B.kind === 'rwy' || A.kind === 'hold' || B.kind === 'hold') continue;
        const r = nearestOnSeg(p, A, B);
        if (avoid && r.d < 15) continue;
        if (!best || r.d < best.d) best = { e, ...r };
      }
      return best;
    };
    const seen = new Set();
    let auto = 1;
    for (const s of osm.stands || []) {
      let S, from;
      if (s.kind === 'way') {
        const a = W([s.nodes[0][1], s.nodes[0][2]]), b = W([s.nodes[s.nodes.length - 1][1], s.nodes[s.nodes.length - 1][2]]);
        const ia = byOsm.has(s.nodes[0][0]), ib = byOsm.has(s.nodes[s.nodes.length - 1][0]);
        if (ia && !ib) { S = b; from = a; }
        else if (ib && !ia) { S = a; from = b; }
        else {
          const ta = nearTerm(a), tb = nearTerm(b);
          if (ta && tb) { if (ta.d < tb.d) { S = a; from = b; } else { S = b; from = a; } }
          else { S = b; from = a; }
        }
      } else S = W(s.p);
      if (onRwy(S, 80)) continue;
      const t = nearTerm(S);
      if (!t || t.d > 110) continue;                       // 터미널에 붙은 주기장만 (탑승교 · 기수 진입)
      // 기수 방향: 터미널 벽을 바라봄
      const faceDir = sub(t.q, S), fl = Math.hypot(faceDir.x, faceDir.z) || 1;
      const fwd = from ? (() => { const d = sub(S, from), l = Math.hypot(d.x, d.z) || 1; return { x: d.x / l, z: d.z / l }; })() : { x: faceDir.x / fl, z: faceDir.z / fl };
      // 통로: 정지 위치 뒤쪽(터미널 반대)으로 가장 가까운 유도로 · 통로
      const probe = { x: S.x - fwd.x * 45, z: S.z - fwd.z * 45 };
      const le = laneEdge(probe, false);
      if (!le) continue;
      const dl = Math.hypot(le.q.x - S.x, le.q.z - S.z);
      if (dl < 25 || dl > 150) continue;
      // 통로 점이 정지 위치 뒤쪽이어야 함
      if (dot(sub(le.q, S), fwd) > -15) continue;
      // OSM 정지 위치는 보통 앞바퀴 정지선 → 기체 기준점(앞바퀴 11m 뒤)을 터미널 벽에서 26m 이상 떨어지게
      if (t.d < 26) { S = { x: S.x - fwd.x * (26 - t.d), z: S.z - fwd.z * (26 - t.d) }; t.d = 26; }
      let name = (s.ref || '').toString().trim();
      if (!name) name = `R${auto++}`;
      if (seen.has(name)) continue;
      seen.add(name);
      const P = this.splitExact(le.e, le.q, 4);
      const back = sub(P, S), bl = Math.hypot(back.x, back.z);
      const Sn = this.addNode(S.x, S.z, 'stand', { name, hdg: hdgOf({ x: -back.x / bl, z: -back.z / bl }), term: -1, lane: P.id, termDist: t.d, faceQ: t.q });
      this.addEdge(P, Sn, 'stand', 'stand ' + name);
      this.stands.push(Sn);
    }

    // 7) 활주로에 닿지 못하는 주기장 제외, 이름 순 정렬
    const anyRwy = [...this.rwyNodes.values()].flat();
    if (anyRwy.length) {
      const reach = this.tree(anyRwy[0].id).dist;
      // 다른 활주로에서도 시도 (활주로 사이가 끊긴 경우)
      for (const R of anyRwy.slice(1)) if (!reach.has(R.id)) for (const [k, v] of this.tree(R.id).dist) reach.set(k, v);
      this.stands = this.stands.filter(s => reach.has(s.id));
    }
    const key = (n) => n.name.replace(/\d+/g, (d) => d.padStart(4, '0'));
    this.stands.sort((a, b) => key(a) < key(b) ? -1 : 1);
  }

  /** 간선 위 점에 노드 끼워 넣기 (snap m 이내 끝점 재사용) */
  splitExact(e, p, snap) {
    const A = this.nodes[e.a], B = this.nodes[e.b];
    if (Math.hypot(p.x - A.x, p.z - A.z) < snap) return A;
    if (Math.hypot(p.x - B.x, p.z - B.z) < snap) return B;
    const n = this.addNode(p.x, p.z, A.kind === 'apron' || B.kind === 'apron' ? 'apron' : 'twy');
    this.removeEdge(e);
    const e1 = this.addEdge(A, n, e.kind, e.name), e2 = this.addEdge(n, B, e.kind, e.name);
    e1.width = e2.width = e.width;
    return n;
  }
}

/** 지형 평탄화용 띠: 유도로 간선 + 계류장 · 건물 외곽 상자 */
export function osmPads(net, og) {
  const pads = [];
  for (const e of net.edges) {
    if (e.dead) continue;
    const A = net.nodes[e.a], B = net.nodes[e.b], L = Math.max(1, e.len);
    pads.push({ cx: (A.x + B.x) / 2, cz: (A.z + B.z) / 2, dx: (B.x - A.x) / L, dz: (B.z - A.z) / L, hl: L / 2 + 30, hw: 45, blend: 400 });
  }
  const box = (pts, margin) => {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of pts) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z); }
    pads.push({ cx: (minX + maxX) / 2, cz: (minZ + maxZ) / 2, dx: 1, dz: 0, hl: (maxX - minX) / 2 + margin, hw: (maxZ - minZ) / 2 + margin, blend: 400 });
  };
  for (const a of og.aprons) box(a.outer, 30);
  for (const b of og.buildings) if (b.size > 40) box(b.rings[0].outer, 20);
  return pads;
}

export { pointInRing };

/** 공항에 OSM 데이터 적용: 성공하면 ap.net · 시설 기하를 OSM 기준으로 바꿈 (실패 시 근사 배치 유지) */
export function attachOsm(ap, osm) {
  if (!osm || !osm.taxiways?.length) return false;
  const keep = { osm: ap.osm, og: ap.geo.osmGeo };
  ap.osm = osm;
  ap.geo.osmGeo = osmGeometry(osm);
  let net = null;
  try { net = new OsmTaxiNet(ap); } catch (e) { console.warn('OSM 유도로망 생성 실패', ap.icao, e); }
  if (!net || net.stands.length < 3 || !net.rwyNodes.size) { ap.osm = keep.osm; ap.geo.osmGeo = keep.og; return false; }
  ap.net = net;
  ap.geo.terminals = [];
  ap.geo.extraPads = osmPads(net, ap.geo.osmGeo);
  const t = ap.geo.osmGeo.tower;
  if (t) { ap.geo.tower.x = t.x; ap.geo.tower.z = t.z; ap.geo.tower.y = ap.geo.elev + t.h; ap.geo.towerH = t.h; }
  return true;
}
