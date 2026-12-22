// 탑승교 계획 (그래픽 없음 → tools/taxitest.js에서 검사)
// 원칙: 붙을 때는 동체 왼쪽 앞문 옆, 물러날 때는 드나드는 비행기가 쓸고 가는 자리 밖. 기수 · 조종석을 가로지르지 않는다.
import { footprint, strip, hits, overlap } from '../ops/parking.js';
import { pushbackCurve } from './taxinet.js';

export const BRIDGE_W = 1.6;            // 통로 반폭 m
export const BRIDGE_T = 6;              // 붙거나 물러나는 시간 s
const BODY = 2.1, DOOR = 12;            // 동체 반폭, 기준점 → 앞문
const rad = Math.PI / 180;
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
/** 주기장 좌표: 앞 f, 왼쪽 l → 월드 */
const frame = (s) => { const f = { x: Math.sin(s.hdg * rad), z: -Math.cos(s.hdg * rad) }, L = { x: f.z, z: -f.x }; return (a, b) => ({ x: s.x + f.x * a + L.x * b, z: s.z + f.z * a + L.z * b }); };
const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
/** 꺾은선 → 통로 띠 */
export const strips = (pts, w = BRIDGE_W) => pts.slice(1).map((q, i) => strip(pts[i], q, w));

/** 탑승교 뿌리 근처에 건물 자료가 없으면(예: 김해) 뿌리 뒤로 근사 터미널 상자 */
export function missingTerminals(ap) {
  if (ap.geo._missTerm) return ap.geo._missTerm;
  const og = ap.geo.osmGeo, stands = (ap.net?.stands || []).filter(s => s.faceQ && !s.remote);
  const near = (p) => og.buildings.some(b => b.size > 30 && b.rings[0].outer.some((q, i, o) => {
    if (!i) return false;
    const a = o[i - 1], dx = q.x - a.x, dz = q.z - a.z, L2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / L2));
    return Math.hypot(p.x - a.x - dx * t, p.z - a.z - dz * t) < 35;
  }));
  const lack = stands.filter(s => !near(s.faceQ)), out = [];
  if (lack.length >= 2) for (const s of lack) {       // 주기장마다 블록 하나 (겹쳐서 실제 배치의 곡선 · 꺾임을 따라감)
    const h = s.hdg * rad, fx = Math.sin(h), fz = -Math.cos(h), ax = -fz, az = fx, q = s.faceQ;
    const P = (a, d) => ({ x: q.x + ax * a + fx * d, z: q.z + az * a + fz * d });
    // 옆 게이트 비행기가 드나드는 자리를 침범하지 않는 가장 넓은 상자
    // (드나드는 동안 조종석 둘레 11m도 비움: 벽이 창문에 붙어 보이지 않게)
    const eye = (p) => { const f = { x: Math.sin(p.hdg * rad), z: -Math.cos(p.hdg * rad) }; return { cx: p.x + f.x * 14.6, cz: p.z + f.z * 14.6, f, hl: 11, hw: 11 }; };
    const zone = ap.net.stands.filter(o => dist(o, q) < 150).flatMap(o => sweep(ap.net, o).flatMap(p => [...footprint(p, p.hdg, 1, 1.5), eye(p)]));
    let best = null;
    for (const d0 of [1, 4, 8, 13, 18, 24]) for (const l of [36, 28, 21, 14, 8, 3]) for (const r of [36, 28, 21, 14, 8, 3]) for (const dp of [62, 40, 22]) {
      const v = (l + r) * 1.5 + dp * 0.5 - d0 * 6; if (best && v <= best.v) continue;
      const c = P((r - l) / 2, (d0 + dp) / 2), B = { cx: c.x, cz: c.z, f: { x: fx, z: fz }, hl: (dp - d0) / 2, hw: (l + r) / 2 };
      if (!zone.some(b => overlap(b, B))) best = { v, d0, ring: [P(-l, d0), P(r, d0), P(r, dp), P(-l, dp)] };
    }
    if (!best) continue;
    const ring = best.ring; ring.push(ring[0]); s.wallQ = P(0, best.d0 + 1);      // 탑승교를 벽까지 이어 줄 점
    out.push({ kind: 'terminal', name: '(근사) 여객터미널', h: 18, minH: 0, rings: [{ outer: ring, holes: [] }], center: P(0, 31), size: dist(ring[0], ring[1]) });
  }
  return (ap.geo._missTerm = out);
}
/** 지상에서 부딪힐 수 있는 건물 외벽 선분 */
export function wallSegs(ap) {
  const out = [];
  for (const b of [...(ap.geo.osmGeo?.buildings || []), ...missingTerminals(ap)]) if (!((b.minH || 0) > 6) && !(b.kind === 'roof' && b.h < 4)) for (const rg of b.rings) for (let i = 1; i < rg.outer.length; i++) out.push([rg.outer[i - 1], rg.outer[i]]);
  return out;
}
/** 들어오고(직진) 나가는(푸시백 양방향) 비행기가 차지하는 자리: 자세 목록 */
export function sweep(net, s, n = 14) {
  const P = net.nodes[s.lane], out = [];
  for (const e of net.adj.get(P.id)) {
    const o = net.other(e, P.id), d = dist(o, P); if (e.kind === 'stand' || d < 1) continue;
    const c = pushbackCurve(s, P, { x: (o.x - P.x) / d, z: (o.z - P.z) / d }); for (let i = 0; i <= n; i++) out.push(c.at(i / n));
  }
  for (let i = 0; i <= 8; i++) out.push({ ...lerp(s, P, i / 8), hdg: s.hdg });
  return out;
}

/** 앞문까지 가는 꺾은선 [회전축, (꺾임), 문 앞] — 자기 동체 · 날개를 피함. 없으면 null */
function route(V, s, k, block) {
  const at = frame(s), nose = 16.4, off = -nose * (k - 1), T = at(off + DOOR * k, BODY * k + BRIDGE_W + 0.25), body = footprint(at(off, 0), s.hdg, k, 0.05);
  const ok = (pts) => { const S = strips(pts); return !hits(S, body) && !hits(S, block); };
  if (dist(V, T) < 3) return null;
  if (dist(V, T) < 60 && ok([V, T])) return [V, lerp(V, T, 0.5), T];
  let best = null;
  for (const a of [12, 15, 18, 21, 25]) for (const l of [6, 8, 11, 14, 18]) {
    const E = at(off + a * k, l * k), d = dist(V, E) + dist(E, T); if (dist(V, E) < 2 || d > 65 || (best && d >= best.d)) continue;
    if (ok([V, E, T])) best = { d, p: [V, E, T] };
  }
  return best && best.p;
}

/**
 * 공항의 모든 탑승교 → ap.bridges = [{ stand|null, fixed: [점…], V, rest: [V, E, T], dock(k) → [V, E, T]|null, cab(k) → [문 앞, 동체] }]
 * stand.bridge = 붙을 수 있는 탑승교
 */
export function planGates(ap) {
  const net = ap.net, og = ap.geo.osmGeo, stands = net.stands, walls = wallSegs(ap), list = [];
  for (const s of stands) { s.bridge = null; s._sw = null; }
  const zone = (s) => (s._sw ||= sweep(net, s).flatMap(p => footprint(p, p.hdg, 1, 1)));
  const nearZones = (p, r = 130) => stands.filter(s => dist(s, p) < r).flatMap(zone);
  const doorOf = (s) => frame(s)(DOOR, 3.5);

  const make = (s, pts) => {
    // 고정 부분이 비행기 자리를 침범하면 침범하기 전까지만 남김
    const near = stands.filter(o => pts.some(q => dist(o, q) < 130)).flatMap(zone); let n = 1;
    while (n < pts.length - 1 && !hits(strips([pts[n - 1], pts[n]]), near)) n++;
    const fixed = pts.slice(0, n), V = fixed[n - 1], tip = pts[pts.length - 1], own = s ? footprint(s, s.hdg) : [], others = stands.filter(o => o !== s && dist(o, V) < 75 && !hits(footprint(o, o.hdg), own)).flatMap(o => footprint(o, o.hdg, 1, 0.5));
    const cache = new Map(), dock = (k) => { if (!s) return null; if (!cache.has(k)) cache.set(k, route(V, s, k, others)); return cache.get(k); };
    const aim = dock(1)?.[2] || tip, D = Math.max(6, dist(V, aim)), a0 = Math.atan2(aim.z - V.z, aim.x - V.x), z = nearZones(V);
    let rest = null; const D1 = dock(1);
    // 물러나는 동안에도 내 동체를 스치지 않는 자리를 먼저 찾음
    const path = (R) => !D1 || [0.06, 0.12, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1].every(t => !hits(strips(D1.map((d, j) => lerp(d, R[j], t))), own));
    // 꺾인 통로는 꺾인 곳까지 그대로 줄어드는 것이 먼저
    if (D1) for (const q of [0.5, 0.3, 0.12]) { const R = [V, D1[1], lerp(D1[1], D1[2], q)]; if (!rest && !hits(strips(R), z) && path(R)) rest = R; }
    for (const strict of [true, false]) for (const len of rest ? [] : [0.9, 0.75, 0.6, 0.45, 0.3].map(q => Math.max(5, D * q))) {
      for (let i = 0; i <= 24 && !rest; i++) { const a = a0 + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 7 * rad, T = { x: V.x + Math.cos(a) * len, z: V.z + Math.sin(a) * len }; const R = [V, lerp(V, T, 0.5), T]; if (!hits(strips([V, T]), z) && (!strict || path(R))) rest = R; }
      if (rest) break;
    }
    return { ok: !!(rest && D1 && path(rest)), stand: s, fixed, V, rest, dock, cab: (k) => { const at = frame(s), off = -16.4 * (k - 1) + DOOR * k; return [at(off, BODY * k + BRIDGE_W + 0.4), at(off, BODY * k - 0.05)]; } };
  };
  // 1) OSM 탑승교: 앞문에 가까운 쪽 끝을 비행기 쪽으로 보고 가장 가까운 주기장에 배정
  const cand = [];
  for (const l of og?.jetBridges || []) {
    if (l.length < 2) continue; let b = null;
    for (const pts of [l, l.slice().reverse()]) for (const s of stands) { const d = dist(pts[pts.length - 1], doorOf(s)); if (d < 30 && (!b || d < b.d)) b = { d, s, pts }; }
    cand.push(b || { d: 1e9, s: null, pts: l });
  }
  for (const c of cand.sort((a, b) => a.d - b.d)) {
    const wq = stands.find(s => s.wallQ && dist(s.faceQ, c.pts[0]) < 3)?.wallQ; if (wq && dist(wq, c.pts[0]) > 2.5) c.pts = [wq, ...c.pts];
    const br = make(c.s, c.pts); if (!br.rest && br.fixed.length < 2 && !br.dock(1)) continue;
    if (c.s && !c.s.bridge && br.ok) c.s.bridge = br;
    list.push(br);
  }
  // 2) 탑승교가 없는 터미널 주기장: 앞문 왼쪽 벽에서 새로 만듦
  for (const s of stands) {
    if (s.bridge || !s.faceQ || s.termDist > 70 || list.some(b => b.stand === s && b.ok)) continue;
    const at = frame(s), o = at(0, 0), f = { x: at(1, 0).x - o.x, z: at(1, 0).z - o.z };
    for (const L of [10, 8, 12, 14, 7, 17, 20]) {
      const p = at(8, L); let t = 60;
      for (const [a, b] of walls) { const ex = b.x - a.x, ez = b.z - a.z, den = f.x * ez - f.z * ex; if (Math.abs(den) < 1e-6) continue; const u = ((a.x - p.x) * ez - (a.z - p.z) * ex) / den, v = ((a.x - p.x) * f.z - (a.z - p.z) * f.x) / den; if (u > 0 && u < t && v >= 0 && v <= 1) t = u; }
      if (t >= 60 || t < 8) continue;
      const root = at(8 + t, L), br = make(s, t > 18 ? [root, at(20, L), at(DOOR, 4)] : [root, at(DOOR, 4)]);
      if (br.ok) { s.bridge = br; list.push(br); break; }
    }
  }
  for (const s of stands) delete s._sw;
  return (ap.bridges = list);
}
