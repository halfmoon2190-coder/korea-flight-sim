// 새 경로 만들기: 지금 위치 · 고도 · 방향에서 목적지 활주로까지 실제로 날 수 있는 경로를 찾음 (그래픽 없음)
// 후보 경로를 짧은 순서로 간단히 날려 보고(선회 반경 · 강하 거리 · 산 · 지도 범위) 처음 통과한 것을 고른다.
import { FlightPlan, cruiseAltFor } from './fms.js';
import { FT, NM, DEG, clamp, wrap180, wrap360 } from '../sim/atmo.js';

const CLR = 1000 * FT;                       // 땅과의 여유
const DIRS = [0, 30, -30, 60, -60, 90, -90, 120, -120, 150, -150, 180], DISTS = [8, 14, 20, 30, 45, 65];

/** 고도별 대략의 대지속도(m/s) */
const speedAt = (h, toRwy) => toRwy < 22 * NM ? Math.min(118, 105 + h * 0.004) : h < 3048 ? 132 + h * 0.007 : Math.min(235, 153 + (h - 3048) * 0.0165);

/** 경로를 따라 간단히 날려 봄. 문제가 없으면 null, 있으면 이유 */
function tryPlan(world, plan, s) {
  const p = { x: s.x, z: s.z }, b = world.bounds, ac = { pos: p, gs: s.gs }, end = plan.end;
  let trk = s.track, bank = 0, h = s.alt, need = Math.min(CLR, Math.max(60, (s.alt - world.groundAt(s.x, s.z)) * 0.6)), low = 0, last = false;
  const inside = !b || (s.x > b.x0 && s.x < b.x1 && s.z > b.z0 && s.z < b.z1), dt = 2;
  for (let i = 0; i < 4000; i++) {
    const g = plan.update(ac), V = ac.gs += clamp(speedAt(h, g.toRwy) - ac.gs, -0.6 * dt, 0.6 * dt);
    const want = clamp(wrap180(wrap360(g.crs + clamp(-g.xte * 0.006, -45, 45)) - trk) * 2, -25, 25);
    bank += clamp(want - bank, -5 * dt, 5 * dt);
    trk = wrap360(trk + 9.81 * Math.tan(bank * DEG) / V / DEG * dt);
    p.x += Math.sin(trk * DEG) * V * dt; p.z -= Math.cos(trk * DEG) * V * dt;
    const tgt = plan.todDistance(g.s) > 0 ? plan.cruiseAlt : Math.max(plan.iafAlt, Math.min(h, plan.profileAlt(g.s)));
    h += clamp(tgt - h, -Math.tan(3.6 * DEG) * V * dt, Math.tan(2.3 * DEG) * V * dt);
    if (g.toRwy < 9 * NM) return Math.abs(g.xte) < 0.3 * NM && Math.abs(wrap180(trk - end.hdg)) < 12 && h < plan.iafAlt + 120 && last ? (plan.sec = i * dt + 9 * NM / 72, null) : '정렬 안 됨';
    last = g.i >= plan.iafIdx;
    if (inside && b && (p.x < b.x0 + 8000 || p.x > b.x1 - 8000 || p.z < b.z0 + 8000 || p.z > b.z1 - 8000)) return '지도 밖';
    if (i * dt > 40) need = Math.min(CLR, need + 4 * dt);
    if (i % 3 === 0) { const d = h - world.groundAt(p.x, p.z); if (d < need) { low = Math.max(low, need - d); if (d < 150) return '지형'; } }
  }
  plan.low = low;
  return low > 0 ? '지형' : '너무 김';
}

/**
 * s: { x, z, alt(m), track(°), gs(m/s) }, end: 도착 활주로 끝, full: 원래 순항 고도(m)
 * 결과: FlightPlan 또는 null
 */
export function makeReroute(world, s, end, { destName = '', full = 0 } = {}) {
  const start = { x: s.x, z: s.z, alt: s.alt }, up = 100 * FT, ceil = (v) => Math.ceil(v / up) * up;
  const rt = { x: -end.dir.z, z: end.dir.x };
  const at = (d, lat) => ({ x: end.thr.x - end.dir.x * d + rt.x * lat, z: end.thr.z - end.dir.z * d + rt.z * lat });
  const iafAlt = new FlightPlan(world, { start, end, cruiseAlt: 0, via: [] }).iafAlt;
  const bases = [[], ...[7, -7, 12, -12].map(l => [{ name: 'BASE', ...at((Math.abs(l) > 7 ? 22 : 17) * NM, l * NM) }])];
  const vias = [...bases];
  for (const d of DISTS) for (const a of DIRS) {
    const h = (s.track + a) * DEG, w = { name: 'TURN', x: s.x + Math.sin(h) * d * NM, z: s.z - Math.cos(h) * d * NM };
    for (const b of bases) vias.push([w, ...b]);
  }
  const make = (via, cruiseAlt) => new FlightPlan(world, { start, end, destName, via, iafAlt, cruiseAlt });
  const list = vias.map(via => { const pl = make(via, ceil(s.alt)); return { via, len: pl.totalToRwy, tod: pl.todDistance(0) }; })
    .filter(c => c.tod > 3 * NM).sort((a, b) => a.len - b.len);
  // 순항 고도: 남은 거리에서 올라갔다 내려올 수 있는 가장 높은 고도(원래 순항 고도 이하). 그 높이로 갈 길이 없을 때만 지금 고도로 낮게 감
  const h0 = ceil(s.alt), slope = 1 / Math.tan(2.7 * DEG) + 1 / Math.tan(2.3 * DEG), kft = 1000 * FT;
  const top = (c) => { const nat = cruiseAltFor(c.len / NM), hi = Math.min(full || nat, Math.max(nat, s.alt), h0 + (c.tod - 8 * NM) / slope), h = Math.floor(hi / kft + 0.001) * kft; return h > s.alt + 1500 * FT ? h : 0; };
  for (const pass of [0, 1]) for (const c of list) {
    const hi = top(c), alts = !pass && hi ? [hi] : pass && !hi ? [] : [h0, ...[2000, 4000, 7000].map(e => ceil(s.alt + e * FT))];   // 산을 넘어야 하면 더 높이
    for (const alt of alts) {
      const pl = make(c.via, alt), climb = Math.max(0, pl.cruiseAlt - s.alt) / Math.tan(2.3 * DEG);
      if (pl.todDistance(0) < climb + 3 * NM) continue;
      const why = tryPlan(world, pl, s);
      if (!why) { pl.active = 0; pl.full = Math.max(full, pl.cruiseAlt); return pl; }
      if (why !== '지형') break;                                                // 고도를 바꿔도 소용없음
    }
  }
  return null;
}

/** 활주로로 내려가는 3° 길 앞에 산이 있는지 (김해 18 방향) */
export function glideBlocked(world, end) {
  for (let d = 1.5; d < 13; d += 0.1) {
    const x = end.thr.x - end.dir.x * d * NM, z = end.thr.z - end.dir.z * d * NM;
    if (end.thr.y + Math.min(3000 * FT, 15 + Math.tan(3 * DEG) * d * NM) - world.groundAt(x, z) < 200 * FT) return true;
  }
  return false;
}

/** 산에 막힌 활주로면 반대쪽 끝으로 바꾼 { rwy, end } */
export function openEnd(world, app) {
  if (!glideBlocked(world, app.end)) return app;
  const o = app.rwy.ends.find(e => e.name !== app.end.name);
  return o && !glideBlocked(world, o) ? { ...app, end: o } : app;
}

/** 새 경로를 만들어 자동비행에 적용. target { rwy, end, icao }을 주면 목적지도 바꿈. 만들 수 없으면 null */
export function applyReroute(world, ac, ap, target = null) {
  const old = ap.plan; if (!target && !ap.app) return null;
  const app = openEnd(world, target || ap.app), end = app.end;
  const pl = makeReroute(world, { x: ac.pos.x, z: ac.pos.z, alt: ac.pos.y - 2.9, track: ac.track, gs: Math.max(ac.gs, 60) }, end, { destName: target?.icao || old?.destName, full: target ? 0 : old?.full || old?.cruiseAlt || 0 });
  if (!pl) return null;
  if (target || end !== ap.app.end) ap.app = { rwy: app.rwy, end };
  pl.seenT = ac.time; ap.lastGuide = pl.update(ac);
  ap.plan = pl; ap.armed = { nav: false, loc: false, gs: false };
  ap.fcu.alt = Math.round(pl.cruiseAlt / FT / 100) * 100;
  ap.setLat('NAV');
  if (Math.abs(ap.fcu.alt - ac.altFt) < 250) ap.setVert('ALT*'); else ap.setVert(ap.fcu.alt > ac.altFt ? 'CLB' : 'OP DES');
  return pl;
}

/**
 * 경로에서 벗어났는지: null 또는 { why: 'off' | 'high' | 'past' | 'blocked', nm }
 * off 옆으로 벗어남, high 남은 거리에 비해 너무 높음, past 활주로를 지나침, blocked 활주로 앞에 산이 있음(end.blocked)
 */
export function routeStatus(ac, ap) {
  const g = ap.lastGuide, plan = ap.plan; if (!g || !plan || ac.wow || ap.ga || !ap.app) return null;
  plan.seenT ??= ac.time;
  const h = ac.pos.y - 2.9, loc = ap.loc, nm = Math.abs(g.xte) / NM;
  if (ap.app.end.blocked && g.toRwy < 40 * NM && ac.raFt > 1000) return { why: 'blocked', nm };
  const lined = loc && loc.u < 0 && loc.hdgDiff < 40 && Math.abs(loc.locDev) < 5 && -loc.u < 13 * NM;
  if (g.i > plan.rwyIdx) return ac.raFt > 1000 ? { why: 'past', nm } : null;
  if (lined && ac.raFt < 4500) return null;                                      // 낮은 최종 접근은 복행 안내가 맡음
  // 직접 조종해 활주로와 나란히 선 경우는 직선거리, 경로를 따라가는 중(새 경로로 도는 중 포함)이면 경로 거리
  const left = lined && !(ap.ap && ap.lat === 'NAV') && ac.time - plan.seenT > 240 ? -loc.u : g.toRwy, dIaf = Math.max(0, left - 12 * NM);
  const max = plan.iafAlt + Math.tan(4.2 * DEG) * Math.max(0, dIaf - 3 * NM) + 1500 * FT;
  if (left < 60 * NM && h > max) return { why: 'high', nm };
  // 새 경로로 돌아 나가는 4분 동안과, 자동비행이 경로로 돌아가는 중(20NM 이내)에는 알리지 않음
  if (ac.time - plan.seenT < 240) return null;
  return nm > (ap.ap && ap.lat === 'NAV' ? 20 : 5) ? { why: 'off', nm } : null;
}
