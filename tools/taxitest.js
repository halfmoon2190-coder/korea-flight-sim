// 지상 활주 검증: node tools/taxitest.js
// 유도로 네트워크 · 푸시백 · 자동 지상 활주(정지선 · 활주로 정렬) · 착륙 후 게이트 주기
import { Aircraft } from '../js/sim/aircraft.js';
import { KT, FT, wrap180 } from '../js/sim/atmo.js';
import { AIRPORTS } from '../js/geo/airports.js';
import { toWorld } from '../js/geo/proj.js';
import { TaxiNet } from '../js/world/taxinet.js';
import { attachOsm } from '../js/world/osmnet.js';
import { existsSync, readFileSync } from 'node:fs';

const USE_OSM = !process.argv.includes('--approx');   // --approx: OSM 없이 근사 배치로 검증
import { decodeBuildings } from '../js/world/scenery.js';
import { PNG } from 'pngjs';
import { Taxi } from '../js/ops/taxi.js';
import { planParking, footprint, hits, strip } from '../js/ops/parking.js';
import { strips, sweep, wallSegs } from '../js/world/gates.js';

const DT = 1 / 120;
let failures = 0;
const check = (name, ok, detail) => { console.log(`${ok ? '  ✅' : '  ❌'} ${name}${detail !== undefined ? ' — ' + detail : ''}`); if (!ok) failures++; };

/** korea.js prepareAirport와 같은 기하 */
export function prepare(a) {
  const runways = a.runways.map(r => {
    const A = toWorld(...r.a), B = toWorld(...r.b), L0 = Math.hypot(B.x - A.x, B.z - A.z);
    const dir = { x: (B.x - A.x) / L0, z: (B.z - A.z) / L0 };
    return { ...r, A, B, dir, center: { x: (A.x + B.x) / 2, z: (A.z + B.z) / 2 }, hdg: (Math.atan2(dir.x, -dir.z) * 180 / Math.PI + 360) % 360, L: r.lenFt * FT, W: Math.round(r.widFt * FT) };
  });
  const terminals = a.terminals.map(t => {
    const r = runways.find(x => x.le === t.ref), rt = { x: -r.dir.z, z: r.dir.x };
    return { ...t, center: { x: r.center.x + r.dir.x * t.u + rt.x * t.v, z: r.center.z + r.dir.z * t.u + rt.z * t.v }, dir: r.dir, rt };
  });
  const ap = { ...a, geo: { elev: a.elevFt * FT, runways, terminals, tower: { x: 0, y: 0, z: 0 } } };
  const f = new URL(`../data/osm/${a.icao}.json`, import.meta.url);
  if (USE_OSM && existsSync(f) && attachOsm(ap, JSON.parse(readFileSync(f, 'utf8')))) return ap;
  ap.net = new TaxiNet(ap);
  return ap;
}

let parked = [], touched = 0;          // 주기된 비행기 외곽 · 내 기체와 닿은 횟수
const setParked = (ap, seed, keep) => { const p = planParking(ap, { seed, density: 1, max: 100, keep }); ap.net.freeStands = p.free; parked = p.planes.map(q => footprint(q, q.hdg, q.k)); touched = 0; return p; };

/** 게이트: 드나드는 동안 건물 벽 · 탑승교를 뚫지 않는지 (모든 게이트, 푸시백 양방향) */
function gateClearance(icao) {
  const ap = prepare(AIRPORTS.find(a => a.icao === icao)), W = wallSegs(ap).map(([a, b]) => strip(a, b, 0.3)), rest = ap.bridges.flatMap(b => [...strips(b.fixed), ...(b.rest ? strips(b.rest) : [])]);
  const bad = { wall: new Set(), bridge: new Set(), move: new Set() }; let n = 0;
  for (const s of ap.net.stands) {
    for (const p of sweep(ap.net, s, 40)) { n++; const F = footprint(p, p.hdg); if (hits(F, W)) bad.wall.add(s.name); if (hits(F, rest)) bad.bridge.add(s.name); }
    if (s.bridge) { const F = footprint(s, s.hdg), D = s.bridge.dock(1), Q = s.bridge.rest; for (let i = 0; i <= 20; i++) if (hits(F, strips(D.map((d, j) => ({ x: d.x + (Q[j].x - d.x) * i / 20, z: d.z + (Q[j].z - d.z) * i / 20 }))))) bad.move.add(s.name); }
  }
  const show = (q) => q.size ? [...q].join(' ') : '없음';
  check(`${icao} 게이트 출입 · 푸시백 중 건물 벽 통과 없음`, !bad.wall.size, `${ap.net.stands.length}곳 · 자세 ${n}개, 겹침 ${show(bad.wall)}`);
  check('  물러난 탑승교와 닿지 않음', !bad.bridge.size, show(bad.bridge));
  check('  탑승교가 붙고 떨어지는 동안 기수를 가로지르지 않음', !bad.move.size, `탑승교 게이트 ${ap.net.stands.filter(s => s.bridge).length}곳, 겹침 ${show(bad.move)}`);
}

/** 실제 건물 · 숲 자료가 활주로 · 유도로 · 게이트를 침범하지 않는지, 접근 경로(3°)보다 충분히 낮은지 */
function sceneryClearance() {
  const dir = new URL('../data/scenery/', import.meta.url), ix = JSON.parse(readFileSync(new URL('index.json', dir), 'utf8')), C = ix.chunk;
  const D = { x: 0, z: 0 }, seg = (p, a, b) => { const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz) || 1, u = ((p.x - a.x) * dx + (p.z - a.z) * dz) / L; D.x = u; D.z = Math.abs((p.x - a.x) * -dz + (p.z - a.z) * dx) / L; return Math.hypot(u < 0 ? u : u > L ? u - L : 0, D.z); };
  for (const icao of Object.keys(ix.regions)) {
    const ap = prepare(AIRPORTS.find(a => a.icao === icao)), P = ap.geo.runways[0].center, N = ap.net, E = N.edges.map(e => [N.nodes[e.a], N.nodes[e.b]]), bad = [], tall = []; let n = 0, trees = 0, badT = 0;
    const clear = (p, r) => { for (const w of ap.geo.runways) if (seg(p, w.A, w.B) < 75 + r) return '활주로'; for (const [a, b] of E) if (seg(p, a, b) < 25 + r) return '유도로'; return N.stands.some(s => Math.hypot(s.x - p.x, s.z - p.z) < 30 + r) ? '게이트' : null; };
    for (const [k, f] of Object.entries(ix.tiles)) {
      if (!f.startsWith(icao + '_')) continue;
      const [i, j] = k.split(',').map(Number), raw = readFileSync(new URL(f + '.bin', dir)), L = decodeBuildings(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)); n += L.length;
      for (const b of L) {
        const p = { x: i * C + b.x, z: j * C + b.z }; if (Math.hypot(p.x - P.x, p.z - P.z) > 9000) continue;
        const c = clear(p, Math.min(b.w, b.l) / 2); if (c) bad.push(c);
        for (const w of ap.geo.runways) for (const [a, e] of [[w.A, w.B], [w.B, w.A]]) { seg(p, a, e); if (D.x < -100 && D.z < 120 && b.h > 15 + -D.x * 0.035) tall.push(`${Math.round(-D.x)}m 앞 ${b.h}m`); }
      }
      const g = PNG.sync.read(readFileSync(new URL(f + '.png', dir))), m = g.width;
      for (let y = 0; y < m; y++) for (let x = 0; x < m; x++) if (g.data[(y * m + x) * 4]) { trees++; const p = { x: i * C + x * 10 + 5, z: j * C + y * 10 + 5 }; if (Math.abs(p.x - P.x) < 2500 && Math.abs(p.z - P.z) < 2500 && clear(p, 8)) badT++; }
    }
    check(`${icao} 건물이 활주로 · 유도로 · 게이트를 침범하지 않음`, n > 1000 && !bad.length, `${n.toLocaleString()}채, 침범 ${bad.length}`);
    check('  활주로 앞 건물이 접근 경로보다 낮음', !tall.length, tall.slice(0, 4).join(', ') || '없음');
    check('  나무가 활주로 · 유도로 · 게이트를 침범하지 않음', trees > 1000 && !badT, `숲 ${Math.round(trees / 1e4).toLocaleString()}㎢, 침범 ${badT}`);
  }
}

function sim(ac, taxi, seconds, done) {
  let maxXte = 0, maxGs = 0;
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    taxi.preStep(DT, ac);
    ac.step(DT);
    taxi.postStep(DT, ac);
    const r = taxi.update(DT, ac);
    if (['taxi', 'parking'].includes(taxi.stage)) { maxXte = Math.max(maxXte, Math.abs(taxi.xte)); }
    maxGs = Math.max(maxGs, ac.gs / KT);
    if (i % 30 === 0 && parked.length) { const A = footprint(ac.pos, ac.heading); if (parked.some(b => hits(A, b))) touched++; }
    if (ac.crashed) return { crashed: ac.crashed, maxXte, maxGs, t: i * DT };
    if (done(r)) return { r, maxXte, maxGs, t: i * DT };
  }
  return { r: 'timeout', maxXte, maxGs, t: seconds };
}

function departure(icao, rwyName, standIdx, atcOn) {
  const ap = prepare(AIRPORTS.find(a => a.icao === icao));
  const ground = () => ap.geo.elev;
  const ac = new Aircraft(ground);
  const msgs = [];
  const taxi = new Taxi({ atc: (k) => { msgs.push(k); return atcOn; }, info: () => {} });
  const r = ap.geo.runways.find(x => x.le === rwyName || x.he === rwyName);
  const stand = ap.net.stands[standIdx];
  const ok = taxi.setupDeparture(ap, stand, r, r.le === rwyName);
  check(`${icao} 게이트 ${stand.name} → RWY ${rwyName} 경로 생성`, ok, ok ? taxi.routeText.join(' ') + ` · ${Math.round(taxi.total)}m · 정지선 ${taxi.holds.length}` : '');
  if (!ok) return;
  setParked(ap, 11, [stand]);
  ac.placeOnGround(stand.x, stand.z, stand.hdg);
  ac.ctl.flapLever = 0; ac.flapPos = 0;
  taxi.requestPushback();
  let res = sim(ac, taxi, 200, () => taxi.stage === 'pushed');
  const hdgE = taxi.path.length > 2 ? Math.atan2(taxi.path[1].x - taxi.path[0].x, -(taxi.path[1].z - taxi.path[0].z)) * 180 / Math.PI : 0;
  check('  푸시백 완료 · 통로 방향 정렬', taxi.stage === 'pushed' && Math.abs(wrap180(ac.heading - hdgE)) < 3, `${res.t.toFixed(0)}초, 방위차 ${wrap180(ac.heading - hdgE).toFixed(1)}°`);
  taxi.auto = true;
  res = sim(ac, taxi, 1500, (x) => x === 'aligned');
  const end = r.le === rwyName ? 1 : -1;
  const rh = (Math.atan2(r.dir.x * end, -r.dir.z * end) * 180 / Math.PI + 360) % 360;
  const v = (ac.pos.x - r.A.x) * -r.dir.z + (ac.pos.z - r.A.z) * r.dir.x;
  check('  자동 지상 활주 → 활주로 정렬 정지', taxi.stage === 'lineup' && !res.crashed,
    `${(res.t / 60).toFixed(1)}분, 최대 ${res.maxGs.toFixed(0)}kt, 중심선 최대 ${res.maxXte.toFixed(1)}m, 정렬 방위차 ${wrap180(ac.heading - rh).toFixed(1)}°, 활주로 중심 ${v.toFixed(1)}m`);
  check('  경로 이탈 없음 (중심선 8m 이내) · 정지선 위반 없음', res.maxXte < 8 && !taxi.events.some(e => e.delta <= -15), taxi.events.map(e => e.text).join(', ') || '없음');
  check('  주기된 비행기와 닿지 않음', touched === 0, `${parked.length}대`);
  check('  정지선마다 허가 요청', taxi.holds.every(h => h.requested), msgs.join(','));
  check('  활주로 정렬 상태 (방위 ±6°, 중심선 ±6m)', Math.abs(wrap180(ac.heading - rh)) < 6 && Math.abs(v) < 6);
}

function arrival(icao, rwyName, overshoot = false) {
  const ap = prepare(AIRPORTS.find(a => a.icao === icao));
  const ac = new Aircraft(() => ap.geo.elev);
  const taxi = new Taxi({ atc: () => true, info: () => {} });
  const r = ap.geo.runways.find(x => x.le === rwyName || x.he === rwyName);
  const sg = r.le === rwyName ? 1 : -1;
  const hdg = (Math.atan2(r.dir.x * sg, -r.dir.z * sg) * 180 / Math.PI + 360) % 360;
  // 착륙 활주 중: 접지 후 900m 지점, 60kt
  const u = sg > 0 ? 900 : r.L - 900;
  const p = { x: r.A.x + r.dir.x * u, z: r.A.z + r.dir.z * u };
  ac.placeOnGround(p.x, p.z, hdg);
  ac.ctl.parking = false; ac.ctl.flapLever = 0; ac.flapPos = 0;
  const f = { x: Math.sin(hdg * Math.PI / 180), z: -Math.cos(hdg * Math.PI / 180) };
  ac.vel.set(f.x * 60 * KT, 0, f.z * 60 * KT);
  ac.ctl.brake = 0.35;
  let n = 0;
  while (ac.gs > 35 * KT && n++ < 120 * 60) ac.step(DT);
  ac.ctl.brake = 0;
  taxi.vacated = true; taxi.stage = 'done';     // 앞 비행의 상태가 남아 있어도 새 도착에서 초기화되는지 (같은 화면에서 두 번째 비행)
  const plan = setParked(ap, 23, []);
  const ok = taxi.setupArrival(ap, r, ac.pos, sg, ac.gs);
  check(`${icao} RWY ${rwyName} 착륙 → 게이트 경로`, ok, ok ? `출구 ${taxi.routeText[0]} · 게이트 ${taxi.stand.name} · ${Math.round(taxi.total)}m` : '');
  if (!ok) return;
  taxi.auto = true;
  let vac = false;
  if (overshoot) {
    // 주기 직전에 수동으로 전환 → 게이트를 12m 지나쳐 정지 → N(주기 브레이크)이면 주기 완료 (지나침 감점)
    sim(ac, taxi, 1500, () => taxi.stage === 'parking' && taxi.standRemain != null && taxi.standRemain < 25);
    taxi.auto = false;
    const n = taxi.path.length, pe = taxi.path[n - 1], pa = taxi.path[n - 2], L = Math.hypot(pe.x - pa.x, pe.z - pa.z);
    const fx = (pe.x - pa.x) / L, fz = (pe.z - pa.z) / L;
    ac.placeOnGround(pe.x + fx * 12, pe.z + fz * 12, (Math.atan2(fx, -fz) * 180 / Math.PI + 360) % 360);
    ac.ctl.parking = false; ac.ctl.lever = 0;
    const r1 = sim(ac, taxi, 3, (x) => x === 'parked');
    ac.ctl.parking = true;
    const r2 = sim(ac, taxi, 1, (x) => x === 'parked');
    const over = taxi.events.some(e => /지나쳐/.test(e.text ?? e.msg ?? String(e)));
    check('  게이트 12m 지나쳐 정지 → N이면 주기 완료 (지나침 감점)', r1.r !== 'parked' && r2.r === 'parked' && over, `남은 거리 ${taxi.standRemain?.toFixed(1)}m`);
    return;
  }
  const res = sim(ac, taxi, 1500, (x) => { if (x === 'vacated') vac = true; return x === 'parked'; });
  const d = Math.hypot(ac.pos.x - taxi.stand.x, ac.pos.z - taxi.stand.z);
  check('  활주로 이탈 → 게이트 주기 (주기 브레이크)', res.r === 'parked' && vac && ac.ctl.parking, `${(res.t / 60).toFixed(1)}분, 최대 ${res.maxGs.toFixed(0)}kt, 중심선 최대 ${res.maxXte.toFixed(1)}m`);
  check('  빈 게이트 배정 · 주기된 비행기와 닿지 않음', plan.free.includes(taxi.stand) && touched === 0, `${parked.length}대 주기`);
  check('  주기 위치 오차 < 5m · 방위', d < 5 && Math.abs(wrap180(ac.heading - taxi.stand.hdg)) < 8, `${d.toFixed(1)}m, ${wrap180(ac.heading - taxi.stand.hdg).toFixed(1)}°`);
}

if (process.argv[1].endsWith("taxitest.js")) {
console.log("\n=== 유도로 네트워크 ===");
for (const a of AIRPORTS) {
  const ap = prepare(a);
  const ends = [];
  for (const r of ap.geo.runways) for (const e of [true, false]) { const L = ap.net.lineupNode(r, e); if (L) ends.push([r, e, L]); }
  let reach = 0, total = 0;
  for (const s of ap.net.stands) { const t = ap.net.tree(s.lane); for (const [, , L] of ends) { total++; if (t.dist.has(L.id)) reach++; } }
  const names = ends.map(([r, e]) => e ? r.le : r.he).join(' ');
  check(`${a.icao}${ap.osm ? ' (OSM)' : ''}: 모든 게이트에서 출발 가능한 모든 활주로 끝 도달`, reach === total && ends.length >= 2, `${reach}/${total}, 게이트 ${ap.net.stands.length}, 활주로 끝 ${names}`);
}

console.log('\n=== 주기된 비행기 배치 ===');
for (const a of AIRPORTS) {
  const ap = prepare(a); let bad = 0, n = [], few = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const keep = [ap.net.stands[seed % ap.net.stands.length]], p = planParking(ap, { seed, density: 1, max: 100, keep }), F = p.planes.map(q => footprint(q, q.hdg, q.k));
    for (let i = 0; i < F.length; i++) for (let j = 0; j < i; j++) if (hits(F[i], F[j])) bad++;
    for (const s of p.free) { const A = footprint(s, s.hdg); if (F.some(b => hits(A, b))) bad++; }
    if (p.free.length < 4 || !p.free.includes(keep[0])) few++;
    n.push(p.planes.length);
  }
  check(`${a.icao}: 서로 · 빈 게이트와 겹치지 않음 (20가지 배치)`, !bad && !few, `${Math.min(...n)}~${Math.max(...n)}대`);
}

if (USE_OSM) { console.log('\n=== 게이트 여유 (벽 · 탑승교) ==='); for (const a of AIRPORTS) gateClearance(a.icao); }

if (USE_OSM) { console.log('\n=== 나무 · 집 (실제 자료) ==='); sceneryClearance(); }

console.log('\n=== 출발 지상 활주 ===');
departure('RKSI', '33L', 3, true);
departure('RKSI', '15L', 9, false);     // 활주로 15R 횡단
departure('RKPK', '36L', 2, true);
departure('RKPC', '07', Math.min(5, prepare(AIRPORTS.find(a => a.icao === 'RKPC')).net.stands.length - 1), true);

console.log('\n=== 도착 지상 활주 ===');
arrival('RKSI', '33L');
arrival('RKPK', '36L');
arrival('RKPC', '07');
arrival('RKSI', '33L', true);
arrival('RKPK', '36L', true);

console.log('\n=== 착륙 활주 중 방향키 조향 ===');
for (const kt of [100, 60, 45, 30]) {
  const run = (lever) => {
    const ac = new Aircraft(() => 0); ac.placeOnGround(0, 0, 0); ac.ctl.parking = false; ac.ctl.lever = lever; ac.vel.set(0, 0, -kt * KT);
    for (let i = 0; i < 240; i++) { ac.ctl.roll = ac.ctl.gndSteer = Math.min(1, i / 60); ac.step(DT); }
    return { d: wrap180(ac.heading), ok: !ac.crashed };
  };
  const r = run(0);
  check(`${kt}kt에서 오른쪽 키 2초 → 오른쪽으로 완만하게 선회`, r.ok && r.d > 0.6 && r.d < 16, `${r.d.toFixed(1)}°`);
  if (kt === 100) { const t = run(0.95); check('  이륙 추력에서는 앞바퀴 조향 추가 없음', Math.abs(t.d) < 0.5, `${t.d.toFixed(1)}°`); }
}

console.log(failures ? `\n❌ 실패 ${failures}건` : '\n✅ 모든 지상 활주 검증 통과');
process.exit(failures ? 1 : 0);
}
