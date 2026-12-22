// 주기장 배치 계획: 어느 게이트에 다른 비행기를 세울지 (그래픽 없이 계산 → 자동 검사 가능)
// 원칙: 내 게이트 · 도착 후보 게이트와 거기까지 가는 길, 모든 유도로를 날개폭 여유까지 비워 두고 남는 자리에만 세운다
const rad = Math.PI / 180;
const fwdOf = (hdg) => ({ x: Math.sin(hdg * rad), z: -Math.cos(hdg * rad) });
export const NOSE = 16.4, TAIL = 21, SPAN = 17.1;

function rng(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

/** 기준점 p · 기수 방향 f, 앞 f0 ~ 뒤 f1(앞이 +), 좌우 ±w 인 사각형 */
const box = (p, f, f0, f1, w) => ({ cx: p.x + f.x * (f0 + f1) / 2, cz: p.z + f.z * (f0 + f1) / 2, f, hl: Math.abs(f0 - f1) / 2, hw: w });
/** 두 사각형이 겹치는가 (분리축) */
export function overlap(a, b) {
  const dx = b.cx - a.cx, dz = b.cz - a.cz;
  if (dx * dx + dz * dz > (a.hl + a.hw + b.hl + b.hw) ** 2) return false;
  const c = Math.abs(a.f.x * b.f.x + a.f.z * b.f.z), s = Math.abs(a.f.x * b.f.z - a.f.z * b.f.x);
  for (const [p, q] of [[a, b], [b, a]]) {
    const u = Math.abs(dx * p.f.x + dz * p.f.z), v = Math.abs(-dx * p.f.z + dz * p.f.x);
    if (u > p.hl + q.hl * c + q.hw * s || v > p.hw + q.hl * s + q.hw * c) return false;
  }
  return true;
}
/** 기체 외곽: 동체 · 꼬리날개 상자 + 뒤로 젖힌 날개 띠(안쪽 · 바깥쪽 × 좌우) (m = 여유, k = 크기 배율) */
export function footprint(p, hdg, k = 1, m = 0) {
  const f = fwdOf(hdg), r = { x: -f.z, z: f.x }, at = (x, z) => ({ x: p.x + r.x * x * k - f.x * z * k, z: p.z + r.z * x * k - f.z * z * k });
  const out = [box(p, f, NOSE * k + m, -TAIL * k - m, 2.1 * k + m), box(p, f, -16 * k + m, -TAIL * k - m, 6.3 * k + m)];
  for (const s of [1, -1]) out.push(strip(at(s * 1.6, 0.8), at(s * 9.3, 3.2), 3.0 * k + m), strip(at(s * 9.3, 3.2), at(s * SPAN, 5.45), 1.7 * k + m, m));
  return out;
}
export const hits = (A, B) => A.some(a => B.some(b => overlap(a, b)));
/** 두 점을 잇는 띠 (폭 ±w, 양끝 여유 e) */
export function strip(a, b, w, e = 0) {
  const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz) || 1;
  return { cx: (a.x + b.x) / 2, cz: (a.z + b.z) / 2, f: { x: dx / L, z: dz / L }, hl: L / 2 + e, hw: w };
}

const path = (pts) => pts.slice(1).map((q, i) => strip(pts[i], q, 1.6));
/** 바뀌지 않는 장애물 (유도로 띠 · 건물 벽 · 탑승교 · 투광등 기둥) — 공항마다 한 번만 */
function fixed(ap, masts) {
  const net = ap.net, og = ap.geo.osmGeo, lanes = [], walls = [], bridges = [];
  for (const e of net.edges) if (!e.dead && e.kind !== 'stand') lanes.push(strip(net.nodes[e.a], net.nodes[e.b], SPAN + 3));
  for (const b of [...(og?.buildings || []), ...(ap.geo._missTerm || [])]) if (!((b.minH || 0) > 6)) for (const rg of b.rings) for (let i = 1; i < rg.outer.length; i++) walls.push(strip(rg.outer[i - 1], rg.outer[i], 0.5));
  for (const b of ap.bridges || []) bridges.push(...path(b.fixed), ...(b.rest ? path(b.rest) : []));
  for (const m of masts) walls.push({ cx: m.x, cz: m.z, f: { x: 1, z: 0 }, hl: 1, hw: 1 });
  return { lanes, walls, bridges };
}
/** 게이트로 드나드는 길 전체 (날개폭 + 여유) */
export function leadIn(net, s) {
  const P = net.nodes[s.lane], f = fwdOf(s.hdg);
  return [strip(s, P, SPAN + 3), box(s, f, NOSE + 6, -TAIL, 5)];
}

/**
 * opt: { seed, density 0~1, max 최대 대수, keep [반드시 비울 주기장], masts }
 * 결과: { planes: [{ x, z, hdg, k, stand, dock: 탑승교가 붙는지 }], free: [비어 있는 도착 후보 주기장] }
 */
export function planParking(ap, { seed = 1, density = 0.6, max = 70, keep = [], masts = [] } = {}) {
  const net = ap.net, rnd = rng(seed), stands = net.stands.map(s => ({ s, r: rnd() })).sort((a, b) => a.r - b.r).map(o => o.s);
  const fx = (ap._parkFixed ||= fixed(ap, masts)), planes = [], prints = [];
  if (!(density > 0) || !max) return { planes, free: net.stands.slice() };
  // 도착 후보를 비워 둠 (큰 공항 15%, 작은 공항은 최소 4곳)
  const free = [...keep], nFree = Math.max(4, Math.min(16, Math.ceil(stands.length * 0.15))) + keep.length;
  for (const s of stands) { if (free.length >= nFree) break; if (!free.includes(s)) free.push(s); }
  const clear = free.flatMap(s => [...leadIn(net, s), ...(s.bridge ? path(s.bridge.dock(1)) : [])]);
  const target = Math.min(max, Math.round(stands.length * density));
  for (const s of stands) {
    if (planes.length >= target) break;
    if (free.includes(s)) continue;
    const f = fwdOf(s.hdg);
    for (const k of rnd() < 0.3 ? [1.5, 1] : [1]) {            // 일부는 큰 기체, 자리가 좁으면 보통 크기
      const p = { x: s.x - f.x * NOSE * (k - 1), z: s.z - f.z * NOSE * (k - 1), hdg: s.hdg, k, stand: s };
      const A = footprint(p, s.hdg, k, 0), B = footprint(p, s.hdg, k, 2);
      if (hits(A, fx.lanes) || hits(A, fx.walls) || hits(A, fx.bridges) || hits(A, clear) || prints.some(q => hits(B, q))) continue;
      planes.push(p); prints.push(A); break;
    }
  }
  // 탑승교: 옆 비행기 · 비워 둔 길과 겹치지 않을 때만 붙임
  planes.forEach((p, i) => { const D = p.stand.bridge?.dock(p.k); p.dock = !!D && !hits(path(D), clear) && !prints.some((q, j) => j !== i && hits(path(D), q)); });
  return { planes, free };
}
